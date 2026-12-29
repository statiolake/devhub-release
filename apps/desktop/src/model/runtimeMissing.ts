/**
 * What is said of a command DevHub looked for and did not find: a runtime's or an
 * Agent profile's, the same wherever it is said.
 */

import { othersWords } from "./cutText.js";
import type { MissingProgram } from "./configuredProgram.js";
import { programOf } from "./agentProfile.js";
import { machinePrefix, machineWhere } from "./machineName.js";
import { programMissing, searchedDirectories } from "./missingProgram.js";
import type { Reason } from "./refusal.js";
import { SETTINGS_SECTION_NAMES } from "./settingsSections.js";

/** An Agent profile whose command is not on this machine, in Settings' list of the profiles. */
export const PROFILE_COMMAND_MISSING = "コマンドが見つからない";

/** How the CLI of an Agent is installed, by the program of its kind, for those npm has. */
const AGENT_CLI_INSTALLS: ReadonlyMap<string, string> = new Map([
  [programOf("claude"), "npm install -g @anthropic-ai/claude-code"],
  [programOf("codex"), "npm install -g @openai/codex"],
  [programOf("opencode"), "npm install -g opencode-ai"],
]);

/** What the person can do about a profile's command that is not there. */
export function agentCliRemedy(command: string): Reason {
  const install = AGENT_CLI_INSTALLS.get(command);
  return {
    message: `Install it${install === undefined ? "" : ` (${install})`}, or correct the profile's command in the settings (Agents)`,
    shown: `${install === undefined ? "" : `「${install}」で`}インストールするか、設定の「${SETTINGS_SECTION_NAMES.Agents}」でコマンドを直して`,
  };
}

/** Why a profile cannot be chosen where an Agent is started, in a row of it. */
export function agentCliMissing(command: string): string {
  return `${command} が見つかりません。${agentCliRemedy(command).shown}ください。`;
}

/**
 * What a missing runtime is always said as, wherever it is said.
 *
 * Every caller — the Settings window's Runtimes section, the terminal failure
 * surface, the agent failure surface — draws this exact sentence, so a person
 * who reads one and then another is not left wondering whether they are two
 * different problems.
 */
export function runtimeUnavailable(resolved: MissingProgram): Reason & {
  /**
   * The places searched, for a surface that folds them under the sentence
   * (a row of the Settings window). `message` names them, so they are in
   * what 「詳細をコピー」 gives; `shown` does not: they are a whole PATH.
   */
  readonly searched?: readonly string[];
} {
  const machine = resolved.machine ?? {};
  const on = machinePrefix(machine);
  const { configured, lookup } = resolved;
  const message = programMissing(resolved, machineWhere(machine));
  if (lookup.kind === "explicit") {
    const { path } = lookup;
    return {
      message,
      shown: `${on}${path === configured ? path : `${configured}（${path}）`} が見つかりません。`,
    };
  }
  if (lookup.directories.length === 0) {
    return {
      message,
      shown: `${on}PATH に ${configured} が見つかりません（PATH が空です）。`,
    };
  }
  const { shown, more } = searchedDirectories(lookup.directories);
  return {
    message,
    shown: `${on}PATH に ${configured} が見つかりません。`,
    searched: [...shown, ...(more > 0 ? [othersWords(more, "か所")] : [])],
  };
}

/**
 * The same, for a sentence that is Japanese to both its readers (`reasonIn`):
 * whoever asked is told the places searched too, in that language.
 */
export function runtimeUnavailableInJapanese(resolved: MissingProgram): Reason {
  const { shown, searched } = runtimeUnavailable(resolved);
  return {
    message:
      searched === undefined
        ? shown
        : `${shown}探した場所: ${searched.join("、")}。`,
    shown,
  };
}

/**
 * The same failure, with the reason the PATH was short when there is one.
 *
 * A lookup searches the environment DevHub ended up with, and that environment
 * is the user's login one *unless the import failed* — a shell profile slower
 * than the timeout leaves DevHub running on the four directories launchd hands
 * a Finder launch. The lookup then fails for a reason that has nothing to do
 * with the tool being missing, and saying only "could not find 'claude' on
 * PATH" sends the person looking for a tool that is installed.
 *
 * So the two are said together. `loginFailure` is required rather than optional
 * because a caller that has the fact and forgets to pass it produces exactly
 * the message this exists to prevent; passing `undefined` is a caller saying
 * the import is not why, which is a claim worth making on purpose.
 */
export function executableMissing(
  resolved: MissingProgram,
  loginFailure: Reason | undefined,
): Reason {
  const lookup = runtimeUnavailable(resolved);
  // The import is this Mac's: a search on another machine ran under that
  // machine's own login environment, which this failure says nothing about.
  return loginFailure === undefined || resolved.machine !== undefined
    ? lookup
    : {
        message: `${lookup.message} ${loginFailure.message}`,
        shown: `${lookup.shown}${loginFailure.shown}`,
      };
}
