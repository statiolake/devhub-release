/**
 * The `Folding` of one Monaco editor, by the internals of Monaco's own folding
 * controller, which no other file touches: `docs/editor.md` "Folding".
 */

import { isLargeModel } from "./options";
import type { FoldRegion, Folding } from "../core/view";
import { foldingRules } from "./languageConfig";
import { foldingInternals, monaco } from "./load";

interface RegionsInternals {
  readonly length: number;
  getStartLineNumber(index: number): number;
  getEndLineNumber(index: number): number;
  isCollapsed(index: number): boolean;
  toRegion(index: number): unknown;
}

interface FoldingModelInternals {
  readonly regions: RegionsInternals;
  update(newRegions: unknown, selection?: undefined): void;
  toggleCollapseState(regions: unknown[]): void;
}

interface FoldingControllerInternals {
  readonly foldingModel: FoldingModelInternals | null;
}

export class MonacoFolding implements Folding {
  /** What the folding model was last brought up to. */
  private upTo:
    | { model: monaco.editor.ITextModel; version: number }
    | undefined;

  constructor(private readonly editor: monaco.editor.ICodeEditor) {}

  /**
   * The controller's folding model, brought up to date with the text as the
   * controller itself does: its range provider is the same computation
   * (`foldingStrategy: "indentation"`), and `update` keeps the collapsed state
   * of the regions still there. Only when the text changed since: a fold
   * command reads the regions several times, and the computation is over the
   * whole model. `undefined`: no folds, in a large file or with folding off (a
   * page's view, `viewParts.tsx`).
   */
  private current(): FoldingModelInternals | undefined {
    const controller = this.editor.getContribution(
      "editor.contrib.folding",
    ) as FoldingControllerInternals | null;
    const model = this.editor.getModel();
    if (!controller || !model) {
      throw new Error("MonacoFolding: the editor has no folding or no model");
    }
    const folding = controller.foldingModel;
    if (!folding) {
      if (!this.editor.getOption(monaco.editor.EditorOption.folding))
        return undefined;
      if (isLargeModel(model)) return undefined;
      throw new Error("MonacoFolding: folding is off for this model");
    }
    const version = model.getVersionId();
    if (this.upTo?.model === model && this.upTo.version === version)
      return folding;
    const rules = foldingRules(model.getLanguageId());
    folding.update(
      foldingInternals.computeRanges(model, !!rules?.offSide, rules?.markers),
    );
    this.upTo = { model, version };
    return folding;
  }

  regions(): readonly FoldRegion[] {
    const folding = this.current();
    if (!folding) return [];
    const { regions } = folding;
    const out: FoldRegion[] = [];
    for (let i = 0; i < regions.length; i++) {
      out.push({
        start: regions.getStartLineNumber(i),
        end: regions.getEndLineNumber(i),
        collapsed: regions.isCollapsed(i),
      });
    }
    return out;
  }

  setCollapsed(startLines: readonly number[], collapsed: boolean): void {
    const folding = this.current();
    const regions = folding?.regions;
    const wanted = new Set(startLines);
    const toggle: unknown[] = [];
    for (let i = 0; regions && i < regions.length; i++) {
      if (!wanted.delete(regions.getStartLineNumber(i))) continue;
      if (regions.isCollapsed(i) !== collapsed)
        toggle.push(regions.toRegion(i));
    }
    if (wanted.size > 0) {
      throw new Error(
        `MonacoFolding: no fold starts on line ${[...wanted].join(", ")}`,
      );
    }
    folding?.toggleCollapseState(toggle);
  }
}
