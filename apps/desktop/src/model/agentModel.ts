/**
 * The model and the effort an Agent is started on over its profile's own, with
 * `--model` and `--effort` (`docs/orchestrator.md`, "Choosing the model and the
 * effort").
 *
 * DevHub keeps no list of model ids: the CLI is the one that knows them. A name
 * is refused only where it cannot be right: not one word, or known by its shape
 * to be another CLI's.
 */

import {
  type AgentProfile,
  type AgentProfileKind,
  cliNamed,
} from "./agentProfile.js";
import {
  CLAUDE_EFFORTS,
  CLI_NAMES,
  type CliName,
  type CliStart,
  cliDefaultsOf,
  isCliName,
  namedOnCommandLine,
} from "./cliDefaults.js";
import { RUNS_ON } from "./conversation.js";
import { isOneOf } from "./oneOf.js";

type RunsOnName = (typeof RUNS_ON)[number];

/** Each by the name the CLI takes for it. */
export type RunsOn = Readonly<Partial<Record<RunsOnName, string>>>;

/**
 * One a start takes over its profile's own: chosen for it (`--model`,
 * `--effort`), or carried on from what it goes on with. Only a choice is the
 * Agent's `AgentProfile.chosen`.
 */
export interface StartChoice {
  readonly name: string;
  readonly chosen: boolean;
}

export type StartRunsOn = Readonly<Partial<Record<RunsOnName, StartChoice>>>;

const eachOf = <From, To>(
  from: Readonly<Partial<Record<RunsOnName, From | undefined>>>,
  to: (value: From, which: RunsOnName) => To | undefined,
): Readonly<Partial<Record<RunsOnName, To>>> => {
  const made: Partial<Record<RunsOnName, To>> = {};
  for (const which of RUNS_ON) {
    const value = from[which];
    const next = value === undefined ? undefined : to(value, which);
    if (next !== undefined) made[which] = next;
  }
  return made;
};

/** `from`'s model and effort alone, whatever else it has. */
export const runsOnOf = (
  from: Readonly<Partial<Record<RunsOnName, string | undefined>>>,
): RunsOn => eachOf(from, (name) => name);

export const chosenOver = (runsOn: RunsOn): StartRunsOn =>
  eachOf(runsOn, (name) => ({ name, chosen: true }));

/**
 * What was kept of a session or a parent (`SessionMetaKeeper.runsOver`), for
 * the start that goes on with it. Claude's model is kept of every session,
 * DevHub's default included, so it is not said to have been chosen; the rest
 * is kept only where it was.
 */
export const carriedOver = (
  kind: AgentProfileKind,
  kept: RunsOn,
): StartRunsOn =>
  eachOf(kept, (name, which) => ({
    name,
    chosen: !(kind === "claude" && which === "model"),
  }));

export const namesOf = (over: StartRunsOn): RunsOn =>
  eachOf(over, ({ name }) => name);

export const chosenOf = (over: StartRunsOn): RunsOn =>
  eachOf(over, ({ name, chosen }) => (chosen ? name : undefined));

/** What of `ran` is not what goes on (`on`). */
export const droppedOf = (ran: RunsOn, on: RunsOn): RunsOn =>
  eachOf(ran, (name, which) => (name === on[which] ? undefined : name));

/** Claude's aliases for its current models, cheapest first. */
export const MODEL_ALIASES = ["haiku", "sonnet", "opus", "fable"] as const;

const MODEL_NAME_LIMIT = 128;
/** One word: a letter or digit first, then what model ids are made of. */
const MODEL_NAME = new RegExp(
  `^[A-Za-z0-9][A-Za-z0-9._:@/[\\]-]{0,${String(MODEL_NAME_LIMIT - 1)}}$`,
  "u",
);

export function isModelName(name: string): boolean {
  return MODEL_NAME.test(name);
}

export function modelProblem(name: string): string | undefined {
  return isModelName(name)
    ? undefined
    : `--model にはモデル名を渡してください: Claude なら ${MODEL_ALIASES.join("、")} か claude-opus-5-6 のような完全なモデル id、Codex なら gpt-6.2-sol のような完全なモデル名 (1 語、${String(MODEL_NAME_LIMIT)} 文字まで)。${JSON.stringify(name)} は使えません`;
}

export function isEffortName(name: string): boolean {
  return /^[a-z]{1,32}$/u.test(name);
}

export function effortProblem(name: string): string | undefined {
  return isEffortName(name)
    ? undefined
    : `--effort には low、medium、high のような小文字の 1 語を渡してください。${JSON.stringify(name)} は使えません`;
}

/** The names that are one CLI's own whoever serves them. */
const OWN_MODELS: Readonly<Record<CliName, RegExp>> = {
  claude: new RegExp(`^(claude-|(${MODEL_ALIASES.join("|")})(\\[|$))`, "u"),
  codex: /^(gpt|codex)-/u,
};

/** A profile and what a session of it starts on, where it is a CLI's (`profileRunsOn`). */
export interface ProfileRunsOn
  extends Pick<AgentProfile, "id" | "kind">,
    RunsOn {}

const profileSaid = ({ id, model, effort }: ProfileRunsOn): string =>
  `${id} (${[model, effort].filter((one) => one !== undefined).join("、")})`;

/** The profiles to name instead, each with what it starts on. */
function profilesSaid(
  profiles: readonly ProfileRunsOn[],
  clis: readonly CliName[],
): string {
  const rows = profiles.filter(({ kind }) => isOneOf(clis, kind));
  return rows.length === 0
    ? "いまの設定にはありません"
    : rows.map(profileSaid).join("、");
}

/**
 * Why a start from `profile` cannot take `asked`, one line for each; none: it
 * can. `profiles`: those there are to name instead.
 */
export function runsOnProblems(
  profile: Pick<AgentProfile, "id" | "kind">,
  asked: RunsOn,
  profiles: readonly ProfileRunsOn[],
): readonly string[] {
  const { id, kind } = profile;
  const flags = RUNS_ON.filter((which) => asked[which] !== undefined).map(
    (which) => `--${which}`,
  );
  if (flags.length === 0) return [];
  if (!isCliName(kind)) {
    const given = flags.join(" と ");
    return [
      `プロファイル「${id}」(${kind}) では ${given} を指定できません。${given} を外せば、プロファイルの設定どおりに始まります。指定できるのは Claude Code と Codex のプロファイルです: ${profilesSaid(profiles, CLI_NAMES)}`,
    ];
  }
  const { model, effort } = asked;
  const other = CLI_NAMES.find(
    (cli) => cli !== kind && model !== undefined && OWN_MODELS[cli].test(model),
  );
  return [
    ...(other === undefined
      ? []
      : [
          `モデル ${model!} は ${cliNamed(other)} のものなので、${cliNamed(kind)} のプロファイル「${id}」では使えません。${cliNamed(kind)} のモデルを指定するか、--profile を ${cliNamed(other)} のものに変えてください: ${profilesSaid(profiles, [other])}`,
        ]),
    ...(kind === "claude" &&
    effort !== undefined &&
    !isOneOf(CLAUDE_EFFORTS, effort)
      ? [
          `effort ${effort} は ${cliNamed("claude")} にありません。--effort には ${CLAUDE_EFFORTS.join("、")} のどれかを指定してください`,
        ]
      : []),
  ];
}

/** What `profile`'s arguments start its CLI on (an Agent's, or one of the settings'); none for a kind that is no CLI of `CLI_NAMES`. */
export function startedOn({
  kind,
  args,
}: Pick<AgentProfile, "kind" | "args">): RunsOn {
  if (!isCliName(kind)) return {};
  const model = namedOnCommandLine(kind, args, "model");
  const effort = namedOnCommandLine(kind, args, "effort");
  return {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}

/** What a new session of `profile` starts on: its arguments', else `[agents.<cli>]`'s. */
export function profileRunsOn(
  { kind, args }: Pick<AgentProfile, "kind" | "args">,
  starts: Readonly<Record<CliName, CliStart>>,
): RunsOn {
  if (!isCliName(kind)) return {};
  const { model, effort } = cliDefaultsOf(kind, args, starts[kind]);
  return { model: model.value, effort: effort.value };
}

/**
 * What a session goes on on once its Agent is switched to a `profile`
 * (`agent restart --profile`, a resume under another profile). Named on the
 * command line because a resumed session keeps its own unless one is; never
 * what the session ran on, which session-meta keeps and which would otherwise
 * replace the new profile's own.
 */
export const switchedOver = (
  profile: Pick<AgentProfile, "kind" | "args">,
  starts: Readonly<Record<CliName, CliStart>>,
): StartRunsOn =>
  eachOf(profileRunsOn(profile, starts), (name) => ({ name, chosen: false }));
