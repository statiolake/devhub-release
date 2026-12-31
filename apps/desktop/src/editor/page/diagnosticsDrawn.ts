/**
 * The diagnostics as they are drawn (`docs/language-servers.md` "Features, keys
 * and how each is drawn").
 */

import { type BufferId, primaryOf } from "../core/types";
import type { EditorSettingKey } from "../../model/editorSettings";
import type { TextBuffer } from "../core/buffer";
import type { Diagnostic } from "../../model/languageRequests";
import type { OptionStore } from "../core/optionStore";
import type { DiagnosticDrawing } from "../core/options/diagnosticopt";
import { MonacoBuffer } from "../monaco/buffer";
import { machinePath } from "../session/model";
import type { PageId } from "../../model/ids";
import type { ExtensionDiagnostics } from "./diagnostics";
import type { Mounted } from "./editorWindows";
import { DecorationSync, MarkerSync, WindowDiagnostics } from "./markers";
import type { EditorController } from "./controller";

export interface DiagnosticsDrawnTarget
  extends Pick<
    EditorController,
    "session" | "texts" | "windows" | "hosts" | "extensionEditor"
  > {
  readonly options: OptionStore;
  readonly extensions: ExtensionDiagnostics;
}

export class DiagnosticsDrawn {
  private readonly markers = new MarkerSync();
  private readonly inWindows = new WindowDiagnostics();
  private readonly decorations = new DecorationSync();

  constructor(private readonly editor: DiagnosticsDrawnTarget) {}

  private pathOf(bufferId: BufferId): string | undefined {
    return machinePath(this.editor.session.buffers.get(bufferId));
  }

  of(bufferId: BufferId): readonly Diagnostic[] {
    return this.editor.extensions.join(
      this.editor.hosts.diagnostics(bufferId),
      this.pathOf(bufferId),
    );
  }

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

  private drawIn(m: Mounted): void {
    const set = m.engine.cursors;
    this.inWindows.set(m.editor, {
      drawing: this.drawing(m.lines, m.windowId),
      list: this.of(m.bufferId),
      cursorLine: primaryOf(set).head.lineNumber,
    });
  }

  private drawing(buffer: TextBuffer, windowId?: PageId): DiagnosticDrawing {
    const get = (key: EditorSettingKey) =>
      this.editor.options.get(key, buffer, windowId);
    return {
      underline: get("editor.diagnostics.underline") === true,
      signs: get("editor.diagnostics.signs") === true,
      virtualText: get(
        "editor.diagnostics.virtual_text",
      ) as DiagnosticDrawing["virtualText"],
    };
  }
}
