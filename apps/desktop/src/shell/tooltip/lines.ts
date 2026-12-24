/**
 * What a row's tooltip says, line by line (`tooltipState.ts`).
 *
 * A line is a fact and the mark in front of it, the row's own: no label word
 * says what the fact is ("branch", "path"), for the reader knows the mark
 * from the row. The words are said where nothing is seen, in the row's
 * accessible name, which is made of the same list of facts
 * (`components/sidebar/rowDescription.ts`), so the two cannot disagree.
 */

import type { Status } from "../components/StatusMark";
import type { GlyphName } from "../components/sidebar/icons";

/**
 * A fact in words (`TooltipFactLine`), or a measure drawn as a bar
 * (`TooltipMeterLine`), told apart by `kind`.
 */
export type TooltipLine = TooltipFactLine | TooltipMeterLine;

/** A fact in words, behind the mark the row would have drawn for it. */
export interface TooltipFactLine {
  /** Absent: a line is a fact unless it says it is something else. */
  readonly kind?: undefined;
  readonly icon?: GlyphName;
  /** The state the line says, drawn as the row draws it, in place of an icon. */
  readonly status?: Status;
  readonly text: string;
  /**
   * How the line is set. The name of the thing is `name`; anything that
   * qualifies it is `muted`; `note` is the stronger dim ink for a reason
   * something is not happening; `danger` is a failure.
   */
  readonly style?: "name" | "muted" | "note" | "danger";
  /**
   * The colour this line's icon takes where the fact is one to act on, or
   * plainly not. A state has its own (`status`).
   */
  readonly tone?: "waiting" | "unknown";
  /**
   * Where this fact leads, when the fact is a place.
   *
   * Three of a row's facts name a page on GitHub — the repository, the Issue,
   * the pull request — and the row's tooltip is where they are followed: the
   * row's own marks carry no hover and the folder glyph is inert, so the box
   * a person is reading is the thing they act on. Composed with the rest of
   * the facts (`shell/components/sidebar/rowDescription.ts`) and only ever an
   * `https://github.com/` page (`shell/githubPage.ts`), which the tooltip page
   * checks again before it follows one. Absent on every fact that is not a
   * place.
   */
  readonly href?: string;
  /**
   * A few subdued words after the fact, on the same line: where a Workspace
   * is — `· SSH: host`, `· dev container: name` — beside its name in the
   * tooltip's heading, or what a worktree was cut from —
   * `(worktree of ~/src/widget)` — beside its path. Drawn as given.
   */
  readonly qualifier?: string;
  /**
   * The absolute path this fact's text names, when it names one: the box
   * draws a quiet copy button inline right after it that puts this on the
   * clipboard (`writeClipboard`). The text is `~`-abbreviated;
   * this is not.
   */
  readonly copy?: string;
  /** The same, for a path the `qualifier` names. */
  readonly qualifierCopy?: string;
  /**
   * Where in the `qualifier` that path is written — the words the copy button
   * for `qualifierCopy` follows, so it sits right after the path it copies
   * (`(worktree of ~/src/widget⧉)`) rather than after the closing bracket.
   * Absent, or not found in the qualifier: after the whole qualifier.
   */
  readonly qualifierCopyAfter?: string;
}

/**
 * How much of something is used, drawn as a labelled bar: a CLI's rate-limit
 * window, today the only one.
 *
 * The line carries the numbers and not the words, because the words depend on
 * when the tooltip is read: "resets in 2h 10m" and whether the reading is
 * already history (its reset has passed, and nothing newer came in) are worked
 * out by the tooltip page as it draws, from its own clock. Composed at the
 * row, they would be as old as the Sidebar's last render.
 */
export interface TooltipMeterLine {
  readonly kind: "meter";
  /** What is measured, in words: "5-hour", "7-day", "primary". */
  readonly label: string;
  /** 0–100; absent when the CLI did not say. */
  readonly usedPercent?: number;
  /** When the measure starts again from zero, epoch milliseconds; absent when not said. */
  readonly resetsAt?: number;
  /** The words under the bar in place of the reset: the API part's supplement. */
  readonly note?: string;
  /** Being read: the bar is empty and the value says so. */
  readonly loading?: true;
  /** An estimate: the fill is hatched and the value reads `~41%`. */
  readonly estimate?: true;
  /** What the bar shows, in words, for its title and aria label. */
  readonly explain?: string;
  /** A key is missing at this reference: the button after `note` registers it. */
  readonly register?: string;
  /** A key could not be read: the button after `note` reads it once more. */
  readonly readAgain?: true;
}
