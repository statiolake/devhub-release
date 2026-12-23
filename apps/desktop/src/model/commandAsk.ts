/**
 * The commands an Agent asks the person before running, even in its Auto
 * mode: `[agents] ask_before_commands` in `settings.toml`. A question, never
 * a block: it reaches the person as the permission prompt of any other tool
 * call (the card in the conversation, an escalation for a managed Agent).
 *
 * DevHub only hands the list on in the CLI's own published terms, as it
 * launches the Agent, and keeps no rule of its own beside the CLI's:
 *
 * - **Claude Code** takes permission rules on its command line
 *   (`--settings`, `permissions.ask`). A rule that names a command asks in
 *   every mode, Auto and `bypassPermissions` included; `dontAsk` denies
 *   what would ask.
 * - **No other CLI** takes such a rule at launch (`docs/agent-gui.md`,
 *   "Commands that always ask"), so for those DevHub says so where the list
 *   is set (`commandAskGap`).
 */

import { withArgument } from "./agentModel.js";
import { argumentValue } from "./cliDefaults.js";
import type { AgentProfileKind } from "./agentProfile.js";
import { isTable } from "./tomlValue.js";

/**
 * What the list is when the file does not say: the commands that open a
 * shell on, or copy files to, another machine. `git push` is not one: it
 * opens no shell, and a rule reads only how a command starts, so it would
 * miss `git -C <dir> push`.
 */
export const DEFAULT_ASK_BEFORE_COMMANDS: readonly string[] = [
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "mosh",
];

/** A command's first words, none of which could be read as rule syntax. */
const COMMAND = /^[A-Za-z0-9._/~+-]+(?: [A-Za-z0-9._/~+=:@-]+)*$/u;

/** Whether `command` can be on the list: the plain first words of a command. */
export function isAskCommand(command: string): boolean {
  return COMMAND.test(command);
}

type Settings = Readonly<Record<string, unknown>>;

/** The settings `args` give Claude inline, `{}` for none; undefined for a file's, or text that is no JSON object. */
export function inlineSettings(args: readonly string[]): Settings | undefined {
  const given = argumentValue(args, "--settings");
  if (given === undefined) return {};
  try {
    const value: unknown = JSON.parse(given);
    return isTable(value) ? value : undefined;
  } catch {
    // Not JSON: Claude reads it as a file's path.
    return undefined;
  }
}

/**
 * Claude's `args` with a rule that asks for each of `commands`. Claude reads
 * only the last `--settings`, so a profile's own, given inline, is carried
 * into the one that takes its place. One that names a file is left as it is: the file is on the
 * Agent's machine and the person's (`commandAskGap` says so).
 */
export function withCommandAsks(
  args: readonly string[],
  commands: readonly string[],
): readonly string[] {
  const settings = inlineSettings(args);
  if (commands.length === 0 || settings === undefined) return args;
  const permissions = isTable(settings["permissions"])
    ? settings["permissions"]
    : {};
  const ask = Array.isArray(permissions["ask"])
    ? (permissions["ask"] as unknown[])
    : [];
  const rules = commands.map(
    // Matches the command alone too, not only with arguments.
    (command) => `Bash(${command} *)`,
  );
  return withArgument(
    args,
    "--settings",
    JSON.stringify({
      ...settings,
      permissions: {
        ...permissions,
        ask: [...new Set([...ask, ...rules])],
      },
    }),
  );
}

/**
 * Why the list does not reach an Agent of a profile, or undefined when it
 * does: `cli`, its CLI takes no such rule at launch; `settings_file`, the
 * profile hands Claude a settings file of its own.
 */
export function commandAskGap(
  kind: AgentProfileKind,
  args: readonly string[],
): "cli" | "settings_file" | undefined {
  if (kind !== "claude") return "cli";
  return inlineSettings(args) === undefined ? "settings_file" : undefined;
}
