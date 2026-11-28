/**
 * The right area beside an Agent: its Workspace's terminal and its
 * Workspace's browser, as two tabs, ターミナル and ブラウザ, drawn right of
 * the Agent (`docs/terminal-mode.md`, `docs/browser.md`).
 *
 * What belongs to whom is the point of the design:
 *
 * - **The terminal is the Workspace's**: its one terminal, the `ws-` tmux
 *   session, the same page a Workspace's row shows full. Every Agent of the
 *   Workspace shows it beside it, so a shell the person started for one
 *   Agent is there when they look at the next.
 * - **The Editor is the Workspace's too** (`docs/editor.md`): a file an
 *   Agent opens is beside the Agent, in its エディタ tab.
 * - **The browser is the Workspace's too** (`main/browser/`): its tabs are
 *   main's, and the model keeps only what the layout is a function of.
 * - **The area is on screen only beside a full Agent.** Not with the
 *   workbench alone (it is the terminal), not in a split (its left half is
 *   the terminal already), not on the Orchestrator row (its right half is the
 *   orchestrator's conversation).
 * - **Shown or hidden is one switch**, like the Sidebar's, and hidden until
 *   the person shows it: the title bar's button and `Cmd+Q V` show and hide
 *   it, and it shows itself when something is put in it for the person — a
 *   file opened in the editor, an Agent asking the person in the browser.
 *   Its width is one number too. Its tab is per Workspace: `Cmd+Q Cmd+V` goes
 *   between them.
 *
 * Everything here is pure: what the model keeps, and the rectangles the
 * window lays it into.
 */

/**
 * The right area's share of the space it divides with its Agent — the width
 * beside a full Agent, the height under a split's — as far as the divider may
 * take it, and where it starts. One range for both, each kept apart.
 */
export const SIDE_MIN_SHARE = 0.15;
export const SIDE_MAX_SHARE = 0.85;
export const SIDE_DEFAULT_SHARE = 0.4;

/** The right area's tabs. */
export type SideTab = "terminal" | "browser" | "review" | "editor";

export const SIDE_TABS: readonly SideTab[] = [
  "terminal",
  "browser",
  "review",
  "editor",
];

export function isSideTab(value: unknown): value is SideTab {
  return SIDE_TABS.includes(value as SideTab);
}

export function clampSideShare(share: number): number {
  if (!Number.isFinite(share)) return SIDE_DEFAULT_SHARE;
  return Math.min(SIDE_MAX_SHARE, Math.max(SIDE_MIN_SHARE, share));
}

export function isSideShare(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= SIDE_MIN_SHARE &&
    value <= SIDE_MAX_SHARE
  );
}

//#region rectangles

export interface SideRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SidePlacement {
  /**
   * What the Agent draws into: the area less the terminal and the seam — the
   * whole selection's pane right of it, or the split's right half above it.
   */
  readonly content: SideRect;
  /** The right area itself. */
  readonly terminal: SideRect;
  /** The strip between them, `gap` across — what the divider is drawn in. */
  readonly seam: SideRect;
}

/**
 * Where the content and the terminal go inside `area`, the terminal taking
 * `share` of the width on the right. Whole pixels, tiling `area` exactly.
 */
export function placeSide(
  area: SideRect,
  share: number,
  gap: number,
): SidePlacement {
  const available = Math.max(0, area.width - gap);
  const terminalWidth = Math.max(
    0,
    Math.round(available * clampSideShare(share)),
  );
  const contentWidth = Math.max(0, area.width - gap - terminalWidth);
  return {
    content: { ...area, width: contentWidth },
    seam: {
      ...area,
      x: area.x + contentWidth,
      width: Math.min(gap, area.width),
    },
    terminal: {
      ...area,
      x: area.x + contentWidth + gap,
      width: Math.max(0, area.width - contentWidth - gap),
    },
  };
}

/**
 * The same, stacked: the terminal taking `share` of `area`'s height at the
 * bottom, under the content. What a split's right half — its Agent — is
 * divided into. Whole pixels, tiling `area` exactly.
 */
export function placeSideBelow(
  area: SideRect,
  share: number,
  gap: number,
): SidePlacement {
  const available = Math.max(0, area.height - gap);
  const terminalHeight = Math.max(
    0,
    Math.round(available * clampSideShare(share)),
  );
  const contentHeight = Math.max(0, area.height - gap - terminalHeight);
  return {
    content: { ...area, height: contentHeight },
    seam: {
      ...area,
      y: area.y + contentHeight,
      height: Math.min(gap, area.height),
    },
    terminal: {
      ...area,
      y: area.y + contentHeight + gap,
      height: Math.max(0, area.height - contentHeight - gap),
    },
  };
}

//#endregion
