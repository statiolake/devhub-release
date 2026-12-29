/**
 * What a terminal's grants (`TERMINAL_GRANTS`, `model/grants.ts`)
 * let anyone but the person do with it (`docs/terminal-permission.md`):
 * the one rule the pane gate reads (`PaneRights`), and the words `pane
 * list`, `pane access` and the refusals say it in.
 *
 * It is about anyone but the person (an Agent, a `devhub` run outside
 * DevHub): the person types and runs anything whatever a terminal holds.
 */

import type { PageId } from "./pageId.js";
import { SETTINGS_HEADINGS } from "./settingsSections.js";
import {
  ALL_TYPING,
  OWN_SCREENS_READ,
  grantLabel,
  grantReach,
  grantRefusal,
  grantsLine,
  type TerminalGrant,
  goesOn,
  TERMINAL_GRANTS_ITEM,
} from "./grants.js";
import { settingsPath } from "./menuPath.js";

/**
 * What is done to a terminal: `"read"` looks at what it shows (`term
 * capture`, `term wait`); `"text"` writes what only edits or moves (text, a
 * key that runs nothing); `"run"` writes what runs something (Return, a
 * control key, a command).
 */
export type TerminalAct = "read" | "text" | "run";

/** What the caller holds in the pane, beside the terminal's grants. */
export interface TerminalHold {
  /** The pane is the caller's own, or the person let it have it. */
  readonly reach: boolean;
  /** The person let the caller have it (`pane share`, `ALLOW_IN_PANE`). */
  readonly let: boolean;
}

/** The gate's answer: go on, ask the person first, or refuse for want of a grant. */
export type TerminalVerdict =
  | { readonly kind: "go" }
  | { readonly kind: "ask" }
  | { readonly kind: "refuse"; readonly needs: TerminalGrant };

const GO: TerminalVerdict = { kind: "go" };

/**
 * Whether `act` goes in a terminal holding `grants`, for a caller that
 * holds `hold` in its pane.
 *
 * - Reading goes with `read`, and without it in a pane within the caller's
 *   reach (its own, or let to it): what shows there is what it ran or was
 *   handed.
 * - Writing anything needs `type`: without it nothing is written, and
 *   nobody is asked, the caller's own pane and one let to it included.
 * - What runs something goes with `run`, or in a pane the person let the
 *   caller have; else the person is asked, the caller's own pane
 *   included. `run` without `type` lets nothing through.
 */
export function terminalVerdict(
  grants: readonly TerminalGrant[],
  act: TerminalAct,
  hold: TerminalHold,
): TerminalVerdict {
  if (act === "read")
    return grants.includes("read") || hold.reach
      ? GO
      : { kind: "refuse", needs: "read" };
  if (!grants.includes("type")) return { kind: "refuse", needs: "type" };
  if (act === "text" || grants.includes("run") || hold.let) return GO;
  return { kind: "ask" };
}

/**
 * The same for a terminal that is not made yet (`term run`, `pane split|tab
 * new -- CMD`): it would start with `defaults`, and nobody holds anything
 * in it.
 */
export function newTerminalVerdict(
  defaults: readonly TerminalGrant[],
): TerminalVerdict {
  return terminalVerdict(defaults, "run", { reach: false, let: false });
}

/** What a terminal's grants let Agents do, as an Agent reads it (`pane list`, `pane access`). */
export function terminalReach(grants: readonly TerminalGrant[]): string {
  const said = grants.filter(
    (grant) => grant !== "run" || grants.includes("type"),
  );
  const reach = said.map(grantReach);
  if (!grants.includes("type")) reach.push(`何も書き込めない（${ALL_TYPING}）`);
  if (!grants.includes("read"))
    reach.push(`画面は読めない（${OWN_SCREENS_READ}）`);
  return reach.join("。");
}

/** A terminal's grants in one line, for the person and for an Agent. */
export function terminalAccessLine(grants: readonly TerminalGrant[]): string {
  return `${grantsLine(grants)}（${terminalReach(grants)}）`;
}

/** How the person checks `grants` of terminal `pane` from DevHub's command line. */
export function terminalGrantLine(
  pane: PageId,
  grants: readonly TerminalGrant[],
): string {
  return `pane access ${pane} ${grants.map((grant) => `--${grant} on`).join(" ")}`;
}

/**
 * The words that ask the person to check `grants` for terminal `pane`
 * (`name`, what its tab calls it).
 */
export function terminalGrantWords(
  pane: PageId,
  name: string,
  grants: readonly TerminalGrant[],
): string {
  const labels = grants.map((grant) => `「${grantLabel(grant)}」`).join("と");
  return `ターミナル「${name}」でエージェントに${labels}を許可してください: そのターミナルを選び、ステータスバー右の${TERMINAL_GRANTS_ITEM}で${labels}にチェックを付けます (選ばずに、コマンドラインの「${terminalGrantLine(pane, grants)}」でも)。`;
}

/** What a terminal's grants are set for. */
export const PER_TERMINAL = "許可はターミナルごとで、";

/**
 * The refusal anyone but the person gets for want of `needed` in terminal
 * `pane` (its id; `name`, what its tab calls it, which is how the person
 * knows it).
 */
export function terminalGrantRefusal(
  pane: PageId,
  name: string,
  needed: TerminalGrant,
): string {
  const label = grantLabel(needed);
  const undone =
    needed === "read"
      ? "画面を読んでいません"
      : `何も書き込んでいません (${ALL_TYPING})`;
  return grantRefusal({
    lacking: `ターミナル ${pane} (${name}) は、エージェントに「${label}」を許可されていません (${undone})`,
    scope: PER_TERMINAL,
    noOther:
      "別の方法 (スクリプトやほかのプログラム) でこのターミナルに届こうとせず、",
    words: terminalGrantWords(pane, name, [needed]),
    without: goesOn("このターミナルを使わずに"),
    besides: "いまの許可は pane list で見えます。",
  });
}

/**
 * The refusal of a new terminal given a command (`term run`, `pane split|tab
 * new -- CMD`) while new terminals start without 「文字を打つ」: the default
 * is the person's setting.
 */
export function newTerminalRefusal(): string {
  const label = grantLabel("type");
  return grantRefusal({
    lacking: `新しいターミナルは、エージェントに「${label}」を許可されずに始まります ([terminal] agent_access)。コマンドを付けたターミナルは作らず、何も実行していません`,
    scope: "",
    noOther: "",
    words: `エージェントが新しいターミナルでコマンドを実行できるよう、${settingsPath("General", SETTINGS_HEADINGS.grants)} で「${label}（ターミナル）」を入れてください。`,
    without: goesOn("ターミナルを使わずに"),
    besides:
      "コマンドを付けないターミナル (pane tab new、pane split) は作れます。",
  });
}
