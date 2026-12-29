/**
 * What DevHub starts sessions for by itself (`[orchestrator.purposes]`), and
 * the profile each picks.
 */

import { ORCHESTRATOR_NAME } from "./windowTitles.js";
import { settingsPath } from "./menuPath.js";
import type { AgentProfileKind } from "./agentProfile.js";
import {
  type PaidRoute,
  type PassUsability,
  type PurposePass,
  PURPOSE_PASSES,
} from "./purposeUsability.js";
import type { OrchestratorConfig } from "./configTables/orchestrator.js";
import type { Reason, ReasonReader } from "./refusal.js";
import { clockTime } from "./clockTime.js";

/**
 * What DevHub itself starts a session for, where no leader is there to
 * choose: each is mapped to its own profiles, so a cheap profile answers
 * DevHub's quick questions while the person tunes one use without moving
 * the others:
 *
 * - `quick_text`: DevHub's short natural-language steps, each a one-shot
 *   CLI run on a bare profile (`oneShot.ts`; a fresh GUI session on one
 *   that is not, `quickAsk.ts`): the open
 *   escalations a worded answer touches, the wait audit's judgment, the
 *   reading of a report DevHub raised by itself;
 * - `screener`: the screener (`model/screener.ts`), a `quick_text`-like step
 *   that reads a member's escalation before the leader; unset, it runs on
 *   `quick_text`'s profiles;
 * - `gate_checker`: a delivery of `gate.check` events alone — a short fresh
 *   session (not a fork) on a lightweight model, any kind, that only says
 *   whether each gate's condition is met (`orchestratorCharter.ts`, `gate`);
 *   whether a gate is still right is the plan review's.
 *
 * A member's profile is no purpose's: the leader chooses it at each start,
 * from each profile's `description` (what it is good and bad at) and what
 * its plan has left (`profile list`), and names it (`--profile`); DevHub
 * checks it can run a member now (`memberProfileProblem`) and refuses it
 * otherwise. There is no `handler` either: every other delivery — the
 * leader's screening of a member's escalation included — is a fork of the
 * router on `[orchestrator] model` / `effort`.
 *
 * A purpose only chooses the profile; what the profile is (its model, tools,
 * `bare`) is its own, and no purpose changes it.
 */
export const PURPOSES = ["quick_text", "screener", "gate_checker"] as const;
export type Purpose = (typeof PURPOSES)[number];

/** A purpose, and the profile it is on now, as a person reads it. */
export interface PurposeProfile {
  readonly purpose: Purpose;
  readonly profile: string;
}

/** Each purpose as a person reads it; its key is only for settings.toml and the log. */
export const PURPOSE_NAMES: Readonly<Record<Purpose, string>> = {
  quick_text: "短い問い",
  screener: "スクリーナー",
  gate_checker: "ゲートの確認役",
};

/** The row of the Orchestrator's settings that chooses `purpose`'s profiles. */
export function purposeRow(purpose: Purpose): string {
  return `${PURPOSE_NAMES[purpose]}のプロファイル`;
}

/** Where the settings window has the rows of `purposes`. */
export function purposePlace(...purposes: readonly Purpose[]): string {
  const rows = purposes.map((one) => `「${purposeRow(one)}」`);
  return `${settingsPath("General", ORCHESTRATOR_NAME)} の${rows.join("と")}`;
}

/** Said where a step was asked of `purposes`, each taken in turn, and none has a profile to answer with. */
export function noPurposeProfile(
  purpose: Purpose,
  ...otherwise: readonly Purpose[]
): string {
  return `${PURPOSE_NAMES[purpose]}に使えるプロファイルがありません（${purposePlace(purpose, ...otherwise)}）`;
}

/**
 * Each purpose's profiles, by priority: the first usable now is the one a new
 * session starts on (`pickPurposeProfile`). The file takes one id or a list.
 */
export type OrchestratorPurposes = OrchestratorConfig["purposes"];

/** The profiles set for `purpose`, first wanted first; one not set has none. */
export const profilesFor = (
  purposes: OrchestratorPurposes,
  purpose: Purpose,
): readonly string[] => purposes[purpose] ?? [];

/**
 * Each purpose's chain, the purpose itself first: the purposes whose lists
 * a new session of it picks from. The screener falls to `quick_text`'s
 * profiles; nothing else falls anywhere. When no purpose in the chain
 * names a profile: the quick steps are skipped (`relatedEscalations`, the
 * wait audit; the screener `failed`), and the gate
 * checker runs on the orchestrator's own launch (`[orchestrator] model`).
 */
export const PURPOSE_FALLBACK: Readonly<Record<Purpose, readonly Purpose[]>> = {
  quick_text: ["quick_text"],
  screener: ["screener", "quick_text"],
  gate_checker: ["gate_checker"],
};

/**
 * DevHub's one-shot text steps (`main/orchestrator/oneShot.ts` on a bare
 * profile, `quickAsk.ts` on any other): one text answer, no CLI, so a bare
 * profile is fine for each (`workingPurposes`).
 */
export type QuickStep = "quick_text" | "screener";

/** Why a profile cannot start a session now. */
export interface Unusable {
  /** The profile's CLI: what is exhausted. Undefined: there is no such profile. */
  readonly provider: AgentProfileKind | undefined;
  /** `5-hour 93%` to an Agent, 「5 時間枠 93%」 to the person. */
  readonly reason: Reason;
  /** When it is expected back (epoch ms), when known. */
  readonly until?: number;
}

/** A profile a purpose's pick passed over, and why. */
export interface SkippedProfile {
  readonly profile: string;
  readonly unusable: Unusable;
}

/** The profiles passed over, each with why: on one line, to `reader`. */
export function skippedWords(
  skipped: readonly SkippedProfile[],
  reader: ReasonReader = "message",
): string {
  return skipped
    .map((one) => `${one.profile}: ${one.unusable.reason[reader]}`)
    .join(reader === "message" ? "; " : "、");
}

/** The same as a list the person reads: whose limit each is at, and until when. */
export function skippedList(
  skipped: readonly SkippedProfile[],
  now: number,
): readonly string[] {
  return skipped.map(
    ({ profile, unusable: { provider, reason, until } }) =>
      `- ${profile}${provider === undefined ? "" : `（${provider}）`}: ${reason.shown}、${until === undefined ? "復帰時刻不明" : `${clockTime(until, now)} まで`}`,
  );
}

export type PurposePick =
  /** The first usable profile, of `purpose` (the asked one or a fallback). */
  | (PurposeProfile & {
      readonly kind: "profile";
      /** Picked in the paid pass: the paid route it runs on. */
      readonly route?: PaidRoute;
    })
  /** No purpose in the chain names a profile: the orchestrator's own launch. */
  | { readonly kind: "unset" }
  /** Every profile named is unusable now, each with why. */
  | {
      readonly kind: "exhausted";
      readonly skipped: readonly SkippedProfile[];
      /** The earliest known `until`. */
      readonly until?: number;
    };

/**
 * The profile a new session of `purpose` starts on, subscriptions before
 * pay-per-use, in two passes over the whole chain (the purpose's list, then
 * each fallback's, `PURPOSE_FALLBACK`):
 *
 * 1. `subscription`: the first profile usable on its own plan;
 * 2. `paid`: else the first usable through a paid route (Claude's API key
 *    or extra usage, `purposeUsability`), with the route.
 *
 * So every fallback purpose's plans are tried before any paid route. Evaluated
 * at each start; a running session is never moved.
 */
export function pickPurposeProfile(
  purposes: OrchestratorPurposes,
  purpose: Purpose,
  unusable: (
    profile: string,
    pass: PurposePass,
  ) => PassUsability | undefined = () => undefined,
): PurposePick {
  let skipped: SkippedProfile[] = [];
  for (const pass of PURPOSE_PASSES) {
    skipped = [];
    for (const one of PURPOSE_FALLBACK[purpose])
      for (const profile of profilesFor(purposes, one)) {
        const why = unusable(profile, pass);
        if (why === undefined)
          return { kind: "profile", profile, purpose: one };
        if ("route" in why)
          return { kind: "profile", profile, purpose: one, route: why.route };
        skipped.push({ profile, unusable: why });
      }
  }
  if (skipped.length === 0) return { kind: "unset" };
  const untils = skipped.flatMap((one) =>
    one.unusable.until === undefined ? [] : [one.unusable.until],
  );
  return {
    kind: "exhausted",
    skipped,
    ...(untils.length === 0 ? {} : { until: Math.min(...untils) }),
  };
}

/**
 * The purposes whose session works with the `devhub` CLI, which a bare profile
 * (`[[agent_profiles]] bare = true`, no tools) has none of: the gate checker
 * answers with it (`task gate pass`). A quick step (`QuickStep`) is one answer
 * in text.
 */
const USES_CLI: ReadonlySet<Purpose> = new Set<Purpose>(["gate_checker"]);

/**
 * `purposes` as each is picked from: no bare profile where the session uses
 * the `devhub` CLI, so that a gate checker's list whose profiles are all bare
 * is as unset; every other list as it is configured (`docs/agent-gui.md`,
 * "Bare profiles").
 */
export function workingPurposes(
  purposes: OrchestratorPurposes,
  bare: (profile: string) => boolean,
): OrchestratorPurposes {
  return Object.fromEntries(
    PURPOSES.map((purpose) => [
      purpose,
      profilesFor(purposes, purpose).filter(
        (profile) => !USES_CLI.has(purpose) || !bare(profile),
      ),
    ]),
  );
}

/** The profile picked for `purpose`, as it is told: a fallback's and a paid route said. */
export function pickedWords(
  pick: Extract<PurposePick, { readonly kind: "profile" }>,
  purpose: Purpose,
): string {
  const of = pick.purpose === purpose ? "" : ` (${pick.purpose})`;
  const route =
    pick.route === undefined
      ? ""
      : pick.route === "api"
        ? " (API 経由)"
        : " (Extra usage)";
  return `${pick.profile}${of}${route}`;
}

/**
 * The purpose a delivery of these kinds is handled on, fixed by DevHub:
 * `gate_checker` when every one is a `gate.check` (reading whether a
 * condition is met, with the CLI, acts for nobody), a fresh session; else
 * none — the router's own model, `[orchestrator] model` / `effort`, as a
 * fork of the router's session (the screening of a member's escalation
 * included).
 */
export function deliveryPurpose(
  kinds: readonly string[],
): "gate_checker" | undefined {
  if (kinds.length > 0 && kinds.every((kind) => kind === "gate.check"))
    return "gate_checker";
  return undefined;
}
