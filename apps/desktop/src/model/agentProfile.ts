import { SETTINGS_FILE_NAME } from "./workspaceSettings.js";
import { byCodeUnit } from "./nameOrder.js";
import type { SetAsideProfile } from "./config.js";
import { sameList } from "./sameList.js";
import { isOneOf } from "./oneOf.js";
import { checkedAgentName } from "./agentName.js";
import { DomainErrorCode, invalid } from "./domainError.js";
import { agentProfileId, type AgentProfileId } from "./ids.js";
import { namedRefProblem } from "./secretRef.js";

/** Where the person starts one. */
export const NEW_AGENT_LABEL = "新しいエージェント";

/** The row that starts an Agent of the profile named so. */
export const newAgentRow = (profile: string) => ({
  label: `${NEW_AGENT_LABEL}: ${profile}`,
  english: `New Agent: ${profile}`,
});

/**
 * Whose CLI an Agent's program is.
 *
 * It is not "which program to run" — that is the profile's `command`. It says
 * which protocol DevHub speaks to it, so `custom` is a real member rather than
 * an absence: it is the person's own command, which DevHub knows no protocol
 * of and whose screen it never reads. An Agent on a `custom` profile is a live
 * terminal with a `?` for a status, which is exactly what attaching an editor
 * or a plain command should get you.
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

/** Whether `text` can name a program. */
export const isProgram = (text: string): boolean =>
  text.trim() !== "" && isArgument(text);

/** The kinds that take a key only some do. */
export const TAKEN_BY = {
  advisor: ["claude"],
  bare: ["claude", "codex"],
} as const satisfies Readonly<Record<string, readonly AgentProfileKind[]>>;

export type KindsKey = keyof typeof TAKEN_BY;

/** The kinds whose profiles may have `key`. */
export type KindTaking<K extends KindsKey> = (typeof TAKEN_BY)[K][number];

/** Whether a profile of `kind` may have `key`. */
export function kindTakes<K extends KindsKey>(
  kind: AgentProfileKind,
  key: K,
): kind is KindTaking<K> {
  return (TAKEN_BY[key] as readonly AgentProfileKind[]).includes(kind);
}

/** What the CLI of each kind is called; `custom` is whatever the person runs, so each place says it in words of its own. */
export const AGENT_KIND_NAMES: Readonly<
  Record<Exclude<AgentProfileKind, "custom">, string>
> = {
  codex: "Codex",
  claude: "Claude",
  cursor: "Cursor",
  opencode: "OpenCode",
  acp: "ACP エージェント",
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

/** A kind whose program DevHub knows. */
export type KnownCliKind = keyof typeof PROGRAMS;

export const isKnownCli = (kind: AgentProfileKind): kind is KnownCliKind =>
  Object.hasOwn(PROGRAMS, kind);

/** Every program a kind has of its own. */
export const KIND_PROGRAMS: readonly string[] = Object.values(PROGRAMS);

/**
 * The program `kind` runs when its profile names none; undefined for one whose
 * profile has to say it (`acp`, `custom`: the whole of what it says is "run
 * this").
 */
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

/** What the CLI an Agent is recorded to have run is called, in a sentence, whether or not DevHub knows it. */
export function cliNamed(kind: string | undefined): string {
  return (
    Object.entries(AGENT_KIND_NAMES).find(([one]) => one === kind)?.[1] ??
    "この CLI"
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

/** Those DevHub speaks the Agent Client Protocol to. */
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

/** The kinds no GUI is drawn for, as a sentence names them. */
export const TERMINAL_KINDS = AGENT_PROFILE_KINDS.filter(
  (kind) => !isGuiAgentKind(kind),
).join("、");
/** Who is shown as a terminal, in the words Agents read. */
export const TUI_BY_KIND = `${TERMINAL_KINDS} だけが TUI`;
/** What decides how an Agent is shown, in the same words. */
export const SURFACE_BY_KIND = `GUI か TUI かは選ばない: DevHub がプロファイルの種類で決め、GUI のある種類は GUI で始める (${TUI_BY_KIND})`;
/** What a profile is chosen by, wherever one has to be named. */
export const PROFILE_CHOSEN_BY = "得手不得手とプランの残り";
/** The same as `SURFACE_BY_KIND`, in the help of the settings that start one. */
export const GUI_BY_KIND = `エージェントは、種類が GUI を持つかぎり GUI で起動します（\`${TERMINAL_KINDS}\` だけがターミナルです）。`;

/**
 * How an Agent of `kind` is shown: a GUI wherever DevHub speaks the CLI's
 * protocol, else a terminal (`custom`, the person's own command). The kind
 * alone says it: no setting, no launch and no record does.
 */
export function presentationOf(kind: AgentProfileKind): AgentPresentation {
  return isGuiAgentKind(kind) ? "gui" : "tui";
}

/** A variable's name: what a shell can export. */
export function isEnvironmentName(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

/** What `isEnvironmentName` takes, as its refusal says it. */
export const ENVIRONMENT_NAME_RULE =
  "変数名は英字かアンダースコアで始め、英字、数字、アンダースコアを使ってください。";

/**
 * The id the orchestrator's sessions launch under: not a profile of the
 * settings (`[orchestrator] profile` is gone) but the one DevHub makes from
 * `[orchestrator] model`, `effort` and `env` (`orchestratorLaunchProfile`),
 * so no profile may take it.
 */
export const ORCHESTRATOR_LAUNCH_ID = agentProfileId("devhub-orchestrator");

/**
 * Why no profile may take `ORCHESTRATOR_LAUNCH_ID`, as the person is told it:
 * the refusal of a save, the standing notice of a file that has one, and the
 * settings reference say it in these words.
 */
export function reservedProfileIdRule(): string {
  return `「${ORCHESTRATOR_LAUNCH_ID}」は DevHub が Orchestrator 自身のセッションに付ける ID なので、エージェントプロファイルには使えません。`;
}

/** What the person does with a profile under that id. */
export const GIVE_ANOTHER_ID =
  "別の ID を付けてください。ほかの設定は有効です。";

/** The setting that lists the Claude accounts, as a sentence and a window of them name it. */
export const CLAUDE_ACCOUNTS = "[claude] accounts";

/**
 * The standing notice of a profile the file gives that id
 * (`withoutReservedProfile`), naming the purposes and accounts it was taken
 * out of with it.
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
    /**
     * The program to run. It is what makes the Agent an Agent; `kind` only
     * says whose CLI it is, and so how DevHub speaks to it.
     */
    readonly command: string,
    readonly args: readonly string[],
    readonly env: ReadonlyMap<string, string>,
    /**
     * The model this Agent's start chose over its profile's (`--model` on
     * `agent new`, `issue assign`, `agent resume`; `model/agentModel.ts`),
     * already in `args` (`withModel`). Undefined: its start chose none, and
     * a `--model` in `args` is the profile's own, a resumed session's, or
     * `[agents.<cli>]`'s default (`cliDefaults.ts`) — which the arguments
     * alone cannot tell apart, so the choice is kept as its own fact.
     */
    readonly chosenModel: string | undefined,
    /**
     * Variables whose values are secrets, each by its reference
     * (`[[agent_profiles]] secret_env`, `model/secretRef.ts`). References
     * only: the value is resolved at each start (`profileProcess`), never
     * kept here.
     */
    readonly secretEnv: ReadonlyMap<string, string>,
    /**
     * `[[agent_profiles]] bare`: a GUI session with no tools and the least
     * of a system prompt, none of DevHub's additions
     * (`main/agent/conversation/bare.ts`). Only a GUI Claude or Codex Agent.
     */
    readonly bare: boolean,
  ) {}

  static create(
    id: AgentProfileId,
    displayName: string,
    kind: AgentProfileKind,
    command: string,
    args: readonly string[] = [],
    env: ReadonlyMap<string, string> = new Map(),
    chosenModel?: string,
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
      chosenModel,
      inNameOrder(secretEnv),
      bare,
    );
  }

  /** How its Agents are shown (`presentationOf`). */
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
      this.chosenModel,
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
      this.chosenModel,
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
      this.chosenModel !== other.chosenModel ||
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
