/**
 * What the extension hosts and the broker know of this Editor
 * (`docs/language-servers.md`): the buffers the hosts may have
 * (`PageHosts.documents`), the languages open here (`language:<id>`), and
 * the buffer the person is in (`ui.active`).
 */

import { keymapMode } from "../core/modes";
import { isLargeModel } from "../monaco/options";
import type { ActiveEditorWire } from "../../ipc/extensionBroker";
import type { RpcPeer } from "../../ipc/extensionHost";
import { settingSourceLabel, sourceWords } from "../../model/settingCommands";
import type { LspInfoView } from "../core/context";
import type { OptionStore } from "../core/optionStore";
import { asOneRange, selectionTarget } from "../core/targets";
import { isVisual, primaryFirst, range } from "../core/types";
import { MonacoBuffer } from "../monaco/buffer";
import type { monaco } from "../monaco/load";
import {
  bufferName,
  bufferOf,
  machinePath,
  type BufferNumber,
  type Session,
  type WindowId,
} from "../session/model";
import type { BufferTexts } from "./bufferTexts";
import type { EditorWindows } from "./editorWindows";
import {
  asFileText,
  type HostDocSource,
  type HostDocument,
  type PageHosts,
} from "./hosts";
import type { LanguageActivation } from "./languageActivation";

/** What this needs of the controller (`EditorController.documentsTarget`). */
export interface HostDocumentsTarget {
  readonly session: Session;
  readonly options: OptionStore;
  readonly texts: BufferTexts;
  readonly windows: EditorWindows;
  readonly hosts: PageHosts;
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
  /** What the broker was last told of the current window (`ui.active`). */
  private toldActive: string | undefined;

  constructor(private readonly editor: HostDocumentsTarget) {}

  /** A new port to the broker: what it is told from now on goes there, the current window anew. */
  connect(broker: RpcPeer): void {
    this.broker = broker;
    this.toldActive = undefined;
  }

  /** The new port is heard by everyone it is for: the languages open here, and the current window. */
  connected(broker: RpcPeer): void {
    this.editor.activation.connect(broker);
    this.tellActive();
  }

  /**
   * Why buffer `number` is not given to the hosts (`sync`), in words
   * `:lsp info` and the status item say beside each server of its
   * language; `undefined`: it is given.
   */
  unsent(number: BufferNumber): string | undefined {
    const entry = this.editor.session.buffers.get(number);
    if (entry?.file === undefined)
      return "このバッファはファイルではないため、言語サーバーは読めません";
    const loaded = this.editor.texts.models.get(number);
    if (loaded === undefined || loaded.file?.status !== "ready")
      return "ファイルをまだ読み込んでいません";
    if (isLargeModel(loaded.model))
      return "ファイルが大きいため（Monaco の大きなファイルのモード）、言語サーバーに渡していません";
    return undefined;
  }

  /** `:lsp info` for `buffer` (`LspHost.info`). */
  info(buffer: BufferNumber): LspInfoView {
    const s = this.editor.session;
    return {
      buffer: bufferName(s, bufferOf(s, buffer)),
      ...this.editor.hosts.standing.view(
        buffer,
        this.editor.texts.models.get(buffer)?.model.getLanguageId() ??
          "plaintext",
        this.unsent(buffer),
      ),
    };
  }

  /**
   * Tell the hosts which buffers they may have: a file's, read, not in
   * Monaco's large-file mode. Never a `list` or `page` buffer, nor an
   * untitled one, which no server can name.
   */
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
   * A server's gate (`enabledBy`) in buffer `buffer`: `undefined` while it
   * is `true` (or not declared yet: no extension's settings have come),
   * else where it is set `false`, in the words `:set` shows the person.
   */
  private gateOff(key: string, buffer: BufferNumber): string | undefined {
    const { options } = this.editor;
    if (options.find(key) === undefined) return undefined;
    const resolved = options.resolveIn(key, buffer);
    if (resolved === undefined || resolved.value !== false) return undefined;
    return settingSourceLabel(resolved.source, key, resolved.language);
  }

  /**
   * The current window's file, language, version, cursors and mode, to the
   * broker whenever they differ from what it was last told; `null` when the
   * window shows no file (a list, a page, an untitled buffer).
   */
  tellActive(): void {
    const rpc = this.broker;
    if (rpc === undefined) return;
    const m = this.editor.windows.current;
    const entry =
      m === undefined ? undefined : this.editor.session.buffers.get(m.buffer);
    let active: ActiveEditorWire | null = null;
    const path = machinePath(entry);
    // An extension's `ui.active` is a machine file: a container file is none.
    if (m !== undefined && entry?.kind === "file" && path !== undefined) {
      const mode = m.engine.mode;
      active = {
        file: path,
        languageId: m.model.getLanguageId(),
        // The hosts' version (`PageHosts.version`), the one `editor.edit`
        // is checked against; 0 for a buffer they do not have (large file).
        version: this.editor.hosts.version(m.buffer) ?? 0,
        selections: primaryFirst(m.engine.cursors).map((c) =>
          isVisual(mode)
            ? asOneRange(
                m.model,
                selectionTarget(m.model, c, mode, m.model.getOptions().tabSize),
              )
            : range(c.head, c.head),
        ),
        mode: m.engine.awaitedLine !== undefined ? "cmdline" : keymapMode(mode),
        settings: this.extensionSettingsIn(m.buffer, m.window),
      };
    }
    const told = JSON.stringify(active);
    if (told === this.toldActive) return;
    this.toldActive = told;
    rpc.notify("ui/active", { active });
  }

  /**
   * Every extension's setting in effect in buffer `buffer` (shown in
   * `window`), with where it comes from in the API's English words
   * (`sourceWords`, not the person's `settingSourceLabel`): each extension reads
   * its own (`ui.active`).
   */
  private extensionSettingsIn(
    buffer: BufferNumber,
    window: WindowId,
  ): ActiveEditorWire["settings"] {
    const { options } = this.editor;
    const out: Record<
      string,
      { value: boolean | number | string; from: string }
    > = {};
    for (const setting of options.extensionSettings()) {
      const resolved = options.resolveIn(setting.key, buffer, window);
      if (resolved !== undefined)
        out[setting.key] = {
          value: resolved.value,
          from: sourceWords(resolved.source, setting.key, resolved.language),
        };
    }
    return out;
  }
}
