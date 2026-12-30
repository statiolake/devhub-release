/**
 * What is said of a command DevHub looked for and did not find: a runtime's or
 * an Agent profile's, the same wherever it is said.
 */

import { othersWords } from "./cutText.js";
import type { MissingProgram } from "./configuredProgram.js";
import { programOf } from "./agentProfile.js";
import { machinePrefix, machineWhere } from "./machineName.js";
import { programMissing, searchedDirectories } from "./missingProgram.js";
import type { Reason } from "./refusal.js";
import { SETTINGS_SECTION_NAMES } from "./settingsSections.js";

/** In Settings' list of the profiles. */
export const PROFILE_COMMAND_MISSING = "コマンドが見つからない";

const AGENT_CLI_INSTALLS: ReadonlyMap<string, string> = new Map([
  [programOf("claude"), "npm install -g @anthropic-ai/claude-code"],
  [programOf("codex"), "npm install -g @openai/codex"],
  [programOf("opencode"), "npm install -g opencode-ai"],
]);

export function agentCliRemedy(command: string): Reason {
  const install = AGENT_CLI_INSTALLS.get(command);
  return {
    message: `Install it${install === undefined ? "" : ` (${install})`}, or correct the profile's command in the settings (Agents)`,
    shown: `${install === undefined ? "" : `「${install}」で`}インストールするか、設定の「${SETTINGS_SECTION_NAMES.Agents}」でコマンドを直して`,
  };
}

export function agentCliMissing(command: string): string {
  return `${command} が見つかりません。${agentCliRemedy(command).shown}ください。`;
}

export function runtimeUnavailable(resolved: MissingProgram): Reason & {
  /**
   * The places searched, for a surface that folds them under the sentence.
   * `message` names them, so they are in what 「詳細をコピー」 gives; `shown`
   * does not: they are a whole PATH.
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
  const notOnPath = `${on}PATH に ${configured} が見つかりません`;
  if (lookup.directories.length === 0) {
    return {
      message,
      shown: `${notOnPath}（PATH が空です）。`,
    };
  }
  const { shown, more } = searchedDirectories(lookup.directories);
  return {
    message,
    shown: `${notOnPath}。`,
    searched: [...shown, ...(more > 0 ? [othersWords(more, "か所")] : [])],
  };
}

/**
 * For a sentence that is Japanese to both its readers (`reasonIn`): whoever
 * asked is told the places searched too, in that language.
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
 * With the reason the PATH was short when there is one: a lookup searches the
 * person's login environment unless its import failed (a shell profile slower
 * than the timeout leaves DevHub on the four directories launchd hands a Finder
 * launch), and "could not find 'claude' on PATH" alone would send the person
 * looking for a tool that is installed.
 *
 * `loginFailure` is required: a caller that has the fact and forgets to pass it
 * would produce exactly that message.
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
