/**
 * What a row's tooltip says, line by line.
 *
 * A line is a fact and the mark in front of it, the row's own: no label word
 * says what the fact is ("branch", "path"), for the reader knows the mark from
 * the row. The words are said where nothing is seen, in the row's accessible
 * name, which is made of the same list of facts
 * (`components/sidebar/rowDescription.ts`), so the two cannot disagree.
 */

import type { Status } from "../components/StatusMark";
import type { GlyphName } from "../components/sidebar/icons";

export type TooltipLine = TooltipFactLine | TooltipMeterLine;

export interface TooltipFactLine {
  /** Absent: a line is a fact unless it says it is something else. */
  readonly kind?: undefined;
  readonly icon?: GlyphName;
  /** The state the line says, drawn as the row draws it, in place of an icon. */
  readonly status?: Status;
  readonly text: string;
  /**
   * The name of the thing is `name`; anything that qualifies it is `muted`;
   * `note` is the stronger dim ink for a reason something is not happening;
   * `danger` is a failure.
   */
  readonly style?: "name" | "muted" | "note" | "danger";
  /**
   * The colour this line's icon takes where the fact is one to act on, or
   * plainly not. A state has its own (`status`).
   */
  readonly tone?: "waiting" | "unknown";
  /**
   * The page on GitHub this fact names: the repository, the Issue, the pull
   * request. The row's own marks carry no hover and the folder glyph is inert,
   * so the box is where they are followed.
   */
  readonly href?: string;
  /**
   * A few subdued words after the fact, on the same line: where a Workspace is
   * — `· SSH: host`, `· dev container: name` — beside its name, or what a
   * worktree was cut from beside its path.
   */
  readonly qualifier?: string;
  /**
   * The absolute path this fact's text names, when it names one, for the copy
   * button after it. The text is `~`-abbreviated; this is not.
   */
  readonly copy?: string;
  /** The same, for a path the `qualifier` names. */
  readonly qualifierCopy?: string;
  /**
   * How that path is written in the `qualifier`, for its button to follow it
   * rather than the closing bracket.
   */
  readonly qualifierCopyAfter?: string;
}

/**
 * How much of something is used, drawn as a labelled bar.
 *
 * The line carries the numbers and not the words, because the words depend on
 * when the tooltip is read: "resets in 2h 10m" and whether the reading is
 * already history are worked out by the tooltip page as it draws, from its own
 * clock. Composed at the row, they would be as old as the Sidebar's last
 * render.
 */
export interface TooltipMeterLine {
  readonly kind: "meter";
  readonly label: string;
  /** 0–100; absent when the CLI did not say. */
  readonly usedPercent?: number;
  /** Epoch milliseconds; absent when not said. */
  readonly resetsAt?: number;
  /** In place of the reset: the API part's supplement. */
  readonly note?: string;
  readonly loading?: true;
  /** Hatched, and the value reads `~41%`. */
  readonly estimate?: true;
  /** The bar in words, for its title and aria label. */
  readonly explain?: string;
  /** A key is missing at this reference: the button after `note` registers it. */
  readonly register?: string;
  /** A key could not be read: the button after `note` reads it once more. */
  readonly readAgain?: true;
}
