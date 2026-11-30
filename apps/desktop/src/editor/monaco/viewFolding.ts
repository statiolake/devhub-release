/**
 * The `Folding` of one Monaco editor (`core/view.ts`, `docs/editor.md`
 * "Folding"): Monaco's own indentation folding, driven by the engine.
 *
 * Monaco's folding controller recomputes its regions asynchronously, 200 ms
 * after an edit, but the engine is synchronous and a macro may edit and fold
 * in one go. So every read first brings the controller's `FoldingModel` up to
 * date the way the controller itself does (`computeRanges` of the model with
 * the language's folding rules, then `FoldingModel.update`), which keeps the
 * collapsed state of regions that are still there. Folds close and open
 * through `FoldingModel.toggleCollapseState`, so Monaco's hidden areas, its
 * decorations and the view lines follow at once.
 *
 * Like `viewGeometry.ts`, this file reaches into Monaco's internals (the
 * controller's `foldingModel`, the model's regions); `FoldingInternals` lists
 * every member used, so a Monaco upgrade breaks here and the Electron test
 * says so. The strategy is `indentation` (`options.ts`), so the controller's
 * range provider is the same computation.
 */

import type { FoldRegion, Folding } from "../core/view";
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

interface FoldingRules {
  readonly offSide?: boolean;
  readonly markers?: unknown;
}

interface LanguageConfigurationService {
  getLanguageConfiguration(languageId: string): {
    readonly foldingRules?: FoldingRules;
  };
}

export class MonacoFolding implements Folding {
  /** The model version the folding model was last brought up to (`current`). */
  private upTo:
    | { model: monaco.editor.ITextModel; version: number }
    | undefined;

  constructor(private readonly editor: monaco.editor.ICodeEditor) {}

  /**
   * The controller's folding model, brought up to date with the text: the
   * ranges are computed again only when the text changed since (a fold
   * command reads the regions several times, and the computation is over the
   * whole model). `undefined` when Monaco has no folding for the model: a
   * large file (`isTooLargeForTokenization`, `docs/editor.md` "Large
   * files"), which then has no folds.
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
      if (
        (
          model as unknown as { isTooLargeForTokenization(): boolean }
        ).isTooLargeForTokenization()
      )
        return undefined;
      throw new Error("MonacoFolding: folding is off for this model");
    }
    const version = model.getVersionId();
    if (this.upTo?.model === model && this.upTo.version === version)
      return folding;
    const rules = (
      foldingInternals.languageConfiguration() as LanguageConfigurationService
    ).getLanguageConfiguration(model.getLanguageId()).foldingRules;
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
        startLine: regions.getStartLineNumber(i),
        endLine: regions.getEndLineNumber(i),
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
