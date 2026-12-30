/**
 * Every mark the Sidebar draws, on one grid, so that a column of them reads as
 * one:
 * - A 16-unit box, with the drawing inside the 12 units from 2 to 14: the same
 *   optical size whatever the silhouette, and a straight leading edge.
 * - Stroked, at one weight (`.sidebar-glyph` in `sidebarRow.css`).
 *   `.glyph-fill` is the exception: a dot, which as an outline at this size
 *   closes to a smudge, and the six Octicons below.
 * - In `currentcolor`: what a mark means by its colour is said by the element
 *   that holds it.
 *
 * The marks that say what *DevHub* is are drawn here and not taken from
 * codicons or Octicons: both families are drawn for a 16-pixel box with
 * interior detail sized for it, and the Sidebar draws a status at twelve, where
 * a stroked arc of theirs is a hairline crescent.
 */

import {
  CHECK_SIGN,
  CLOSE_SIGN,
  COPY_SIGN,
  ORCHESTRATOR_SIGN,
  PLUS_SIGN,
} from "../signs";
import type { ReactNode } from "react";

export type GlyphName =
  | "folder"
  | "loop"
  | "terminal"
  | "plus"
  | "close"
  | "repository"
  | "remote"
  | "issueOpen"
  | "issueClosed"
  | "issueNotPlanned"
  | "pullRequest"
  | "pullRequestDraft"
  | "pullRequestClosed"
  | "pullRequestMerged"
  | "conversation"
  | "checksPassing"
  | "checksFailing"
  | "checksPending"
  | "openIssue"
  | "warning"
  | "copied"
  | "branch"
  | "project"
  | "copy"
  | "orchestrator"
  | "orchestratorWaiting"
  | "orchestratorNeedsAction";

const GLYPHS: Record<GlyphName, ReactNode> = {
  /*
   * A box, seen as a solid: the one closed convex silhouette in the set. Not
   * an open book, the mark GitHub draws: at this size it is a rectangle with a
   * seam down it, and a folder is a rectangle. Not a commit graph, which is
   * mostly the same strokes as `pullRequest`.
   */
  repository: (
    <>
      <path d="M8 2.6 13.4 5.5v5L8 13.4 2.6 10.5v-5Z" />
      <path d="M8 13.4V8M8 8 2.6 5.5M8 8l5.4-2.5" />
    </>
  ),

  /*
   * An outline like the rest: a solid or tinted one would be the one block in a
   * column of lines.
   */
  folder: (
    <path d="M1.71 4a1.14 1.14 0 0 1 1.15-1.14h3.43l1.6 1.83h5.26a1.14 1.14 0 0 1 1.14 1.14v6.17a1.14 1.14 0 0 1-1.14 1.14H2.86a1.14 1.14 0 0 1-1.15-1.14z" />
  ),

  /*
   * A folder on another machine: two stacked slabs rather than a folder with a
   * badge, which at this size is a smudge.
   */
  remote: (
    <path d="M2.29 3.43h11.42v3.43H2.29zM2.29 9.14h11.42v3.43H2.29zM4.57 5.14h.01M4.57 10.86h.01" />
  ),

  /*
   * Scratch: a shell prompt, as wide as the shared live area: a narrower one
   * starts its row visibly further in than the rows under it.
   */
  terminal: <path d="M2.5 4.5 6.5 8l-4 3.5M8.75 11.5h4.75" />,

  plus: PLUS_SIGN,

  orchestrator: ORCHESTRATOR_SIGN,

  orchestratorWaiting: (
    <path d="M4.5 2.6h7M4.5 13.4h7M5.4 2.6c0 3.1 5.2 3.3 5.2 5.4s-5.2 2.3-5.2 5.4M10.6 2.6c0 3.1-5.2 3.3-5.2 5.4s5.2 2.3 5.2 5.4" />
  ),
  orchestratorNeedsAction: (
    <>
      <path d="M8 2.6 13.8 12.9H2.2Z" />
      <path d="M8 6.4v3.1" />
      <circle className="glyph-fill" cx="8" cy="11.2" r="0.75" />
    </>
  ),

  close: CLOSE_SIGN,

  /*
   * What GitHub says is in GitHub's own Octicons, at the 16-unit size they are
   * drawn for, path data verbatim from `@primer/octicons` v19 (MIT, GitHub
   * Inc.; `distribution/licenses/Octicons-MIT.txt`, the copy that ships inside
   * the bundle): somebody who reads GitHub all day knows these silhouettes, and
   * a redrawn approximation would have to be learned.
   *
   * The pull request's states are four drawings rather than two and a colour,
   * so that the colour can go at rest (`.row-link-button` in `sidebarRow.css`)
   * without losing the state.
   */

  issueOpen: (
    <g className="glyph-fill">
      <path d="M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z" />
      <path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z" />
    </g>
  ),

  issueClosed: (
    <g className="glyph-fill">
      <path d="M11.28 6.78a.75.75 0 0 0-1.06-1.06L7.25 8.69 5.78 7.22a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0l3.5-3.5Z" />
      <path d="M16 8A8 8 0 1 1 0 8a8 8 0 0 1 16 0Zm-1.5 0a6.5 6.5 0 1 0-13 0 6.5 6.5 0 0 0 13 0Z" />
    </g>
  ),

  /* Closed and not done (`closedUndone`): GitHub's skipped mark. */
  issueNotPlanned: (
    <g className="glyph-fill">
      <path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm9.78-2.22-5.5 5.5a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l5.5-5.5a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042Z" />
    </g>
  ),

  pullRequest: (
    <g className="glyph-fill">
      <path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" />
    </g>
  ),

  pullRequestDraft: (
    <g className="glyph-fill">
      <path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 14a2.25 2.25 0 1 1 0-4.5 2.25 2.25 0 0 1 0 4.5ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM14 7.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0-4.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z" />
    </g>
  ),

  pullRequestClosed: (
    <g className="glyph-fill">
      <path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z" />
    </g>
  ),

  pullRequestMerged: (
    <g className="glyph-fill">
      <path d="M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z" />
    </g>
  ),

  /*
   * A review conversation nobody has resolved. The pull request mark's badge
   * fills it (`.row-mark-badge` in `sidebarRow.css`): an outline at the badge's
   * size is a smudge.
   */
  conversation: (
    <path d="M4 3.5h8a1.75 1.75 0 0 1 1.75 1.75v3.5A1.75 1.75 0 0 1 12 10.5H7.2L4 13v-2.5A1.75 1.75 0 0 1 2.25 8.75v-3.5A1.75 1.75 0 0 1 4 3.5Z" />
  ),

  /*
   * A pull request's CI, in GitHub's own three marks. As the pull request
   * mark's badge they are drawn heavier (`.row-mark-badge` in
   * `sidebarRow.css`). The dot is filled: an outlined one is a ring.
   */
  checksPassing: CHECK_SIGN,
  checksFailing: <path d="M4.75 4.75l6.5 6.5M11.25 4.75l-6.5 6.5" />,
  checksPending: <circle className="glyph-fill" cx="8" cy="8" r="4" />,

  /*
   * Opening an Issue, an *act*: not the Octicon above, which reports what
   * GitHub says of something that exists.
   */
  openIssue: (
    <>
      <circle cx="8" cy="8" r="5.25" />
      <circle className="glyph-fill" cx="8" cy="8" r="1.55" />
    </>
  ),

  loop: (
    <path d="M3 7.5V7a2.5 2.5 0 0 1 2.5-2.5H13M10.75 2.25 13 4.5l-2.25 2.25M13 8.5V9a2.5 2.5 0 0 1-2.5 2.5H3M5.25 13.75 3 11.5l2.25-2.25" />
  ),

  /*
   * Something about a row that went wrong and is no Agent's or task's state
   * (`StatusMark` has those): its repository cannot be read, its close failed.
   * Not a cross, which beside a row's own would be another close button.
   */
  warning: (
    <>
      <path d="M8 2.9 14.1 13.1H1.9Z" />
      <path d="M8 6.6v2.7" />
      <circle className="glyph-fill" cx="8" cy="11.3" r="0.8" />
    </>
  ),

  copied: CHECK_SIGN,

  /*
   * For the tooltip: no row draws the branch. GitHub's own `git-branch`, on the
   * shared grid at the shared weight.
   */
  branch: (
    <>
      <path d="M4.5 3.5v9" />
      <circle cx="4.5" cy="2.6" r="1.35" />
      <circle cx="11.5" cy="2.6" r="1.35" />
      <circle cx="4.5" cy="13.4" r="1.35" />
      <path d="M11.5 3.95v1.3a2.5 2.5 0 0 1-2.5 2.5H7a2.5 2.5 0 0 0-2.5 2.5" />
    </>
  ),

  copy: COPY_SIGN,

  /* A GitHub Project: a board, three lanes of cards in a frame. */
  project: (
    <>
      <path d="M3.8 2.6h8.4c.66 0 1.2.54 1.2 1.2v8.4c0 .66-.54 1.2-1.2 1.2H3.8c-.66 0-1.2-.54-1.2-1.2V3.8c0-.66.54-1.2 1.2-1.2Z" />
      <path d="M5.4 5.2v5.6M8 5.2v3.2M10.6 5.2v4.4" />
    </>
  ),
};

export interface GlyphProps {
  readonly name: GlyphName;
  readonly className?: string;
}

/**
 * `data-glyph` names which mark it is, for anything reading the rendered row: a
 * glyph is `aria-hidden`, because what it says is said in the label of whatever
 * holds it.
 */
export function Glyph({ name, className }: GlyphProps) {
  return (
    <svg
      className={className ? `sidebar-glyph ${className}` : "sidebar-glyph"}
      data-glyph={name}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      {GLYPHS[name]}
    </svg>
  );
}
