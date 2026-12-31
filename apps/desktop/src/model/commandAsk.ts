/**
 * The commands an Agent asks the person before running, even in its Auto mode:
 * `[agents] ask_before_commands`, handed on as the CLI's own rule where it
 * takes one (`docs/agent-gui.md`, "Commands that always ask"). A question,
 * never a block.
 */

import { jsonIn } from "./jsonValue.js";
import { withArgument } from "./cliDefaults.js";
import { argumentValue, CLAUDE_SETTINGS } from "./cliDefaults.js";
import type { AgentProfileKind } from "./agentProfile.js";
import { isTable } from "./tomlValue.js";

/**
 * What the list is when the file does not say: the commands that open a
 * shell on, or copy files to, another machine. Why no `git push`:
 * `docs/decisions/agents.md`, "`git push` is not in the built-in list".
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

export function isAskCommand(command: string): boolean {
  return COMMAND.test(command);
}

type Settings = Readonly<Record<string, unknown>>;

/** The settings `args` give Claude inline, `{}` for none; undefined for a file's, or text that is no JSON object. */
export function inlineSettings(args: readonly string[]): Settings | undefined {
  const given = argumentValue(args, CLAUDE_SETTINGS);
  if (given === undefined) return {};
  // Not JSON: Claude reads it as a file's path.
  const value = jsonIn(given);
  return isTable(value) ? value : undefined;
}

/**
 * Claude's `args` with a rule that asks for each of `commands`. A profile's own
 * `--settings`, given inline, is carried into the one that takes its place. One
 * that names a file is left as it is: the file is on the Agent's machine and
 * the person's (`commandAskGap` says so).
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
    CLAUDE_SETTINGS,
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
