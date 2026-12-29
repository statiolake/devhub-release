/**
 * The diagnostics as they are drawn (`docs/language-servers.md`): a buffer's
 * servers' joined with the extensions' of its file, its model's markers and
 * decorations, and each window's signs and virtual text.
 */

import { primaryOf } from "../core/types";
import type { EditorSettingKey } from "../../model/editorSettings";
import type { TextBuffer } from "../core/buffer";
import type { Diagnostic } from "../../model/languageRequests";
import type { OptionStore } from "../core/optionStore";
import type { DiagnosticDrawing } from "../core/options/diagnosticopt";
import { MonacoBuffer } from "../monaco/buffer";
import {
  machinePath,
  type BufferNumber,
  type Session,
  type WindowId,
} from "../session/model";
import type { BufferTexts } from "./bufferTexts";
import type { ExtensionDiagnostics } from "./diagnostics";
import type { EditorWindows, Mounted } from "./editorWindows";
import type { ExtensionEditor } from "./extensionEditor";
import type { PageHosts } from "./hosts";
import { DecorationSync, MarkerSync, WindowDiagnostics } from "./markers";

/** What this needs of the controller (`EditorController.diagnosticsTarget`). */
export interface DiagnosticsDrawnTarget {
  readonly session: Session;
  readonly options: OptionStore;
  readonly texts: BufferTexts;
  readonly windows: EditorWindows;
  readonly hosts: PageHosts;
  readonly extensions: ExtensionDiagnostics;
  readonly extensionEditor: ExtensionEditor;
}

export class DiagnosticsDrawn {
  private readonly markers = new MarkerSync();
  private readonly inWindows = new WindowDiagnostics();
  private readonly decorations = new DecorationSync();

  constructor(private readonly editor: DiagnosticsDrawnTarget) {}

  private pathOf(buffer: BufferNumber): string | undefined {
    return machinePath(this.editor.session.buffers.get(buffer));
  }

  /** A buffer's diagnostics: its servers' joined with the extensions' of its file. */
  of(buffer: BufferNumber): readonly Diagnostic[] {
    return this.editor.extensions.join(
      this.editor.hosts.diagnostics(buffer),
      this.pathOf(buffer),
    );
  }

  /** Each model's markers follow its buffer's diagnostics, and each window's signs and virtual text. */
  sync(): void {
    for (const m of this.editor.windows.mounted.values()) this.drawIn(m);
    for (const loaded of this.editor.texts.models.values()) {
      const { underline } = this.drawing(
        new MonacoBuffer(loaded.number, loaded.model),
      );
      this.markers.set(loaded.model, underline ? this.of(loaded.number) : []);
      this.decorations.set(
        loaded.model,
        this.editor.extensionEditor.decorationsOf(this.pathOf(loaded.number)),
      );
    }
  }

  /** A window's signs and virtual text, at its primary cursor's line. */
  private drawIn(m: Mounted): void {
    const set = m.engine.cursors;
    this.inWindows.set(m.editor, {
      drawing: this.drawing(m.lines, m.window),
      list: this.of(m.buffer),
      cursorLine: primaryOf(set).head.lineNumber,
    });
  }

  /** `editor.diagnostics.*` in `buffer` (and `window`): what to draw. */
  private drawing(buffer: TextBuffer, window?: WindowId): DiagnosticDrawing {
    const get = (key: EditorSettingKey) =>
      this.editor.options.get(key, buffer, window);
    return {
      underline: get("editor.diagnostics.underline") === true,
      signs: get("editor.diagnostics.signs") === true,
      virtualText: get(
        "editor.diagnostics.virtual_text",
      ) as DiagnosticDrawing["virtualText"],
    };
  }
}
