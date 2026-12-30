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
 * What DevHub itself starts a session for, where no leader is there to choose
 * (`docs/orchestrator.md`, "Purposes: `[orchestrator.purposes]`"), each mapped
 * to its own profiles, so a cheap profile answers DevHub's quick questions
 * while the person tunes one use without moving the others.
 */
export const PURPOSES = ["quick_text", "screener", "gate_checker"] as const;
export type Purpose = (typeof PURPOSES)[number];

/** The profile it is on now. */
export interface PurposeProfile {
  readonly purpose: Purpose;
  readonly profile: string;
}

/** Its key is only for settings.toml and the log. */
export const PURPOSE_NAMES: Readonly<Record<Purpose, string>> = {
  quick_text: "短い問い",
  screener: "スクリーナー",
  gate_checker: "ゲートの確認役",
};

export function purposeRow(purpose: Purpose): string {
  return `${PURPOSE_NAMES[purpose]}のプロファイル`;
}

/** Where its setting is in the settings window. */
export function purposePlace(...purposes: readonly Purpose[]): string {
  const rows = purposes.map((one) => `「${purposeRow(one)}」`);
  return `${settingsPath("General", ORCHESTRATOR_NAME)} の${rows.join("と")}`;
}

/** `otherwise`: the purposes asked after it, in turn. */
export function noPurposeProfile(
  purpose: Purpose,
  ...otherwise: readonly Purpose[]
): string {
  return `${PURPOSE_NAMES[purpose]}に使えるプロファイルがありません（${purposePlace(purpose, ...otherwise)}）`;
}

/** Each purpose's profiles, by priority. */
export type OrchestratorPurposes = OrchestratorConfig["purposes"];

export const profilesFor = (
  purposes: OrchestratorPurposes,
  purpose: Purpose,
): readonly string[] => purposes[purpose] ?? [];

/**
 * The purposes whose lists a new session picks from, the purpose itself first.
 * When no purpose in the chain names a profile, the quick steps are skipped and
 * the gate checker runs on the orchestrator's own launch.
 */
export const PURPOSE_FALLBACK: Readonly<Record<Purpose, readonly Purpose[]>> = {
  quick_text: ["quick_text"],
  screener: ["screener", "quick_text"],
  gate_checker: ["gate_checker"],
};

/**
 * One text answer, no CLI (`main/orchestrator/oneShot.ts` on a bare profile,
 * `quickAsk.ts` on any other).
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

export interface SkippedProfile {
  readonly profile: string;
  readonly unusable: Unusable;
}

/** On one line, to `reader`. */
export function skippedWords(
  skipped: readonly SkippedProfile[],
  reader: ReasonReader = "message",
): string {
  return skipped
    .map((one) => `${one.profile}: ${one.unusable.reason[reader]}`)
    .join(reader === "message" ? "; " : "、");
}

/** A list the person reads. */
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
  /** `purpose`: the asked one or a fallback. */
  | (PurposeProfile & {
      readonly kind: "profile";
      /** Picked in the paid pass: the paid route it runs on. */
      readonly route?: PaidRoute;
    })
  /** No purpose in the chain names a profile: the orchestrator's own launch. */
  | { readonly kind: "unset" }
  | {
      readonly kind: "exhausted";
      readonly skipped: readonly SkippedProfile[];
      /** The earliest known `until`. */
      readonly until?: number;
    };

/**
 * The profile a new session of `purpose` starts on: every fallback purpose's
 * plans are tried before any paid route (`docs/claude-billing.md`). Evaluated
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
        if (why.kind === "paid")
          return { kind: "profile", profile, purpose: one, route: why.route };
        skipped.push({ profile, unusable: why.unusable });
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
 * (no tools) has none of.
 */
const USES_CLI: ReadonlySet<Purpose> = new Set<Purpose>(["gate_checker"]);

/**
 * No bare profile where the session uses the `devhub` CLI, so that a gate
 * checker's list whose profiles are all bare is as unset.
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

/** A fallback's and a paid route said. */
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
 * Undefined: the router's own model, as a fork of its session (the screening of
 * a member's escalation included). A gate check acts for nobody.
 */
export function deliveryPurpose(
  kinds: readonly string[],
): "gate_checker" | undefined {
  if (kinds.length > 0 && kinds.every((kind) => kind === "gate.check"))
    return "gate_checker";
  return undefined;
}
