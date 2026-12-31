/**
 * A Workspace's `editor` for extensions, the Editor page's half
 * (`docs/extensions.md`, "The API"): what the broker asks over the page's port
 * to the UI host (`editor/*`), files named as the machine names them (the
 * broker maps a toolchain part's).
 */

import type { ExtensionKey } from "../../model/extensionKey";
import { normalisePath } from "../../model/pathNames";
import type {
  Decoration,
  Diagnostic,
  DocumentInfo,
  TextEdit,
} from "../../../../../packages/extension-api/devhub";
import { machineFile, type FileRef } from "../../model/workspaceFile";
import { isOpen, type RpcPeer } from "../../ipc/extensionHost";
import {
  comparePos,
  rangeEnd,
  rangeStart,
  type BufferId,
  type Pos,
} from "../core/types";
import { bufferOfFile, deleteBuffers } from "../session/buffers";
import { isFailed, machinePath, isModified } from "../session/model";
import { listBelow } from "../session/windows";
import type { ExtensionDiagnostics } from "./diagnostics";
import { Refusal } from "../../model/refusal";
import type { BrokerMethods, NewListBuffer } from "../../ipc/extensionBroker";
import type { EditorController } from "./controller";
import type { BufferFiles } from "./bufferFiles";
import type { PageHosts } from "./hosts";

const notOpen = (path: string) =>
  new Error(`${path} is not open in the Editor`);

export interface ExtensionEditorTarget
  extends Pick<EditorController, "session" | "apply"> {
  readonly sent: PageHosts["sent"];
  readonly finalLineEnd: BufferFiles["finalLineEnd"];
  readonly applyEdit: EditorController["applyWorkspaceEdit"];
  readonly diagnostics: ExtensionDiagnostics;
  appendToList(bufferId: BufferId, text: string): void;
  changed(): void;
  /**
   * `undefined` drops the buffer's own value. Why not, else `undefined` once
   * set.
   */
  setInBuffer(
    bufferId: BufferId,
    key: string,
    value: boolean | number | string | undefined,
  ): string | undefined;
}

/** At either end of it too. */
function contains(range: Decoration["range"], at: Pos): boolean {
  return (
    comparePos(rangeStart(range), at) <= 0 &&
    comparePos(at, rangeEnd(range)) <= 0
  );
}

export class ExtensionEditor {
  /** Decorations by extension and namespace, then file. */
  readonly #decorations = new Map<string, Map<string, readonly Decoration[]>>();
  /** List buffers by the broker's id. */
  readonly #lists = new Map<string, BufferId>();
  #rpc: RpcPeer | undefined;

  constructor(private readonly target: ExtensionEditorTarget) {}

  connect(rpc: RpcPeer): void {
    this.#rpc = rpc;
    // A new end may be a new broker (the UI host started again), which gives
    // what it keeps: what the old one gave goes.
    this.#decorations.clear();
    this.#lists.clear();
    this.target.diagnostics.clear();
    this.target.changed();
    rpc.handle("editor/documents", () => ({ documents: this.documents() }));
    rpc.handle("editor/read", ({ file }) => ({ buffer: this.read(file) }));
    rpc.handle("editor/edit", async ({ file, edits, version }) => {
      await this.edit(file, edits, version);
      return null;
    });
    rpc.handle("editor/listBuffer", (params) => {
      this.listBuffer(params);
      return null;
    });
    rpc.handle("editor/listAppend", ({ id, text }) => {
      this.target.appendToList(this.#list(id), text);
      return null;
    });
    rpc.handle("editor/listClose", ({ id }) => {
      this.closeList(id);
      return null;
    });
    rpc.handle("editor/setBufferSetting", ({ file, key, value }) => {
      this.setBufferSetting(file, key, value);
      return null;
    });
    rpc.on("editor/decorations", ({ repository, name, file, items }) => {
      this.setDecorations(repository, name, file, items);
    });
    rpc.on("editor/diagnostics", ({ repository, name, file, items }) => {
      this.setDiagnostics(repository, name, file, items);
    });
  }

  #path(file: string): string {
    return normalisePath(this.target.session.root, file);
  }

  #open(file: string): {
    readonly path: string;
    readonly bufferId: BufferId;
  } {
    const path = this.#path(file);
    const buffer = bufferOfFile(this.target.session, machineFile(path));
    if (buffer === undefined) throw notOpen(path);
    return { path, bufferId: buffer };
  }

  documents(): DocumentInfo[] {
    const out: DocumentInfo[] = [];
    for (const entry of this.target.session.buffers.values()) {
      const file = machinePath(entry);
      if (file === undefined) continue;
      const sent = this.target.sent(entry.number);
      if (sent === undefined) continue;
      out.push({
        file,
        languageId: sent.language,
        version: sent.version,
        modified: isModified(entry),
      });
    }
    return out;
  }

  /** `null` when none is loaded (the broker reads the disk). */
  read(file: string): BrokerMethods["editor/read"]["result"]["buffer"] {
    const buffer = bufferOfFile(this.target.session, machineFile(file));
    if (buffer === undefined) return null;
    const sent = this.target.sent(buffer);
    if (sent === undefined) return null;
    const { text, version } = sent;
    return { text, version, finalLineEnd: this.target.finalLineEnd(buffer) };
  }

  async edit(
    file: string,
    edits: readonly TextEdit[],
    version: number,
  ): Promise<void> {
    const { path, bufferId: buffer } = this.#open(file);
    if (this.target.sent(buffer) === undefined) throw notOpen(path);
    const refused = await this.target.applyEdit([
      { kind: "edit", file: machineFile(path), version, edits },
    ]);
    if (refused !== undefined) throw new Refusal(refused);
  }

  /** `value` `null` drops it. */
  setBufferSetting(
    file: string,
    key: string,
    value: boolean | number | string | null,
  ): void {
    const { bufferId: buffer } = this.#open(file);
    const refused = this.target.setInBuffer(buffer, key, value ?? undefined);
    if (refused !== undefined) throw new Error(refused);
  }

  documentChanged(
    file: FileRef,
    version: number,
    changes: readonly TextEdit[],
  ): void {
    if (file.on !== "machine") return;
    const rpc = this.#rpc;
    if (!isOpen(rpc)) return;
    rpc.notify("editor/changed", { file: file.path, version, changes });
  }

  setDecorations(
    repository: ExtensionKey,
    namespace: string,
    file: string,
    items: readonly Decoration[],
  ): void {
    const key = `${repository}\u0000${namespace}`;
    const files = this.#decorations.get(key) ?? new Map();
    this.#decorations.set(key, files);
    if (items.length === 0) files.delete(this.#path(file));
    else files.set(this.#path(file), items);
    this.target.changed();
  }

  setDiagnostics(
    repository: ExtensionKey,
    source: string,
    file: string,
    items: readonly Diagnostic[],
  ): void {
    this.target.diagnostics.set(source, this.#path(file), items, repository);
  }

  decorationsOf(file: string | undefined): readonly Decoration[] {
    if (file === undefined) return [];
    const all: Decoration[] = [];
    for (const files of this.#decorations.values())
      all.push(...(files.get(file) ?? []));
    return all;
  }

  /** For `K`. */
  hoversAt(file: string | undefined, at: Pos): readonly string[] {
    return this.decorationsOf(file)
      .filter((one) => one.hover !== undefined && contains(one.range, at))
      .map((one) => one.hover as string);
  }

  hasHovers(file: string | undefined): boolean {
    return this.decorationsOf(file).some((one) => one.hover !== undefined);
  }

  listBuffer(params: NewListBuffer): void {
    const s = this.target.session;
    const { step, bufferId: buffer } = listBelow(s, {
      title: params.title,
      text: params.text,
      ...(params.language === undefined ? {} : { language: params.language }),
      ...(params.follow === true ? { follow: true } : {}),
    });
    this.target.apply(step);
    if (isFailed(step))
      throw new Refusal(
        step.error?.words ?? "一覧のバッファを表示できませんでした",
      );
    this.#lists.set(params.id, buffer);
  }

  closeList(id: string): void {
    const buffer = this.#list(id);
    this.#lists.delete(id);
    if (!this.target.session.buffers.has(buffer)) return;
    const step = deleteBuffers(this.target.session, {
      buffers: [buffer],
      force: true,
      wipe: true,
    });
    this.target.apply(step);
    if (isFailed(step))
      throw new Refusal(
        step.error?.words ?? "一覧のバッファを閉じられませんでした",
      );
  }

  #list(id: string): BufferId {
    const buffer = this.#lists.get(id);
    if (buffer === undefined || !this.target.session.buffers.has(buffer))
      throw new Error(`no list buffer ${id} on this Editor page`);
    return buffer;
  }
}
