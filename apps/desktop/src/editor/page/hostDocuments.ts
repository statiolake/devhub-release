/**
 * What the extension hosts and the broker know of this Editor
 * (`docs/extensions.md`, "Hosts and the one RPC").
 */

import type { ShownBuffer } from "./editorWindows";
import { keymapMode } from "../core/modes";
import { isLargeModel } from "../monaco/options";
import type { ActiveEditorWire } from "../../ipc/extensionBroker";
import type { RpcPeer } from "../../ipc/extensionHost";
import { settingSourceLabel, sourceWords } from "../../model/settingCommands";
import type { LspInfoView } from "../core/context";
import type { OptionStore } from "../core/optionStore";
import { asOneRange } from "../core/targets";
import { type BufferId, isVisual, primaryFirst, range } from "../core/types";
import { MonacoBuffer } from "../monaco/buffer";
import type { monaco } from "../monaco/load";
import { bufferName, bufferOf, machinePath } from "../session/model";
import { asFileText, type HostDocSource, type HostDocument } from "./hosts";
import type { LanguageActivation } from "./languageActivation";
import type { EditorController } from "./controller";
import { selectedIn } from "./editorWindows";
import { PLAIN_TEXT } from "../../model/editorSettings";

export interface HostDocumentsTarget
  extends Pick<
    EditorController,
    "session" | "texts" | "windows" | "hosts" | "line"
  > {
  readonly options: OptionStore;
  readonly activation: LanguageActivation;
}

export class HostDocuments {
  /** Each model as the hosts hear it, made once. */
  private readonly sources = new WeakMap<
    monaco.editor.ITextModel,
    HostDocSource
  >();
  private syncing = false;
  private broker: RpcPeer | undefined;
  private toldActive: string | undefined;

  constructor(private readonly editor: HostDocumentsTarget) {}

  connect(broker: RpcPeer): void {
    this.broker = broker;
    this.toldActive = undefined;
  }

  connected(broker: RpcPeer): void {
    this.editor.activation.connect(broker);
    this.tellActive();
  }

  /** Why the buffer is not given to the hosts; `undefined`: it is given. */
  unsent(number: BufferId): string | undefined {
    const entry = this.editor.session.buffers.get(number);
    if (entry?.file === undefined)
      return "このバッファはファイルではないため、言語サーバーは読めません";
    const loaded = this.editor.texts.models.get(number);
    if (loaded === undefined) return "ファイルをまだ読み込んでいません";
    if (loaded.textAbsent !== undefined) return loaded.textAbsent;
    if (isLargeModel(loaded.model))
      return "ファイルが大きいため（Monaco の大きなファイルのモード）、言語サーバーに渡していません";
    return undefined;
  }

  info(bufferId: BufferId): LspInfoView {
    const s = this.editor.session;
    return {
      buffer: bufferName(s, bufferOf(s, bufferId)),
      ...this.editor.hosts.standing.view(
        bufferId,
        this.editor.texts.models.get(bufferId)?.model.getLanguageId() ??
          PLAIN_TEXT,
        this.unsent(bufferId),
      ),
    };
  }

  /** No server can name a `list`, a `page` or an untitled buffer. */
  sync(): void {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const s = this.editor.session;
      const docs: HostDocument[] = [];
      for (const loaded of this.editor.texts.models.values()) {
        const entry = s.buffers.get(loaded.number);
        const file = entry?.file;
        if (file === undefined || this.unsent(loaded.number) !== undefined)
          continue;
        let source = this.sources.get(loaded.model);
        if (source === undefined) {
          source = asFileText(new MonacoBuffer(loaded.number, loaded.model));
          this.sources.set(loaded.model, source);
        }
        docs.push({
          doc: loaded.number,
          // A container file is the server's own path (`convert.ts`).
          file,
          language: loaded.model.getLanguageId(),
          source,
          offBy: (key) => this.gateOff(key, loaded.number),
        });
      }
      this.editor.hosts.documents(docs);
      this.editor.activation.languages(docs.map((doc) => doc.language));
    } finally {
      this.syncing = false;
    }
  }

  /**
   * Where a server's gate (`enabledBy`) is set `false`; `undefined` while it is
   * `true` (or not declared yet: no extension's settings have come).
   */
  private gateOff(key: string, bufferId: BufferId): string | undefined {
    const { options } = this.editor;
    if (options.find(key) === undefined) return undefined;
    const resolved = options.resolveIn(key, bufferId);
    if (resolved === undefined || resolved.value !== false) return undefined;
    return settingSourceLabel(key, resolved);
  }

  /**
   * Tells the broker whenever it differs from what it was last told; `null`
   * when the window shows no file.
   */
  tellActive(): void {
    const rpc = this.broker;
    if (rpc === undefined) return;
    const m = this.editor.windows.current;
    const entry =
      m === undefined ? undefined : this.editor.session.buffers.get(m.bufferId);
    let active: ActiveEditorWire | null = null;
    const path = machinePath(entry);
    if (m !== undefined && entry?.kind === "file" && path !== undefined) {
      const mode = m.engine.mode;
      active = {
        file: path,
        languageId: m.model.getLanguageId(),
        // The hosts' version (`PageHosts.version`), the one `editor.edit`
        // is checked against; 0 for a buffer they do not have (large file).
        version: this.editor.hosts.version(m.bufferId) ?? 0,
        selections: primaryFirst(m.engine.cursors).map((c) =>
          isVisual(mode)
            ? asOneRange(m.model, selectedIn(m, c, mode))
            : range(c.head, c.head),
        ),
        mode: this.editor.line.openOver(m) ? "cmdline" : keymapMode(mode),
        settings: this.extensionSettingsIn(m),
      };
    }
    const told = JSON.stringify(active);
    if (told === this.toldActive) return;
    this.toldActive = told;
    rpc.notify("ui/active", { active });
  }

  /**
   * Every extension's setting in effect in the buffer, with where it comes from
   * in the API's English words (not the person's `settingSourceLabel`): each
   * extension reads its own.
   */
  private extensionSettingsIn(
    shown: ShownBuffer,
  ): ActiveEditorWire["settings"] {
    const { options } = this.editor;
    const out: Record<string, ActiveEditorWire["settings"][string]> = {};
    for (const setting of options.extensionSettings()) {
      const resolved = options.resolveIn(
        setting.key,
        shown.bufferId,
        shown.windowId,
      );
      if (resolved !== undefined)
        out[setting.key] = {
          value: resolved.value,
          from: sourceWords(setting.key, resolved),
        };
    }
    return out;
  }
}
