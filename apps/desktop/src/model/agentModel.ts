/**
 * The model an Agent runs on, chosen per Agent: `--model` on `agent new`,
 * `issue assign` and `agent resume` (`devhub --tell`).
 *
 * Only a Claude profile takes one. The choice goes into the Agent's profile
 * snapshot as Claude's own `--model <name>`, in place of any `--model` the
 * profile's arguments carry (`withModel`) — never beside it — so the
 * snapshot says the one model the Agent was started on, and a restart, a
 * DevHub restart and Restart Session, which start the snapshot again, keep
 * it. A resume or a Reopen Closed starts a new snapshot from the configured
 * profile, so the choice is also written down with the session
 * (`session-meta.json`, `recently_closed`) and given to it again.
 *
 * The names are Claude's: its aliases (`MODEL_ALIASES`), or a full model id,
 * passed through as they are. DevHub keeps no list of model ids — the CLI is
 * the one that knows them — so a name is only checked to be one word that
 * cannot be read as another flag.
 */

import type { AgentProfileId } from "./ids.js";
import type { AgentProfile, AgentProfileKind } from "./agentProfile.js";
import {
  argumentValue,
  namedOnCommandLine,
  withoutFlag,
  CLAUDE_FLAGS,
} from "./cliDefaults.js";

/**
 * The model a start runs on over its profile's own, and whether the start
 * chose it (`--model`) or carries one on: a resumed session's, the task's,
 * the orchestrator's setting for its forks. Only a choice is the Agent's
 * `AgentProfile.chosenModel`.
 */
export interface StartModel {
  readonly name: string;
  readonly chosen: boolean;
}

/** Claude's aliases for its current models, cheapest first. */
export const MODEL_ALIASES = ["haiku", "sonnet", "opus", "fable"] as const;

/** The longest model name, in characters. */
const MODEL_NAME_LIMIT = 128;
/** One word: a letter or digit first, then what model ids are made of. */
const MODEL_NAME = new RegExp(
  `^[A-Za-z0-9][A-Za-z0-9._:@/[\\]-]{0,${String(MODEL_NAME_LIMIT - 1)}}$`,
  "u",
);

/** Whether `name` can be a model name, of any CLI's: nothing that reads as a flag. */
export function isModelName(name: string): boolean {
  return MODEL_NAME.test(name);
}

/** Why `name` cannot be a model name, in a sentence; undefined when it can. */
export function modelProblem(name: string): string | undefined {
  return isModelName(name)
    ? undefined
    : `--model にはモデル名を渡してください: ${MODEL_ALIASES.join("、")}、または claude-opus-5-6 のような完全なモデル id (1 語、${String(MODEL_NAME_LIMIT)} 文字まで)。${JSON.stringify(name)} は使えません`;
}

/**
 * Why an Agent of `kind` cannot be given a model, in a sentence; undefined
 * for Claude. Codex has a `--model` of its own, but not these names, and a
 * GUI Codex Agent's model is chosen over its app-server, not its arguments:
 * no mapping is safe, so it is refused rather than guessed at.
 */
export function modelKindProblem(
  kind: AgentProfileKind,
  profile: AgentProfileId,
): string | undefined {
  if (kind === "claude") return undefined;
  return `--model は Claude のプロファイル用です。'${profile}' は ${kind} を動かし、そのモデルは DevHub が選びません (プロファイル自身の引数で設定するか、--model を外してください)`;
}

/** The model `args` start Claude on (the last `--model`), if they name one. */
export function modelOf(args: readonly string[]): string | undefined {
  const value = argumentValue(args, CLAUDE_FLAGS.model)?.trim();
  return value === undefined || value === "" ? undefined : value;
}

/** The `--model` a Claude profile's arguments name (an Agent's, or one of the settings'); another CLI's name none DevHub reads. */
export function claudeModel(
  profile: Pick<AgentProfile, "kind" | "args">,
): string | undefined {
  return profile.kind === "claude" ? modelOf(profile.args) : undefined;
}

/**
 * `args` with `model` as their one `--model`: every `--model <x>` and
 * `--model=<x>` taken out, and `--model <model>` put where the last stood (`withArgument`).
 */
export function withModel(
  args: readonly string[],
  model: string,
): readonly string[] {
  return withArgument(args, CLAUDE_FLAGS.model, model);
}

/**
 * `args` with `value` as the one `flag` in them, where the last of it stood
 * (after a `--` it would be no flag); at the end when there was none.
 */
export function withArgument(
  args: readonly string[],
  flag: string,
  value: string,
): readonly string[] {
  const { args: rest, at } = withoutFlag(args, flag);
  return [...rest.slice(0, at), flag, value, ...rest.slice(at)];
}

/**
 * The model an Agent started on `agentArgs` was given over its profile's
 * own (`profileArgs`): its `--model` when the two differ, else undefined.
 * What the row's badge shows and what a resume is given again.
 */
export function modelOverride(
  agentArgs: readonly string[],
  profileArgs: readonly string[] | undefined,
): string | undefined {
  const model = modelOf(agentArgs);
  if (model === undefined) return undefined;
  return profileArgs !== undefined && modelOf(profileArgs) === model
    ? undefined
    : model;
}

/**
 * The model a session goes on on once its Agent is switched to a `kind`
 * profile with `args` (`agent restart --profile`, a resume under another
 * profile): the profile's own `--model`, else `defaultModel`
 * (`[agents.claude]`'s). Named on the command line because a resumed
 * Claude session keeps its transcript's model unless `--model` names one;
 * never the model the session ran on, which session-meta keeps (DevHub's
 * default included, as an override of a profile that names none) and
 * which would otherwise replace the new profile's own. Undefined for
 * another CLI: DevHub names no model over its profile's.
 */
export function switchedModel(
  kind: AgentProfileKind,
  args: readonly string[],
  defaultModel: string,
): string | undefined {
  if (kind !== "claude") return undefined;
  return namedOnCommandLine("claude", args, "model") ?? defaultModel;
}
