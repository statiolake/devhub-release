/**
 * The model, effort and permission mode every new session of a CLI is
 * started on, kept by DevHub: `[agents.claude]` and `[agents.codex]` in
 * `settings.toml` (`configTables/agents.ts`). A session is never left to the CLI's
 * own default: DevHub names all three on the command line of every session
 * it starts (`withCliDefaults`), so what a session runs on is known before
 * it runs.
 *
 * # Precedence
 *
 * One rule: what the Agent's command line already names wins, and
 * `[agents.<cli>]` fills in what it leaves out. The command line is the
 * profile's own `args` with a per-Agent model over them (`agentModel.ts`):
 * Claude's `--model` / `--effort` / `--permission-mode` (or
 * `--dangerously-skip-permissions`), Codex's `-c model=…` (or `-m`) /
 * `-c model_reasoning_effort=…` / the approval and sandbox pair of its mode
 * (`CODEX_MODES`: `-c approval_policy=…` and `-c sandbox_mode=…`, or a flag
 * that sets either). A resumed session keeps the model it ran on, so only
 * its effort and mode are filled in: neither CLI keeps a permission mode
 * with a session.
 *
 * The composer's pickers show these defaults and change them
 * (`SettingPickers.tsx`); a change is a change of `settings.toml`.
 */

import { parseTomlValue } from "./tomlSource.js";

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
  /** A permission mode of the CLI's (`CLI_MODES`). */
  readonly mode: string;
}

/** The settings of `CliStart`, as the pickers and `setCliDefault` name them. */
export type CliSetting = keyof CliStart;

export const CLI_SETTINGS: readonly CliSetting[] = ["model", "effort", "mode"];

export function isCliSetting(value: unknown): value is CliSetting {
  return (CLI_SETTINGS as readonly unknown[]).includes(value);
}

/**
 * What `[agents.<cli>]` is when the file does not say. Both CLIs start in
 * their Auto mode: what a session may do on its own is left to the CLI's
 * own judgement (Claude's auto mode classifier, Codex's automatic approval
 * review), and only what that refuses to settle stops on a prompt, which a
 * managed agent raises as an escalation (`docs/orchestrator.md`).
 */
export const BUILT_IN_CLI_DEFAULTS: Readonly<Record<CliName, CliStart>> = {
  claude: { model: "opus", effort: "medium", mode: "auto" },
  codex: { model: "gpt-6.2-sol", effort: "medium", mode: "auto" },
};

/** A permission mode a session can be started on, and how a person reads it. */
export interface CliMode {
  readonly id: string;
  readonly label: string;
}

/** Claude's permission modes: the values its `--permission-mode` takes. */
export const CLAUDE_MODES = [
  { id: "default", label: "既定" },
  { id: "acceptEdits", label: "編集を承認" },
  { id: "plan", label: "プラン" },
  { id: "auto", label: "自動" },
  { id: "dontAsk", label: "確認しない" },
  { id: "bypassPermissions", label: "権限確認を省略" },
] as const satisfies readonly CliMode[];

/** The flag that is `--permission-mode bypassPermissions` by another name. */
export const CLAUDE_SKIP_PERMISSIONS = "--dangerously-skip-permissions";

/**
 * Codex's permission modes: its approval policy and sandbox presets, as
 * its own `approval_policy` and `sandbox_mode` configuration values. Auto's
 * approvals also go to Codex's automatic reviewer, which app-server is
 * asked for on each turn (`CodexAdapter`).
 */
export const CODEX_MODES: readonly (CliMode & {
  readonly approvalPolicy: "on-request" | "never";
  readonly sandbox: "read-only" | "workspace-write" | "danger-full-access";
})[] = [
  {
    id: "read-only",
    label: "読み取り専用",
    approvalPolicy: "on-request",
    sandbox: "read-only",
  },
  {
    id: "auto",
    label: "自動",
    approvalPolicy: "on-request",
    sandbox: "workspace-write",
  },
  {
    id: "full-access",
    label: "Full Access",
    approvalPolicy: "never",
    sandbox: "danger-full-access",
  },
];

/**
 * What Antigravity's ACP server says it is (`agentInfo.name`). Antigravity
 * is no profile kind: it is an `acp` profile whose agent says this in ACP's
 * `initialize`, and this is how every part of DevHub knows it.
 */
export const ANTIGRAVITY_AGENT_NAME = "Antigravity ACP Server";

/**
 * Antigravity's permission modes: the ids of the ACP session modes its
 * `agy acp` advertises. It offers `auto` only where it can sandbox commands
 * and the account has it.
 */
export const ANTIGRAVITY_MODES: readonly CliMode[] = [
  { id: "default", label: "既定" },
  { id: "accept-edits", label: "編集を承認" },
  { id: "plan", label: "プラン" },
  { id: "auto", label: "自動" },
];

/**
 * `[agents.antigravity]`: the mode its sessions start in. The mode is all
 * DevHub names: its command line takes no mode for ACP (`--mode` is not read
 * by `agy acp`), so the adapter asks for it over ACP as each session opens
 * (`AcpAdapterOptions.startModes`).
 */
export interface AntigravityStart {
  readonly mode: string;
}

/** What `[agents.antigravity]` is when the file does not say: Auto, as the others. */
export const BUILT_IN_ANTIGRAVITY_START: AntigravityStart = { mode: "auto" };

/** The mode each ACP agent's sessions start in, by its `agentInfo.name`. */
export type AcpStartModes = Readonly<Record<string, CliMode>>;

export function acpStartModes(start: AntigravityStart): AcpStartModes {
  const mode = ANTIGRAVITY_MODES.find((one) => one.id === start.mode);
  if (mode === undefined)
    throw new Error(
      `${JSON.stringify(start.mode)} is not one of Antigravity's modes`,
    );
  return { [ANTIGRAVITY_AGENT_NAME]: mode };
}

/** Each CLI's permission modes, in the order its picker lists them. */
export const CLI_MODES: Readonly<Record<CliName, readonly CliMode[]>> = {
  claude: CLAUDE_MODES,
  codex: CODEX_MODES,
};

/**
 * The strictest mode a session of each can start on: the one where what
 * the Agent would change waits for the person, nothing being left to the
 * CLI's own judgement of it (Claude's plain mode; Codex's read-only
 * sandbox, whose requests go to the person). What the `mode` key is read
 * as while it cannot be read (`PERMISSIONS`, `model/configPermissions.ts`): never the
 * built-in start, which is Auto.
 */
export const STRICTEST_CLI_MODE: Readonly<Record<CliName, string>> = {
  claude: "default",
  codex: "read-only",
};

/** The same for Antigravity: its plain mode, which asks. */
export const STRICTEST_ANTIGRAVITY_MODE = "default";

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

/** `args` without the `-c key=value` (or `--config`) overrides of `key`. */
export function withoutOverride(
  args: readonly string[],
  key: string,
): readonly string[] {
  const names = (pair: string | undefined) =>
    pair?.split("=", 1)[0]?.trim() === key && pair.includes("=");
  const flag = (arg: string | undefined) => arg === "-c" || arg === "--config";
  return args.filter(
    (arg, index) =>
      !(flag(arg) && names(args[index + 1])) &&
      !(flag(args[index - 1]) && names(arg)) &&
      !(arg.startsWith("--config=") && names(arg.slice("--config=".length))),
  );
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

/** Codex's configuration keys for the model and the effort. */
const CODEX_KEYS = {
  model: "model",
  effort: "model_reasoning_effort",
} as const;

/** Codex's flags that set its approval policy or its sandbox, or both. */
const CODEX_MODE_FLAGS = [
  "-a",
  "--ask-for-approval",
  "-s",
  "--sandbox",
  "--full-auto",
  "--dangerously-bypass-approvals-and-sandbox",
  "--yolo",
] as const;

/**
 * The mode `args` start Codex on, when they say anything of it: the preset
 * whose approval policy and sandbox are the ones its `-c` overrides name
 * (one named alone matches on that one), else what they name, as written. A
 * flag that sets either says the profile chose its own, which DevHub does
 * not read: it is named as the flag.
 */
function codexMode(args: readonly string[]): string | undefined {
  const flag = args.find((arg) =>
    CODEX_MODE_FLAGS.some((one) => arg === one || arg.startsWith(`${one}=`)),
  );
  if (flag !== undefined) return flag;
  const approval = overrideValue(args, "approval_policy");
  const sandbox = overrideValue(args, "sandbox_mode");
  if (approval === undefined && sandbox === undefined) return undefined;
  return (
    CODEX_MODES.find(
      (mode) =>
        (approval === undefined || mode.approvalPolicy === approval) &&
        (sandbox === undefined || mode.sandbox === sandbox),
    )?.id ??
    [
      ...(approval === undefined ? [] : [`approval_policy=${approval}`]),
      ...(sandbox === undefined ? [] : [`sandbox_mode=${sandbox}`]),
    ].join(" ")
  );
}

/** What `args` start Claude on of its permission mode, if they say. */
function claudeMode(args: readonly string[]): string | undefined {
  return (
    argumentValue(args, "--permission-mode") ??
    (args.includes(CLAUDE_SKIP_PERMISSIONS) ? "bypassPermissions" : undefined)
  );
}

/**
 * What `args` name of `which` for `cli`, or undefined when they leave it
 * out. Codex's model may also be its `-m` / `--model` flag, which its TUI
 * reads and its app-server does not: `withCliDefaults` hands it on as
 * `-c model=…` so both start on it.
 */
export function namedOnCommandLine(
  cli: CliName,
  args: readonly string[],
  which: CliSetting,
): string | undefined {
  const value =
    which === "mode"
      ? cli === "claude"
        ? claudeMode(args)
        : codexMode(args)
      : cli === "claude"
        ? argumentValue(args, `--${which}`)
        : (overrideValue(args, CODEX_KEYS[which]) ??
          (which === "model"
            ? (argumentValue(args, "--model") ?? argumentValue(args, "-m"))
            : undefined));
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}

/** The `-c` overrides that start Codex on the mode `id` (`CODEX_MODES`). */
function codexModeOverrides(id: string): readonly string[] {
  const mode = CODEX_MODES.find((one) => one.id === id);
  if (mode === undefined)
    throw new Error(`${JSON.stringify(id)} is not one of Codex's modes`);
  return [
    "-c",
    `approval_policy=${JSON.stringify(mode.approvalPolicy)}`,
    "-c",
    `sandbox_mode=${JSON.stringify(mode.sandbox)}`,
  ];
}

/**
 * `args` with what they leave out of `start` added (see the module's doc):
 * `--model` / `--effort` / `--permission-mode` after Claude's arguments;
 * for Codex, a `-c` override of each setting no `-c` already names — the
 * `-m` model when it has one, else `start`'s — and of the mode's approval
 * policy and sandbox when the arguments say nothing of either, before its
 * arguments (global options, read before its subcommand). `start` without
 * a model fills in the effort and the mode only — a resumed session's.
 */
export function withCliDefaults(
  cli: CliName,
  args: readonly string[],
  start: {
    readonly model?: string;
    readonly effort: string;
    readonly mode: string;
    /** Claude only: the profile's `advisor`, as `--advisor`. */
    readonly advisor?: string;
  },
): readonly string[] {
  if (cli === "claude") {
    const flags = {
      model: "--model",
      effort: "--effort",
      mode: "--permission-mode",
    } as const;
    return [
      ...args,
      ...(start.advisor === undefined ||
      argumentValue(args, "--advisor") !== undefined
        ? []
        : ["--advisor", start.advisor]),
      ...CLI_SETTINGS.flatMap((which) => {
        const value = start[which];
        return value === undefined ||
          namedOnCommandLine(cli, args, which) !== undefined
          ? []
          : [flags[which], value];
      }),
    ];
  }
  const overrides = (["model", "effort"] as const).flatMap((which) => {
    if (overrideValue(args, CODEX_KEYS[which]) !== undefined) return [];
    const value = namedOnCommandLine(cli, args, which) ?? start[which];
    return value === undefined
      ? []
      : ["-c", `${CODEX_KEYS[which]}=${JSON.stringify(value)}`];
  });
  const mode =
    namedOnCommandLine(cli, args, "mode") === undefined
      ? codexModeOverrides(start.mode)
      : [];
  return [...overrides, ...mode, ...args];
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

/** The defaults of an Agent's profile, as main hands them to the page. */
export interface CliDefaults {
  readonly cli: CliName;
  readonly model: CliDefault;
  readonly effort: CliDefault;
  readonly mode: CliDefault;
}

/** The defaults new sessions of a profile with `args` start on. */
export function cliDefaultsOf(
  cli: CliName,
  args: readonly string[],
  start: CliStart,
): CliDefaults {
  const of = (which: CliSetting): CliDefault => {
    const named = namedOnCommandLine(cli, args, which);
    return named === undefined
      ? { value: start[which], source: "settings" }
      : { value: named, source: "profile" };
  };
  return { cli, model: of("model"), effort: of("effort"), mode: of("mode") };
}

/** Where a change of a default is saved, as a person reads it. */
export function savedIn(cli: CliName): string {
  return `DevHub の settings.toml の [agents.${cli}]`;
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
