/**
 * The model, effort and permission mode every new session of Claude and Codex
 * is started on, and how a command line names them (`docs/agent-gui.md`,
 * "Settings in the composer").
 */

import { SETTINGS_FILE_NAME } from "./workspaceSettings.js";
import { hasWords } from "./hasWords.js";
import { isOneOf } from "./oneOf.js";
import { SETTING_NAMES, type SettingName, RUNS_ON } from "./conversation.js";
import { parseTomlValue } from "./tomlSource.js";
import { asString } from "./record.js";

/** The CLIs DevHub starts with a model and an effort of its own. */
export const CLI_NAMES = ["claude", "codex"] as const;

export type CliName = (typeof CLI_NAMES)[number];

export function isCliName(kind: string): kind is CliName {
  return isOneOf(CLI_NAMES, kind);
}

/** `[agents.<cli>]`: what a new session starts on. */
export interface CliStart extends Readonly<Record<SettingName, string>> {
  /** A model name the CLI takes: an alias (`opus`) or a full id. */
  readonly model: string;
  readonly effort: string;
  readonly mode: string;
}

/**
 * What `[agents.<cli>]` is when the file does not say (`docs/agent-gui.md`,
 * "Auto by default").
 */
export const BUILT_IN_CLI_DEFAULTS: Readonly<Record<CliName, CliStart>> = {
  claude: { model: "opus", effort: "medium", mode: "auto" },
  codex: { model: "gpt-6.2-sol", effort: "medium", mode: "auto" },
};

export interface CliMode {
  readonly id: string;
  readonly label: string;
}

const MODE_WORDS = {
  default: "既定",
  acceptEdits: "編集を承認",
  plan: "プラン",
  auto: "自動",
} as const;

export const CLAUDE_MODES = [
  { id: "default", label: MODE_WORDS.default },
  { id: "acceptEdits", label: MODE_WORDS.acceptEdits },
  { id: "plan", label: MODE_WORDS.plan },
  { id: "auto", label: MODE_WORDS.auto },
  { id: "dontAsk", label: "確認しない" },
  { id: "bypassPermissions", label: "権限確認を省略" },
] as const satisfies readonly CliMode[];

/** The flag that is `--permission-mode bypassPermissions` by another name. */
export const CLAUDE_SKIP_PERMISSIONS = "--dangerously-skip-permissions";

/**
 * Codex's permission modes: its approval policy and sandbox presets, as its own
 * `approval_policy` and `sandbox_mode` configuration values.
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
    label: MODE_WORDS.auto,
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
 * `agy acp` advertises (`docs/agent-gui.md`, "The mode its sessions start in").
 */
export const ANTIGRAVITY_MODES: readonly CliMode[] = [
  { id: "default", label: MODE_WORDS.default },
  { id: "accept-edits", label: MODE_WORDS.acceptEdits },
  { id: "plan", label: MODE_WORDS.plan },
  { id: "auto", label: MODE_WORDS.auto },
];

/**
 * `[agents.antigravity]`: the mode its sessions start in. The mode is all
 * DevHub names: its command line takes no mode for ACP (`--mode` is not read
 * by `agy acp`), so the adapter asks for it over ACP as each session opens
 * (`AcpAdapterOptions.startModes`).
 */
export type AntigravityStart = Pick<CliStart, "mode">;

export const BUILT_IN_ANTIGRAVITY_START: AntigravityStart = { mode: "auto" };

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
 * The strictest mode a session of each can start on: the one where what the
 * Agent would change waits for the person, nothing being left to the CLI's own
 * judgement of it (Claude's plain mode; Codex's read-only sandbox, whose
 * requests go to the person).
 */
export const STRICTEST_CLI_MODE: Readonly<Record<CliName, string>> = {
  claude: "default",
  codex: "read-only",
};

/** The same for Antigravity: its plain mode, which asks. */
export const STRICTEST_ANTIGRAVITY_MODE = "default";

export const CLAUDE_EFFORTS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export interface FlagGiven {
  /** None when the flag is the last argument. */
  readonly value: string | undefined;
  /** The argument after the flag; the flag's own when `joined`. */
  readonly at: number;
  /** Written `--flag=value`. */
  readonly joined: boolean;
}

/** `flag` as `args[at]` gives it, `--flag value` or `--flag=value`; undefined: it is another argument. */
export function flagAt(
  args: readonly string[],
  at: number,
  flag: string,
): FlagGiven | undefined {
  const arg = args[at];
  if (arg === flag) return { value: args[at + 1], at: at + 1, joined: false };
  return arg?.startsWith(`${flag}=`) === true
    ? { value: arg.slice(flag.length + 1), at, joined: true }
    : undefined;
}

/**
 * `args` without any `--flag value` or `--flag=value` of `flag`, and the
 * value of the last, which is the one a CLI's parser takes of a flag given
 * twice; `at`: where in the arguments left the last stood, their end
 * without one. A `--flag` with nothing after it says nothing, and is out too.
 */
export function withoutFlag(
  args: readonly string[],
  flag: string,
): {
  readonly args: readonly string[];
  readonly value: string | undefined;
  readonly at: number;
} {
  const kept: string[] = [];
  let value: string | undefined;
  let stood: number | undefined;
  for (let at = 0; at < args.length; at += 1) {
    const given = flagAt(args, at, flag);
    if (given === undefined) {
      kept.push(args[at]!);
      continue;
    }
    stood = kept.length;
    value = given.value ?? value;
    at = given.at;
  }
  return { args: kept, value, at: stood ?? kept.length };
}

export const CLAUDE_FLAGS = {
  model: "--model",
  effort: "--effort",
  mode: "--permission-mode",
} as const satisfies Readonly<Record<SettingName, string>>;

/** Claude's flag for settings: JSON, or a file's path. It reads the last alone. */
export const CLAUDE_SETTINGS = "--settings";

/** Claude's flags that add to its system prompt: the text, or a file of it. */
export const APPEND_SYSTEM_PROMPT = "--append-system-prompt";
export const APPEND_SYSTEM_PROMPT_FILE = "--append-system-prompt-file";

/** Claude's flag for the model its advisor tool asks. */
export const CLAUDE_ADVISOR = "--advisor";

/** Codex's flags for its model, the first given read first. */
const CODEX_MODEL_FLAGS = ["--model", "-m"] as const;

const CODEX_OVERRIDE = "-c";
const CODEX_OVERRIDE_LONG = "--config";

/** The flags DevHub reads or writes in each CLI's arguments: each takes a value. */
const VALUE_FLAGS: Readonly<Record<CliName, readonly string[]>> = {
  claude: [
    ...Object.values(CLAUDE_FLAGS),
    CLAUDE_ADVISOR,
    CLAUDE_SETTINGS,
    APPEND_SYSTEM_PROMPT,
    APPEND_SYSTEM_PROMPT_FILE,
  ],
  codex: [...CODEX_MODEL_FLAGS, CODEX_OVERRIDE, CODEX_OVERRIDE_LONG],
};

/**
 * The flag `args` end in with no value after it, which the CLI would refuse:
 * a start from such a profile says so (`AgentProfiles.forLaunch`), since what
 * is made of its arguments (`withoutFlag`) leaves the flag out.
 */
export function flagWithoutValue(
  cli: CliName,
  args: readonly string[],
): string | undefined {
  return VALUE_FLAGS[cli].find((flag) => flag === args.at(-1));
}

export const argumentValue = (
  args: readonly string[],
  flag: string,
): string | undefined => withoutFlag(args, flag).value;

/**
 * Each override of `key` in `args`: the arguments it is, and its value as
 * written.
 */
function overridesOf(
  args: readonly string[],
  key: string,
): readonly { readonly at: readonly number[]; readonly value: string }[] {
  return args.flatMap((arg, index) => {
    const [pair, at] =
      arg === CODEX_OVERRIDE || arg === CODEX_OVERRIDE_LONG
        ? [args[index + 1], [index, index + 1]]
        : arg.startsWith(`${CODEX_OVERRIDE_LONG}=`)
          ? [arg.slice(CODEX_OVERRIDE_LONG.length + 1), [index]]
          : [undefined, []];
    const equals = pair?.indexOf("=") ?? -1;
    return pair === undefined ||
      equals < 0 ||
      pair.slice(0, equals).trim() !== key
      ? []
      : [{ at, value: pair.slice(equals + 1).trim() }];
  });
}

/**
 * The value of the last override of `key` in `args`, as Codex reads one:
 * TOML when it parses as a TOML value, else the text itself.
 */
export function overrideValue(
  args: readonly string[],
  key: string,
): string | undefined {
  const last = overridesOf(args, key).at(-1)?.value;
  const value = last === undefined ? "" : (tomlString(last) ?? last).trim();
  return value === "" ? undefined : value;
}

export function withoutOverride(
  args: readonly string[],
  key: string,
): readonly string[] {
  const out = new Set(overridesOf(args, key).flatMap(({ at }) => at));
  return args.filter((_, index) => !out.has(index));
}

function tomlString(raw: string): string | undefined {
  let value: unknown;
  try {
    value = parseTomlValue(`v = ${raw}`)["v"];
  } catch {
    return undefined;
  }
  return asString(value);
}

export const CODEX_KEYS = {
  model: "model",
  effort: "model_reasoning_effort",
  approval: "approval_policy",
  sandbox: "sandbox_mode",
} as const;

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

/** Before what `args` it goes with: a global option, read before the subcommand. */
const codexOverride = (key: string, value: string): readonly string[] => [
  CODEX_OVERRIDE,
  `${key}=${JSON.stringify(value)}`,
];

/** `args` starting `cli` on `value`, whatever they named for `which`. */
export function withRunsOn(
  cli: CliName,
  args: readonly string[],
  which: (typeof RUNS_ON)[number],
  value: string,
): readonly string[] {
  if (cli === "claude") return withArgument(args, CLAUDE_FLAGS[which], value);
  const key = CODEX_KEYS[which];
  const flags = which === "model" ? CODEX_MODEL_FLAGS : [];
  return [
    ...codexOverride(key, value),
    ...flags.reduce<readonly string[]>(
      (kept, flag) => withoutFlag(kept, flag).args,
      withoutOverride(args, key),
    ),
  ];
}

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
  const approval = overrideValue(args, CODEX_KEYS.approval);
  const sandbox = overrideValue(args, CODEX_KEYS.sandbox);
  if (approval === undefined && sandbox === undefined) return undefined;
  return (
    CODEX_MODES.find(
      (mode) =>
        (approval === undefined || mode.approvalPolicy === approval) &&
        (sandbox === undefined || mode.sandbox === sandbox),
    )?.id ??
    [
      ...(approval === undefined ? [] : [`${CODEX_KEYS.approval}=${approval}`]),
      ...(sandbox === undefined ? [] : [`${CODEX_KEYS.sandbox}=${sandbox}`]),
    ].join(" ")
  );
}

function claudeMode(args: readonly string[]): string | undefined {
  return (
    argumentValue(args, CLAUDE_FLAGS.mode) ??
    (args.includes(CLAUDE_SKIP_PERMISSIONS) ? "bypassPermissions" : undefined)
  );
}

/** What `args` name of `which` for `cli`, or undefined when they leave it out. */
export function namedOnCommandLine(
  cli: CliName,
  args: readonly string[],
  which: SettingName,
): string | undefined {
  const value =
    which === "mode"
      ? cli === "claude"
        ? claudeMode(args)
        : codexMode(args)
      : cli === "claude"
        ? argumentValue(args, CLAUDE_FLAGS[which])
        : (overrideValue(args, CODEX_KEYS[which]) ??
          (which === "model"
            ? CODEX_MODEL_FLAGS.map((flag) => argumentValue(args, flag)).find(
                (given) => given !== undefined,
              )
            : undefined));
  return hasWords(value) ? value.trim() : undefined;
}

function codexModeOverrides(id: string): readonly string[] {
  const mode = CODEX_MODES.find((one) => one.id === id);
  if (mode === undefined)
    throw new Error(`${JSON.stringify(id)} is not one of Codex's modes`);
  return [
    ...codexOverride(CODEX_KEYS.approval, mode.approvalPolicy),
    ...codexOverride(CODEX_KEYS.sandbox, mode.sandbox),
  ];
}

/**
 * `args` with what they leave out of `start` added. Codex's go before its
 * arguments: they are global options, read before its subcommand. A `start`
 * without a model is a resumed session's.
 */
export function withCliDefaults(
  cli: CliName,
  args: readonly string[],
  start: Omit<CliStart, "model"> &
    Partial<Pick<CliStart, "model">> & { readonly advisor?: string },
): readonly string[] {
  if (cli === "claude") {
    return [
      ...args,
      ...(start.advisor === undefined ||
      argumentValue(args, CLAUDE_ADVISOR) !== undefined
        ? []
        : [CLAUDE_ADVISOR, start.advisor]),
      ...SETTING_NAMES.flatMap((which) => {
        const value = start[which];
        return value === undefined ||
          namedOnCommandLine(cli, args, which) !== undefined
          ? []
          : [CLAUDE_FLAGS[which], value];
      }),
    ];
  }
  const overrides = RUNS_ON.flatMap((which) => {
    if (overrideValue(args, CODEX_KEYS[which]) !== undefined) return [];
    const value = namedOnCommandLine(cli, args, which) ?? start[which];
    return value === undefined ? [] : codexOverride(CODEX_KEYS[which], value);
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

export interface CliDefaults {
  readonly cli: CliName;
  readonly model: CliDefault;
  readonly effort: CliDefault;
  readonly mode: CliDefault;
}

export function cliDefaultsOf(
  cli: CliName,
  args: readonly string[],
  start: CliStart,
): CliDefaults {
  const of = (which: SettingName): CliDefault => {
    const named = namedOnCommandLine(cli, args, which);
    return named === undefined
      ? { value: start[which], source: "settings" }
      : { value: named, source: "profile" };
  };
  return { cli, model: of("model"), effort: of("effort"), mode: of("mode") };
}

export function savedIn(cli: CliName): string {
  return `DevHub の ${SETTINGS_FILE_NAME} の [agents.${cli}]`;
}
