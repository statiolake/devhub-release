/**
 * The model and effort every new session of a CLI is started on, kept by
 * DevHub: `[agents.claude]` and `[agents.codex]` in `settings.toml`
 * (`AgentsConfig`). A session is never left to the CLI's own default:
 * DevHub names both on the command line of every session it starts
 * (`withCliDefaults`), so which model and effort a session runs on is known
 * before it runs.
 *
 * # Precedence
 *
 * One rule: what the Agent's command line already names wins, and
 * `[agents.<cli>]` fills in what it leaves out. The command line is the
 * profile's own `args` with a per-Agent model over them (`agentModel.ts`):
 * Claude's `--model` / `--effort`, Codex's `-c model=…` (or `-m`) /
 * `-c model_reasoning_effort=…`. A resumed session keeps the model it ran
 * on, so only its effort is filled in.
 *
 * The composer's pickers show these defaults and change them
 * (`SettingPickers.tsx`); a change is a change of `settings.toml`.
 */

import { parseTomlValue } from "./tomlDocument.js";

/** The CLIs DevHub starts with a model and an effort of its own. */
export const CLI_NAMES = ["claude", "codex"] as const;

export type CliName = (typeof CLI_NAMES)[number];

export function isCliName(kind: string): kind is CliName {
  return (CLI_NAMES as readonly string[]).includes(kind);
}

/** `[agents.<cli>]`: what a new session starts on. */
export interface CliStart {
  /** A model name the CLI takes: an alias (`opus`) or a full id. */
  readonly model: string;
  /** An effort level the CLI takes (`CLAUDE_EFFORTS` for Claude). */
  readonly effort: string;
}

/** What `[agents.<cli>]` is when the file does not say. */
export const BUILT_IN_CLI_DEFAULTS: Readonly<Record<CliName, CliStart>> = {
  claude: { model: "opus", effort: "medium" },
  codex: { model: "gpt-6.2-sol", effort: "medium" },
};

/** The efforts Claude's `--effort` takes. */
export const CLAUDE_EFFORTS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

/** How a CLI is called in a sentence. */
export const CLI_WORDS: Readonly<Record<CliName, string>> = {
  claude: "Claude Code",
  codex: "Codex",
};

/** One word that cannot be read as a flag. */
const WORD = /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,127}$/u;

/** The `[agents.<cli>]` key whose value cannot be, or undefined when both can. */
export function cliStartProblem(
  cli: CliName,
  start: CliStart,
): "model" | "effort" | undefined {
  if (!WORD.test(start.model)) return "model";
  if (
    cli === "claude"
      ? !(CLAUDE_EFFORTS as readonly string[]).includes(start.effort)
      : !/^[a-z]+$/u.test(start.effort)
  )
    return "effort";
  return undefined;
}

/**
 * The value of the last `--flag value` or `--flag=value` in `args`, as the
 * CLI's parser reads a flag given twice.
 */
export function argumentValue(
  args: readonly string[],
  flag: string,
): string | undefined {
  let value: string | undefined;
  args.forEach((arg, index) => {
    if (arg === flag && index + 1 < args.length) value = args[index + 1];
    else if (arg.startsWith(`${flag}=`)) value = arg.slice(flag.length + 1);
  });
  return value;
}

/**
 * The value of the last `-c key=value` (or `--config key=value`) override
 * of `key` in `args`, as Codex reads one: TOML when it parses as a TOML
 * value, else the text itself.
 */
export function overrideValue(
  args: readonly string[],
  key: string,
): string | undefined {
  let found: string | undefined;
  args.forEach((arg, index) => {
    const pair =
      (arg === "-c" || arg === "--config") && index + 1 < args.length
        ? args[index + 1]
        : arg.startsWith("--config=")
          ? arg.slice("--config=".length)
          : undefined;
    if (pair === undefined) return;
    const equals = pair.indexOf("=");
    if (equals < 0 || pair.slice(0, equals).trim() !== key) return;
    const raw = pair.slice(equals + 1).trim();
    found = tomlString(raw) ?? raw;
  });
  return found === undefined || found.trim() === "" ? undefined : found.trim();
}

/** `raw` as the TOML string it is, or undefined when it is not one. */
function tomlString(raw: string): string | undefined {
  let value: unknown;
  try {
    value = parseTomlValue(`v = ${raw}`)["v"];
  } catch {
    // Not a TOML value: Codex takes the text itself, as the caller does.
    return undefined;
  }
  return typeof value === "string" ? value : undefined;
}

/** Codex's configuration keys for the two settings. */
const CODEX_KEYS = {
  model: "model",
  effort: "model_reasoning_effort",
} as const;

/**
 * What `args` name of `which` for `cli`, or undefined when they leave it
 * out. Codex's model may also be its `-m` / `--model` flag, which its TUI
 * reads and its app-server does not: `withCliDefaults` hands it on as
 * `-c model=…` so both start on it.
 */
export function namedOnCommandLine(
  cli: CliName,
  args: readonly string[],
  which: "model" | "effort",
): string | undefined {
  const value =
    cli === "claude"
      ? argumentValue(args, `--${which}`)
      : (overrideValue(args, CODEX_KEYS[which]) ??
        (which === "model"
          ? (argumentValue(args, "--model") ?? argumentValue(args, "-m"))
          : undefined));
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}

/**
 * `args` with what they leave out of `start` added (see the module's doc):
 * `--model` / `--effort` after Claude's arguments; for Codex, a `-c`
 * override of each setting no `-c` already names — the `-m` model when it
 * has one, else `start`'s — before its arguments (global options, read
 * before its subcommand). `start` without a model fills in the effort
 * only — a resumed session's.
 */
export function withCliDefaults(
  cli: CliName,
  args: readonly string[],
  start: {
    readonly model?: string;
    readonly effort: string;
    /** Claude only: the profile's `advisor`, as `--advisor`. */
    readonly advisor?: string;
  },
): readonly string[] {
  const settings = ["model", "effort"] as const;
  if (cli === "claude")
    return [
      ...args,
      ...(start.advisor === undefined ||
      argumentValue(args, "--advisor") !== undefined
        ? []
        : ["--advisor", start.advisor]),
      ...settings.flatMap((which) =>
        start[which] === undefined ||
        namedOnCommandLine(cli, args, which) !== undefined
          ? []
          : [`--${which}`, start[which]],
      ),
    ];
  const overrides = settings.flatMap((which) => {
    if (overrideValue(args, CODEX_KEYS[which]) !== undefined) return [];
    const value = namedOnCommandLine(cli, args, which) ?? start[which];
    return value === undefined
      ? []
      : ["-c", `${CODEX_KEYS[which]}=${JSON.stringify(value)}`];
  });
  return [...overrides, ...args];
}

/** A setting's default for new sessions of one profile, as the picker shows it. */
export interface CliDefault {
  readonly value: string;
  /**
   * Who says it: `settings`, `[agents.<cli>]`, which "make default" changes;
   * `profile`, the profile's own arguments, which win over it.
   */
  readonly source: "settings" | "profile";
}

/** Both defaults of an Agent's profile, as main hands them to the page. */
export interface CliDefaults {
  readonly cli: CliName;
  readonly model: CliDefault;
  readonly effort: CliDefault;
}

/** The defaults new sessions of a profile with `args` start on. */
export function cliDefaultsOf(
  cli: CliName,
  args: readonly string[],
  start: CliStart,
): CliDefaults {
  const of = (which: "model" | "effort"): CliDefault => {
    const named = namedOnCommandLine(cli, args, which);
    return named === undefined
      ? { value: start[which], source: "settings" }
      : { value: named, source: "profile" };
  };
  return { cli, model: of("model"), effort: of("effort") };
}

/** Where a change of a default is saved, as a person reads it. */
export function savedIn(cli: CliName): string {
  return `[agents.${cli}] in DevHub's settings.toml`;
}

/**
 * What a Claude command line starts the CLI on: its `--model` and
 * `--effort`. Claude does not report either before its first turn, so the
 * conversation shows these until it does (`ClaudeAdapter`).
 */
export interface ClaudeStarted {
  readonly model?: string;
  readonly effort?: string;
}

export function claudeStarted(args: readonly string[]): ClaudeStarted {
  const model = namedOnCommandLine("claude", args, "model");
  const effort = namedOnCommandLine("claude", args, "effort");
  return {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}
