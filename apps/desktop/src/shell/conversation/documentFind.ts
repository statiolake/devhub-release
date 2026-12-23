/**
 * The find bar's search of a drawn document (`find/FindBar.tsx`): a
 * conversation's transcript, a Markdown preview's body.
 *
 * It searches from the bottom up in slices (`transcriptSearch.ts`), marks
 * the matches on view, the current one more strongly (`findHighlights.ts`),
 * and brings the current one into view, opening whatever it is folded inside
 * (`findInTranscript.ts`). The count follows the document as it grows, and
 * the current match stays where it is.
 */

import type { FindOptions, FindStatus } from "../../model/find";
import type { FindEngine, FindHears } from "../find/engine";
import { SKIPPED_EVENT } from "./chunkElements";
import { clearMatches, paintMatches } from "./findHighlights";
import { revealMatch, scrollMatchIntoView } from "./findInTranscript";
import { TranscriptSearch } from "./transcriptSearch";

/** How many frames a match brought into view is centred again as what is around it is laid out. */
const SETTLE_FRAMES = 4;

export class DocumentFind implements FindEngine {
  readonly #search: TranscriptSearch;
  readonly #scroller: Element;
  readonly #shown: FindHears["shown"];
  readonly #resized: ResizeObserver;
  #frame = 0;
  /** What was painted: the band around the view, and where the document was then. */
  #band: { top: number; bottom: number; at: number } | undefined;
  /** How many moves of the current match were brought into view (`SearchStatus.moves`). */
  #shownMoves = 0;

  /** Where a query starts: undefined is the end (`TranscriptSearch.setQuery`). */
  readonly #from: Element | undefined;

  /**
   * `scroller`: what `root` scrolls in. `from`: where a new query's first
   * match is looked for: a conversation's from its end up, a document's from
   * what was on view as the bar opened.
   */
  constructor(
    root: Element,
    scroller: Element,
    { changed, shown }: FindHears,
    from: "end" | "view" = "end",
  ) {
    this.#scroller = scroller;
    this.#shown = shown;
    const top = scroller.getBoundingClientRect().top;
    this.#from =
      from === "end"
        ? undefined
        : ([...root.children].find(
            (one) => one.getBoundingClientRect().bottom > top,
          ) ?? root);
    this.#search = new TranscriptSearch(root, () => {
      changed();
      this.#repaint();
      this.#showCurrent();
    });
    scroller.addEventListener("scroll", this.#scrolled, { passive: true });
    // An entry near the view is laid out only as it comes near: its matches
    // are painted then (`Layout`).
    root.addEventListener(SKIPPED_EVENT, this.#repaint, { capture: true });
    this.#resized = new ResizeObserver(this.#repaint);
    this.#resized.observe(root);
    this.#resized.observe(scroller);
  }

  setQuery(query: string, options: FindOptions): void {
    this.#search.setQuery(query, options, this.#from);
  }

  step(delta: 1 | -1): void {
    this.#search.step(delta);
  }

  status(): FindStatus {
    return this.#search.status();
  }

  refresh(): void {
    this.#search.refresh();
  }

  dispose(): void {
    this.#search.dispose();
    cancelAnimationFrame(this.#frame);
    this.#scroller.removeEventListener("scroll", this.#scrolled);
    this.#search.root.removeEventListener(SKIPPED_EVENT, this.#repaint, {
      capture: true,
    });
    this.#resized.disconnect();
    clearMatches(this);
  }

  // The matches on view are painted — however many there are, only those —
  // again as the document scrolls, changes size, or more are found.
  readonly #repaint = (): void => {
    this.#frame ||= requestAnimationFrame(() => {
      this.#frame = 0;
      this.#search.refresh();
      const view = this.#scroller.getBoundingClientRect();
      const top = view.top - view.height;
      const bottom = view.bottom + view.height;
      paintMatches(
        this,
        this.#search.rangesWithin(top, bottom),
        this.#search.currentRange(),
      );
      this.#band = {
        top,
        bottom,
        at: this.#search.root.getBoundingClientRect().top,
      };
    });
  };

  readonly #scrolled = (): void => {
    const band = this.#band;
    if (band !== undefined) {
      const moved = this.#search.root.getBoundingClientRect().top - band.at;
      const view = this.#scroller.getBoundingClientRect();
      if (view.top >= band.top + moved && view.bottom <= band.bottom + moved)
        return;
    }
    this.#repaint();
  };

  /**
   * A match made current on purpose — a step, a new query's last — is
   * brought into view; one kept as the document grows is not.
   */
  #showCurrent(): void {
    const { moves } = this.#search.status();
    if (moves === this.#shownMoves) return;
    this.#shownMoves = moves;
    const current = this.#search.currentRange();
    if (current === undefined) return;
    revealMatch(current, this.#search.root);
    // After the folds it opened are drawn open. Not cancelled when the
    // document grows in between: that must not lose the move. Centred
    // again for a few frames: the entries around a far match are laid out
    // only as the view arrives (`content-visibility: auto`), and their real
    // heights move it from where it was estimated to be. A newer move takes
    // over.
    const centre = (frames: number) =>
      requestAnimationFrame(() => {
        if (this.#shownMoves !== moves) return;
        scrollMatchIntoView(current);
        this.#shown(current.getBoundingClientRect());
        if (frames > 1) centre(frames - 1);
      });
    centre(SETTLE_FRAMES);
  }
}
