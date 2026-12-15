/**
 * A Workspace's `editor` for extensions, the Editor page's half
 * (`docs/editor-extensions.md`, "The API"): what the broker asks over
 * the page's port to the UI host (`editor/*`), files named as the machine
 * names them (the broker maps a toolchain part's).
 *
 * - **Documents and versions.** A document is a file buffer the hosts have
 *   (`PageHosts.documents`: read, not in the large-file mode); its version
 *   is the hosts' (`PageHosts.version`), the one `ui.active`, `read`,
 *   `onDidChange` tell and `edit` is checked against.
 * - **`edit`**: the file's buffer must be loaded and at the version, and
 *   modifiable (E21); then the edit applier checks the ranges and
 *   makes it one undo step, the reload path's.
 * - **`onDidChange`**: every change the hosts are sent (`documentChanged`),
 *   told to the broker, a whole text's with the old text's extent.
 * - **Decorations and diagnostics** replace an extension's under their
 *   namespace or source per file; diagnostics join the servers'
 *   (`ExtensionDiagnostics`), decorations are drawn by `markers.ts` and their
 *   hovers join `K`'s.
 * - **List buffers**: a `list` buffer below the current window, by the
 *   broker's id; text appended (`appendList`), the windows on its last line
 *   kept there when it follows; `close` wipes it.
 * - **A buffer's setting** (`settings.set` with `file`): the extension's
 *   setting's own value in that file's buffer, as `:setbuffer` there.
 */

import type {
  EditorDecorationWire,
  EditorDiagnosticWire,
  TextEditWire,
} from "../../ipc/extensionBroker";
import type { DocFile, RpcPeer } from "../../ipc/extensionHost";
import type { WorkspaceEdit } from "../core/languageFeatures";
import type { Pos } from "../core/types";
import { addList, bufferForPath, deleteBuffers } from "../session/buffers";
import {
  currentWindowIfAny,
  isFailed,
  normalisePath,
  type BufferNumber,
  type Session,
  type Step,
} from "../session/model";
import { splitWindow, tabWindow } from "../session/windows";
import type { ExtensionDiagnostics } from "./diagnostics";

/** What this needs of the controller. */
export interface ExtensionEditorTarget {
  readonly session: Session;
  apply(step: Step): void;
  /** A loaded file buffer's text and language, once read; `undefined` before. */
  text(
    buffer: BufferNumber,
  ): { readonly text: string; readonly languageId: string } | undefined;
  /** The version the hosts have (`PageHosts.version`). */
  version(buffer: BufferNumber): number | undefined;
  /** The edit applier (`EditApplier.apply`): the refusal in words, else `undefined`. */
  applyEdit(edit: WorkspaceEdit): Promise<string | undefined>;
  readonly diagnostics: ExtensionDiagnostics;
  /** `text` into a list buffer's model; the windows on its last line kept there when it follows. */
  appendToList(buffer: BufferNumber, text: string): void;
  /** Draw again (decorations). */
  changed(): void;
  /**
   * An extension's setting's own value in a buffer (`:setbuffer` there),
   * `undefined` dropping it: why not, else `undefined` once set.
   */
  setInBuffer(
    buffer: BufferNumber,
    key: string,
    value: boolean | number | string | undefined,
  ): string | undefined;
}

function contains(range: EditorDecorationWire["range"], at: Pos): boolean {
  const after = (l: number, c: number) =>
    at.lineNumber > l || (at.lineNumber === l && at.column >= c);
  const before = (l: number, c: number) =>
    at.lineNumber < l || (at.lineNumber === l && at.column <= c);
  return (
    after(range.startLineNumber, range.startColumn) &&
    before(range.endLineNumber, range.endColumn)
  );
}

export class ExtensionEditor {
  /** Decorations by extension and namespace, then file. */
  readonly #decorations = new Map<
    string,
    Map<string, readonly EditorDecorationWire[]>
  >();
  /** List buffers by the broker's id. */
  readonly #lists = new Map<string, BufferNumber>();
  #rpc: RpcPeer | undefined;

  constructor(private readonly target: ExtensionEditorTarget) {}

  /** A new end to the UI host: the broker's requests are answered on it. */
  connect(rpc: RpcPeer): void {
    this.#rpc = rpc;
    // A new end may be a new broker (the UI host started again): it gives
    // what it keeps, so what the old one gave goes.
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
    rpc.on("editor/decorations", ({ extension, name, file, items }) => {
      this.setDecorations(extension, name, file, items);
    });
    rpc.on("editor/diagnostics", ({ extension, name, file, items }) => {
      this.setDiagnostics(extension, name, file, items);
    });
  }

  #path(file: string): string {
    return normalisePath(this.target.session.root, file);
  }

  documents(): {
    file: string;
    languageId: string;
    version: number;
    modified: boolean;
  }[] {
    const out = [];
    for (const entry of this.target.session.buffers.values()) {
      // An extension sees the machine's files: a container file is none.
      if (
        entry.kind !== "file" ||
        entry.path === undefined ||
        entry.on !== undefined
      )
        continue;
      const version = this.target.version(entry.number);
      const loaded = this.target.text(entry.number);
      if (version === undefined || loaded === undefined) continue;
      out.push({
        file: entry.path,
        languageId: loaded.languageId,
        version,
        modified: entry.modified,
      });
    }
    return out;
  }

  /** The file's buffer and its version; `null` when none is loaded (the broker reads the disk). */
  read(file: string): { text: string; version: number } | null {
    const buffer = bufferForPath(this.target.session, file);
    if (buffer === undefined) return null;
    const loaded = this.target.text(buffer);
    const version = this.target.version(buffer);
    if (loaded === undefined || version === undefined) return null;
    return { text: loaded.text, version };
  }

  async edit(
    file: string,
    edits: readonly TextEditWire[],
    version: number,
  ): Promise<void> {
    const path = this.#path(file);
    const buffer = bufferForPath(this.target.session, path);
    const now = buffer === undefined ? undefined : this.target.version(buffer);
    if (buffer === undefined || now === undefined)
      throw new Error(`E: ${path} is not open in the Editor`);
    if (this.target.session.buffers.get(buffer)?.readOnly === true)
      throw new Error(`E21: 読み取り専用のため変更できません: ${path}`);
    if (now !== version)
      throw new Error(
        `E: ${path} changed since the edit was made (version ${String(version)}, now ${String(now)}): nothing was changed`,
      );
    const refused = await this.target.applyEdit([
      { file: { on: "machine", path }, version, edits },
    ]);
    if (refused !== undefined) throw new Error(refused);
  }

  /**
   * `settings.set` at a file's buffer: its own value of the setting `key`
   * (`null` drops it), as `:setbuffer` in it sets; refused in words when
   * the file has no buffer or the setting no buffer value.
   */
  setBufferSetting(
    file: string,
    key: string,
    value: boolean | number | string | null,
  ): void {
    const path = this.#path(file);
    const buffer = bufferForPath(this.target.session, path);
    if (buffer === undefined)
      throw new Error(`E: ${path} is not open in the Editor`);
    const refused = this.target.setInBuffer(buffer, key, value ?? undefined);
    if (refused !== undefined) throw new Error(`E: ${refused}`);
  }

  /** A buffer the hosts have changed: told to the broker (`editor.onDidChange`). */
  documentChanged(
    file: DocFile,
    version: number,
    changes: readonly TextEditWire[],
  ): void {
    if (file.on !== "machine") return;
    const rpc = this.#rpc;
    if (rpc === undefined || rpc.closed) return;
    rpc.notify("editor/changed", { file: file.path, version, changes });
  }

  setDecorations(
    extension: string,
    namespace: string,
    file: string,
    items: readonly EditorDecorationWire[],
  ): void {
    const key = `${extension}\u0000${namespace}`;
    const files = this.#decorations.get(key) ?? new Map();
    this.#decorations.set(key, files);
    if (items.length === 0) files.delete(this.#path(file));
    else files.set(this.#path(file), items);
    this.target.changed();
  }

  setDiagnostics(
    extension: string,
    source: string,
    file: string,
    items: readonly EditorDiagnosticWire[],
  ): void {
    this.target.diagnostics.set(source, this.#path(file), items, extension);
  }

  /** Every extension's decorations of `file` (a buffer's path). */
  decorationsOf(file: string | undefined): readonly EditorDecorationWire[] {
    if (file === undefined) return [];
    const all: EditorDecorationWire[] = [];
    for (const files of this.#decorations.values())
      all.push(...(files.get(file) ?? []));
    return all;
  }

  /** The hovers of `file`'s decorations at `at`, for `K`. */
  hoversAt(file: string | undefined, at: Pos): readonly string[] {
    return this.decorationsOf(file)
      .filter((one) => one.hover !== undefined && contains(one.range, at))
      .map((one) => one.hover as string);
  }

  /** Whether `file` has a decoration with a hover. */
  hasHovers(file: string | undefined): boolean {
    return this.decorationsOf(file).some((one) => one.hover !== undefined);
  }

  listBuffer(params: {
    readonly id: string;
    readonly title: string;
    readonly text: string;
    readonly language?: string;
    readonly follow?: boolean;
  }): void {
    const s = this.target.session;
    // Below the window with the keyboard; with none, in a tab of its own.
    const from = currentWindowIfAny(s)?.id;
    const added = addList(s, {
      title: params.title,
      text: params.text,
      ...(from === undefined ? {} : { from }),
      ...(params.language === undefined ? {} : { language: params.language }),
      ...(params.follow === true ? { follow: true } : {}),
    });
    const step =
      from === undefined
        ? tabWindow(added.session, { buffer: added.buffer })
        : splitWindow(added.session, {
            side: "below",
            window: from,
            buffer: added.buffer,
          });
    this.target.apply(step);
    if (isFailed(step))
      throw new Error(step.error ?? "the list buffer could not be shown");
    this.#lists.set(params.id, added.buffer);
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
      throw new Error(step.error ?? "the list buffer could not be closed");
  }

  #list(id: string): BufferNumber {
    const buffer = this.#lists.get(id);
    if (buffer === undefined || !this.target.session.buffers.has(buffer))
      throw new Error(`no list buffer ${id} on this Editor page`);
    return buffer;
  }
}
