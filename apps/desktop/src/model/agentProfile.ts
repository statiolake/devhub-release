import { SETTINGS_FILE_NAME } from "./workspaceSettings.js";
import type { RunsOn } from "./agentModel.js";
import { byCodeUnit } from "./nameOrder.js";
import type { SetAsideProfile } from "./config.js";
import { sameList } from "./sameList.js";
import { isOneOf } from "./oneOf.js";
import { checkedAgentName } from "./agentName.js";
import { DomainErrorCode, invalid } from "./domainError.js";
import { agentProfileId, type AgentProfileId } from "./ids.js";
import { namedRefProblem } from "./secretRef.js";

export const NEW_AGENT_LABEL = "新しいエージェント";

export const newAgentRow = (profile: string) => ({
  label: `${NEW_AGENT_LABEL}: ${profile}`,
  english: `New Agent: ${profile}`,
});

/**
 * Whose CLI an Agent's program is.
 *
 * It is not "which program to run" — that is the profile's `command`. It says
 * which protocol DevHub speaks to it, so `custom`, which it has none for, is a
 * real member rather than an absence (`docs/agent-gui.md`, "A GUI wherever the
 * kind has one").
 */
export const AGENT_PROFILE_KINDS = [
  "codex",
  "claude",
  "cursor",
  "opencode",
  "acp",
  "custom",
] as const;

export type AgentProfileKind = (typeof AGENT_PROFILE_KINDS)[number];

/** Whether `text` can be an argument of a program: the system ends one at its first NUL. */
export const isArgument = (text: string): boolean => !text.includes("\0");

export const isProgram = (text: string): boolean =>
  text.trim() !== "" && isArgument(text);

/** The kinds that take a key only some do. */
export const TAKEN_BY = {
  advisor: ["claude"],
  bare: ["claude", "codex"],
} as const satisfies Readonly<Record<string, readonly AgentProfileKind[]>>;

export type KindsKey = keyof typeof TAKEN_BY;

export type KindTaking<K extends KindsKey> = (typeof TAKEN_BY)[K][number];

export function kindTakes<K extends KindsKey>(
  kind: AgentProfileKind,
  key: K,
): kind is KindTaking<K> {
  return (TAKEN_BY[key] as readonly AgentProfileKind[]).includes(kind);
}

/**
 * `custom` is whatever the person runs, so each place says it in words of its
 * own.
 */
export const AGENT_KIND_NAMES: Readonly<
  Record<Exclude<AgentProfileKind, "custom">, string>
> = {
  codex: "Codex",
  claude: "Claude",
  cursor: "Cursor",
  opencode: "OpenCode",
  acp: "ACP エージェント",
};

/** Each kind where one is chosen or shown for what it is. */
export const AGENT_KIND_SAID: Readonly<Record<AgentProfileKind, string>> = {
  ...AGENT_KIND_NAMES,
  custom: "その他のコマンド（ターミナル、状態なし）",
};

/**
 * The program each kind runs when its profile names none. Cursor's is not the
 * kind's own name: `cursor` is itself a real command on any machine with the
 * editor installed, which opens the editor, so it would not have failed with
 * "command not found" but started the wrong program.
 */
const PROGRAMS = {
  claude: "claude",
  codex: "codex",
  cursor: "cursor-agent",
  opencode: "opencode",
} as const satisfies Readonly<
  Record<Exclude<AgentProfileKind, "acp" | "custom">, string>
>;

export type KnownCliKind = keyof typeof PROGRAMS;

export const isKnownCli = (kind: AgentProfileKind): kind is KnownCliKind =>
  Object.hasOwn(PROGRAMS, kind);

export const KIND_PROGRAMS: readonly string[] = Object.values(PROGRAMS);

/** Undefined for a kind whose profile has to say its program. */
export function programOf(kind: KnownCliKind): string;
export function programOf(kind: AgentProfileKind): string | undefined;
export function programOf(kind: AgentProfileKind): string | undefined {
  return isKnownCli(kind) ? PROGRAMS[kind] : undefined;
}

/**
 * The CLIs whose GUI agents the orchestrator follows and whose sessions
 * resume, are named and keep meta: the one list of them.
 */
export const FOLLOWED = ["claude", "codex", "opencode"] as const;

export type SessionNameKind = (typeof FOLLOWED)[number];

export const FOLLOWED_KINDS: ReadonlySet<string> = new Set(FOLLOWED);

export function isFollowedKind(
  kind: string | undefined,
): kind is SessionNameKind {
  return FOLLOWED_KINDS.has(kind ?? "");
}

export const CLI_WORDS = {
  ...AGENT_KIND_NAMES,
  claude: "Claude Code",
} as const;

/** What the CLI an Agent is recorded to have run is called, in a sentence, whether or not DevHub knows it. */
export function cliNamed(kind: string | undefined): string {
  return (
    Object.entries(CLI_WORDS).find(([one]) => one === kind)?.[1] ?? "この CLI"
  );
}

/**
 * The kinds DevHub can draw a conversation for (a GUI Agent): those whose
 * CLI has a structured protocol DevHub reads. `acp` is any agent that speaks
 * the Agent Client Protocol on stdio, declared by its command alone
 * (`docs/agent-gui.md`, "Any ACP agent").
 */
export const GUI_AGENT_KINDS = [
  "claude",
  "codex",
  "opencode",
  "cursor",
  "acp",
] as const satisfies readonly AgentProfileKind[];

export type GuiAgentKind = (typeof GUI_AGENT_KINDS)[number];

export type AcpKind = Exclude<GuiAgentKind, "claude" | "codex">;

export function isAcpKind(kind: AgentProfileKind): kind is AcpKind {
  return isGuiAgentKind(kind) && kind !== "claude" && kind !== "codex";
}

export function isGuiAgentKind(kind: string): kind is GuiAgentKind {
  return isOneOf(GUI_AGENT_KINDS, kind);
}

/**
 * The kind of a GUI Agent, for where only one can be: an Agent of any other
 * is shown as a terminal, and is a bug of DevHub's there.
 */
export function guiAgentKind(kind: string): GuiAgentKind {
  if (!isGuiAgentKind(kind))
    throw new Error(`DevHub bug: a ${kind} Agent cannot be a GUI Agent`);
  return kind;
}

/**
 * How an Agent is shown: DevHub's conversation view over its CLI's
 * structured protocol (`gui`), or a terminal (`tui`).
 */
const PRESENTATIONS = ["tui", "gui"] as const;
export type AgentPresentation = (typeof PRESENTATIONS)[number];

export function isAgentPresentation(
  value: unknown,
): value is AgentPresentation {
  return isOneOf(PRESENTATIONS, value);
}

export const TERMINAL_KINDS = AGENT_PROFILE_KINDS.filter(
  (kind) => !isGuiAgentKind(kind),
).join("、");
export const TUI_BY_KIND = `${TERMINAL_KINDS} だけが TUI`;
/** What a profile is chosen by, wherever one has to be named. */
export const PROFILE_CHOSEN_BY = "得手不得手とプランの残り";
export const GUI_PROFILE = "GUI のあるプロファイル";
/** The same as `SURFACE_BY_KIND`, in the help of the settings that start one. */
export const GUI_BY_KIND = `エージェントは、種類が GUI を持つかぎり GUI で起動します（\`${TERMINAL_KINDS}\` だけがターミナルです）。`;
/** What chose it once, `where` it did, is gone. */
export const guiNotChosen = (where: string): string =>
  `${GUI_BY_KIND}${where}表示を選ぶ設定はありません。`;

export function presentationOf(kind: AgentProfileKind): AgentPresentation {
  return isGuiAgentKind(kind) ? "gui" : "tui";
}

export function isEnvironmentName(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

export const ENVIRONMENT_NAME_RULE =
  "変数名は英字かアンダースコアで始め、英字、数字、アンダースコアを使ってください。";

/**
 * The id the orchestrator's sessions launch under: not a profile of the
 * settings (`[orchestrator] profile` is gone) but the one DevHub makes from
 * `[orchestrator] model`, `effort` and `env` (`orchestratorLaunchProfile`),
 * so no profile may take it.
 */
export const ORCHESTRATOR_LAUNCH_ID = agentProfileId("devhub-orchestrator");

export function reservedProfileIdRule(): string {
  return `「${ORCHESTRATOR_LAUNCH_ID}」は DevHub が Orchestrator 自身のセッションに付ける ID なので、エージェントプロファイルには使えません。`;
}

export const GIVE_ANOTHER_ID =
  "別の ID を付けてください。ほかの設定は有効です。";

export const CLAUDE_ACCOUNTS = "[claude] accounts";

/**
 * The standing notice of a profile the file gives `ORCHESTRATOR_LAUNCH_ID`
 * (`withoutReservedProfile`), naming the purposes and accounts it was taken out
 * of with it.
 */
export function reservedProfileProblem(setAside: SetAsideProfile): string {
  const from = [
    ...(setAside.purposes.length === 0
      ? []
      : [`[orchestrator.purposes] (${setAside.purposes.join(", ")})`]),
    ...(setAside.account ? [CLAUDE_ACCOUNTS] : []),
  ];
  const also =
    from.length === 0 ? "" : ` ${from.join(" と ")} からも除外します。`;
  return `プロファイル ${setAside.profile.display_name} は使われていません: ${reservedProfileIdRule()}${also} ${SETTINGS_FILE_NAME} で${GIVE_ANOTHER_ID}`;
}

/** `variables`, always in one order: two profiles that say the same are the same. */
function inNameOrder<T>(
  variables: ReadonlyMap<string, T>,
): ReadonlyMap<string, T> {
  return new Map(
    [...variables].sort(([left], [right]) => byCodeUnit(left, right)),
  );
}

/**
 * A user-configured profile snapshot. An Agent keeps a copy at launch so later
 * profile edits do not mutate an already-running session.
 *
 * `args` and `env` can carry credentials, so nothing here has a `toString` or
 * an inspection that would print them.
 */
export class AgentProfile {
  private constructor(
    readonly id: AgentProfileId,
    readonly displayName: string,
    readonly kind: AgentProfileKind,
    readonly command: string,
    readonly args: readonly string[],
    readonly env: ReadonlyMap<string, string>,
    /**
     * The model and effort this Agent's start chose over its profile's, already
     * in `args` (`withRunsOn`). A fact of its own, since `args` alone cannot
     * say whose they are (`docs/orchestrator.md`, "Choosing the model and the
     * effort").
     */
    readonly chosen: RunsOn,
    /**
     * Variables whose values are secrets, each by its reference
     * (`[[agent_profiles]] secret_env`, `model/secretRef.ts`). References
     * only: the value is resolved at each start (`profileProcess`), never
     * kept here.
     */
    readonly secretEnv: ReadonlyMap<string, string>,
    /** `[[agent_profiles]] bare` (`docs/agent-gui.md`, "Bare profiles"). */
    readonly bare: boolean,
  ) {}

  static create(
    id: AgentProfileId,
    displayName: string,
    kind: AgentProfileKind,
    command: string,
    args: readonly string[] = [],
    env: ReadonlyMap<string, string> = new Map(),
    chosen: RunsOn = {},
    secretEnv: ReadonlyMap<string, string> = new Map(),
    bare = false,
  ): AgentProfile {
    checkedAgentName(displayName);
    if (!isProgram(command)) {
      throw invalid(DomainErrorCode.InvalidProfile);
    }
    if (bare && !kindTakes(kind, "bare")) {
      throw invalid(DomainErrorCode.InvalidProfile);
    }
    if (
      !args.every(isArgument) ||
      [...env].some(
        ([key, value]) => !isEnvironmentName(key) || !isArgument(value),
      ) ||
      [...secretEnv].some(
        ([key, ref]) =>
          !isEnvironmentName(key) ||
          namedRefProblem(ref) !== undefined ||
          env.has(key),
      )
    ) {
      throw invalid(DomainErrorCode.InvalidProfile);
    }
    return new AgentProfile(
      id,
      displayName,
      kind,
      command,
      [...args],
      inNameOrder(env),
      chosen,
      inNameOrder(secretEnv),
      bare,
    );
  }

  get presentation(): AgentPresentation {
    return presentationOf(this.kind);
  }

  /** This profile with its program as looked up on a machine. */
  withCommand(command: string): AgentProfile {
    if (command === this.command) return this;
    return AgentProfile.create(
      this.id,
      this.displayName,
      this.kind,
      command,
      this.args,
      this.env,
      this.chosen,
      this.secretEnv,
      this.bare,
    );
  }

  /** This profile with `args` for its program (the session it goes on with put in). */
  withArgs(args: readonly string[]): AgentProfile {
    return AgentProfile.create(
      this.id,
      this.displayName,
      this.kind,
      this.command,
      args,
      this.env,
      this.chosen,
      this.secretEnv,
      this.bare,
    );
  }

  equals(other: AgentProfile): boolean {
    if (
      this.id !== other.id ||
      this.displayName !== other.displayName ||
      this.kind !== other.kind ||
      this.command !== other.command ||
      this.chosen.model !== other.chosen.model ||
      this.chosen.effort !== other.chosen.effort ||
      this.bare !== other.bare ||
      this.env.size !== other.env.size ||
      this.secretEnv.size !== other.secretEnv.size
    ) {
      return false;
    }
    return (
      sameList(this.args, other.args) &&
      [...this.env].every(([key, value]) => other.env.get(key) === value) &&
      [...this.secretEnv].every(
        ([key, ref]) => other.secretEnv.get(key) === ref,
      )
    );
  }
}

/** Throws for a name no shell can export: written into a script, it would run as something else. */
export function mustBeEnvironmentName(name: string): void {
  if (!isEnvironmentName(name))
    throw new Error(`${JSON.stringify(name)} is not a name a shell can export`);
}
