/**
 * `devhub --tell`: what can be asked of the running DevHub by name.
 *
 * One vocabulary, read in one place. The `devhub` command (`cli/`, Go) sends
 * the words after `--tell` as they were typed, and the app turns them into a
 * `TellCommand` here (`parseTellArguments`, through `request.ts`), beside the
 * service that runs it: one parser, so there is no second statement of what a
 * verb takes to drift from the first. The words arrive over a socket anything
 * running as the user can knock on, and they are read as strictly as if a
 * person (or an Agent) had typed them, because one did.
 *
 * Every operation here is one the person can already do in DevHub's own
 * window — open a folder, start an Agent, hand an Issue to an Agent, write to
 * an Agent, answer the question it asked, stop or restart an Agent, resume
 * an earlier session — and it goes through the same path the window's does
 * (see `tell/service.ts`). The one thing deliberately left out is a
 * permission prompt: whether a tool call may run is the person's decision, in
 * DevHub, and no command line can make it for them.
 */

import { NO_VISUAL_FLAG } from "../../../model/escalationVisuals.js";
import { isSecretName, parseDevhubRef } from "../../../model/secretRef.js";
import type { GoalRequest } from "../../../model/goal.js";
import {
	TERMINAL_ACCESSES,
	type TerminalAccess,
} from "../../../model/terminalModes.js";
import { TERMINAL_ACCESS } from "../../../model/terminalModes.js";
import {
	AGENT_GRANTS,
	AGENT_GRANT_LIST,
	isAgentGrant,
	type AgentGrant,
} from "../../../model/browserAccess.js";
import { DIRECT_TALK_STATE } from "../../../model/directTalk.js";
import {
	BROWSER_USAGE,
	BrowserUsage,
	parseBrowserWords,
} from "../../browser/cliCommand.js";
import {
	GateConditionError,
	duration,
	parseGateCondition,
	type GateCondition,
} from "../../../model/gateConditions.js";
import {
	ESCALATION_KINDS,
	askedKind,
	problemsText,
	STEP_OR_EVENT,
	suppressRefusal,
	type AskedKind,
	type EscalationKind,
} from "../../../model/escalations.js";
import { decoyAnswer } from "../../../model/decoys.js";
import {
	TROUBLE_IS,
	ESCALATION_IS,
	RAISE_NEW,
	askHow,
	helpEntry,
	type DecoyName,
} from "../../../model/ruleCards.js";
import { parseNodeRef, type NodeRef } from "../../../model/plan.js";
import type { PriorityPlace } from "../../../model/priority.js";
import type { TaskRole } from "../../../model/tasks.js";
import {
	metaKeyProblem,
	metaValueProblem,
	parseMetaPair,
} from "../../../model/agentMeta.js";
import { modelProblem } from "../../../model/agentModel.js";
import {
	TOKEN_GROUPINGS,
	type TokenGrouping,
	type TokenView,
} from "../../../ipc/tokenUsage.js";
import { parseSince, parseUntil, type TokenSince } from "./tokens.js";
import { asksForHelp, END_OF_OPTIONS, optionShaped } from "../words.js";
import { signatureText } from "../../../model/commandLine.js";
import {
	PANE_DECLARATIONS,
	paneArgsProblem,
	wordsReadOnly,
	type PaneCommandName,
} from "../../../model/paneCommands.js";
import {
	CPU_PROFILE_DEFAULT_SECONDS,
	CPU_PROFILE_MAX_SECONDS,
} from "../../diagnostics/cpuProfile.js";

export type AgentWaitUntil = "idle" | "waiting" | "any";

/** What `devhub --tell link` can make a link to. */
export type LinkTargetKind =
	| "agent"
	| "workspace"
	| "file"
	| "task"
	| "escalation"
	| "orchestrator"
	| "session";

const LINK_TARGET_KINDS: readonly LinkTargetKind[] = [
	"agent",
	"workspace",
	"file",
	"task",
	"escalation",
	"orchestrator",
	"session",
];

/** The answer to one question of a request: `--q <question> --option <n>... --text <t>`. */
export interface AnswerPart {
	/** Its 1-based index in 'agent requests', its id, or its header. */
	readonly question: string;
	readonly options: readonly number[];
	readonly text?: string;
}

/** One `--meta KEY=VALUE`, checked (`checkMetaKey`, `checkMetaValue`). */
export interface AgentMetaPair {
	readonly key: string;
	readonly value: string;
}

/**
 * One `--attach PATH[=CAPTION]`: a picture on the machine the command runs
 * on, made absolute where it was typed and read there (`path`, until the
 * command sends it: `file`).
 */
export type TellAttachment =
	| { readonly kind: "path"; readonly path: string; readonly caption?: string }
	| {
			readonly kind: "file";
			readonly path: string;
			readonly base64: string;
			readonly caption?: string;
	  };

export type TellCommand =
	| { readonly verb: "help" }
	/**
	 * The /devhub skill's text, for an agent DevHub did not start; with
	 * `orchestrator`, the /devhub-orchestrator skill's instead.
	 */
	| {
			readonly verb: "skill";
			readonly orchestrator?: true;
			readonly config?: true;
			/** `--member`, `--terminal`, `--browser`: that on-demand skill beside /devhub. */
			readonly name?: "devhub-member" | "devhub-terminal" | "devhub-browser";
	  }
	/**
	 * `settings check [--file PATH [--as NAME] | --workspace W]`: what DevHub
	 * would make of its settings files, read as it reads them.
	 */
	| {
			readonly verb: "settings-check";
			readonly file?: string;
			/** Which settings file `file` is, by that file's name, when its own name does not say. */
			readonly as?: string;
			readonly workspace?: string;
	  }
	| { readonly verb: "workspace-list" }
	| {
			readonly verb: "workspace-open";
			/** An absolute path, expanded on the CLI's side against its cwd. */
			readonly path: string;
			/**
			 * The word as it was typed, when expanding it changed it: an open
			 * Workspace's id names that Workspace's folder on its own machine
			 * (an SSH Workspace's on its host), not a folder of that name here.
			 */
			readonly typed?: string;
			/** A branch to open a worktree of, made if it is not there yet. */
			readonly worktree?: string;
			/**
			 * `--worktree-name`: the worktree's folder beside the clone, taken
			 * exactly. Required from the orchestrator's side with `--worktree`.
			 */
			readonly worktreeName?: string;
	  }
	| {
			/**
			 * The window's Close Workspace, every question its sheets ask given
			 * as a flag (`tell/windowActs.ts`, `closeAsTheWindowDoes`).
			 */
			readonly verb: "workspace-close";
			readonly workspace: string;
			/** A worktree Workspace's folder: kept, or removed. */
			readonly worktree?: "keep" | "remove";
			/** Busy agents stop with it. */
			readonly agents?: "stop";
			/** Running terminals end with it. */
			readonly terminals?: "close";
			/** Unsaved editors' changes are thrown away. */
			readonly discardUnsaved: boolean;
	  }
	/** One Workspace with its Issue, pull request, review and CI facts. */
	| { readonly verb: "workspace-show"; readonly workspace: string }
	/** `workspace manage`: under the orchestrator's management. */
	| { readonly verb: "workspace-manage"; readonly workspace: string }
	| {
			readonly verb: "agent-list";
			readonly workspace?: string;
			/** Only the agents carrying every one of these (`--meta KEY=VALUE`). */
			readonly meta?: readonly AgentMetaPair[];
	  }
	/** The agent profiles, as the agent picker offers them. */
	| { readonly verb: "profile-list" }
	/** The Issue actions, as Assign Issue offers them. */
	| { readonly verb: "issue-actions" }
	| {
			/** The window's Rename…: a name, or `clear` back to DevHub's label. */
			readonly verb: "agent-rename";
			readonly agent: string;
			/** Absent: `--clear`. */
			readonly name?: string;
	  }
	| {
			/** An agent's own key/value pairs: list, set one, or unset one. */
			readonly verb: "agent-meta";
			readonly agent: string;
			readonly op: "list" | "set" | "unset";
			readonly key?: string;
			readonly value?: string;
	  }
	| {
			readonly verb: "agent-new";
			/** Absent: the workspace of the pane that asked (`DEVHUB_ORIGIN`). */
			readonly workspace?: string;
			readonly profile?: string;
			readonly name?: string;
			readonly prompt?: string;
			readonly meta?: readonly AgentMetaPair[];
			/** `--managed` / `--unmanaged`: required, refused when missing. */
			readonly managed?: boolean;
			/** `--task T`: bound to that task from the start. */
			readonly task?: number;
			/**
			 * `--primary` / `--secondary`, with `--task` only and required
			 * there: the task's primary member, or a secondary one.
			 */
			readonly role?: TaskRole;
			/** `--model`: the model over the profile's own (`model/agentModel.ts`). */
			readonly model?: string;
			/**
			 * `--branch` / `--worktree-name`: the worktree an agent the
			 * orchestrator's side starts in a clone's main checkout works in
			 * (both required there, refused elsewhere).
			 */
			readonly branch?: string;
			readonly worktreeName?: string;
	  }
	| {
			/** `agent manage`: under the orchestrator's management. */
			readonly verb: "agent-manage";
			readonly agent: string;
	  }
	| {
			readonly verb: "issue-assign";
			readonly url: string;
			/**
			 * `--repo`: the code repository's GitHub URL. Absent: `--task`'s
			 * repository, else the Issue's own (`tell/service.ts`).
			 */
			readonly repo?: string;
			/**
			 * `--workspace`: the open Workspace whose clone of the repository to
			 * work in, when there are several.
			 */
			readonly workspace?: string;
			/** Required unless `place` is `root` (then: the clone as it is). */
			readonly branch?: string;
			/**
			 * `--worktree-name`: the worktree's folder beside the clone, taken
			 * exactly. Required from the orchestrator's side (not with --root).
			 */
			readonly worktreeName?: string;
			/** `--root`: the clone itself; otherwise a worktree of `branch`. */
			readonly place: "worktree" | "root";
			readonly profile?: string;
			/** One of the configured Issue actions, by id, or `none`. Required unless --editor-only. */
			readonly action?: string;
			readonly prompt?: string;
			readonly editorOnly: boolean;
			readonly meta?: readonly AgentMetaPair[];
			/** `--managed` / `--unmanaged`: required unless --editor-only. */
			readonly managed?: boolean;
			/** The agent's name from the start, as `agent new --name`. */
			readonly name?: string;
			/**
			 * `--task T`: bound to that task. Absent: the open task linking the
			 * item, or a new one linked to it.
			 */
			readonly task?: number;
			/**
			 * `--primary` / `--secondary`, with `--task` only and required
			 * there: the task's primary member, or a secondary one.
			 */
			readonly role?: TaskRole;
			/**
			 * `--offline`: a failed fetch of `origin` is gone past, from the copy
			 * on disk. Absent: a failed fetch stops the assignment.
			 */
			readonly offline?: boolean;
			/** `--model`, as `agent new --model`. */
			readonly model?: string;
	  }
	| {
			readonly verb: "agent-read";
			readonly agent: string;
			readonly last?: number;
			readonly since?: string;
			/** Every entry whole, nothing clipped (a tool's output too). */
			readonly full?: boolean;
			/** One entry, by its id, whole; reads nothing else and moves no cursor. */
			readonly entry?: string;
	  }
	| {
			readonly verb: "agent-send";
			readonly agent: string;
			readonly text: string;
	  }
	| { readonly verb: "agent-interrupt"; readonly agent: string }
	/**
	 * Set, pause, resume or clear a GUI Agent's goal (`model/goal.ts`): `set`
	 * with the objective as `text` (which may be `-`) and an optional token
	 * budget.
	 */
	| {
			readonly verb: "agent-goal";
			readonly agent: string;
			readonly action: GoalRequest["action"];
			readonly text?: string;
			readonly budget?: number;
	  }
	/** Hand the group's floor over, during your own group turn (`docs/group-chat.md`). */
	| { readonly verb: "group-ask"; readonly handles: readonly string[] }
	/** A Workspace's group: its members, the round, the log. */
	| { readonly verb: "group-show"; readonly workspace?: string }
	| { readonly verb: "agent-requests"; readonly agent: string }
	| {
			/**
			 * The leader passes a managed member's question to the master, on
			 * the board (docs/orchestrator.md "DevHub's own kinds").
			 */
			readonly verb: "agent-forward";
			readonly agent: string;
			readonly request: string;
			readonly note?: string;
	  }
	| {
			readonly verb: "agent-answer";
			readonly agent: string;
			readonly request: string;
			/**
			 * One-based option numbers without `--q`: numbered across the
			 * request's questions in order (1…n for the usual single one).
			 */
			readonly options: readonly number[];
			/** Free text without `--q`, for a request with one question. */
			readonly text?: string;
			/**
			 * `--q <question> [--option <n>]... [--text <t>]`, once per question:
			 * the question by its index in 'agent requests' (1-based), its id or
			 * its header; its options numbered within it. Every question of the
			 * request is answered, in one call.
			 */
			readonly questions?: readonly AnswerPart[];
	  }
	| {
			readonly verb: "agent-wait";
			readonly agent: string;
			readonly until: AgentWaitUntil;
			readonly timeoutSeconds: number;
	  }
	| {
			/**
			 * `agent wait --any|--all [<a>...]`: several Agents at once. `any`
			 * answers the first with something the caller has not read
			 * (`TellMemory`); `all` answers once every one is in the state.
			 */
			readonly verb: "agent-wait-many";
			readonly mode: "any" | "all";
			/** Empty: every Agent but the caller (of `workspace`, when given). */
			readonly agents: readonly string[];
			readonly workspace?: string;
			readonly until: AgentWaitUntil;
			readonly timeoutSeconds: number;
	  }
	| { readonly verb: "agent-show"; readonly agent: string }
	/** The window's Stop Agent and Restart Session, without their sheets. */
	| { readonly verb: "agent-stop"; readonly agent: string }
	| {
			readonly verb: "agent-restart";
			readonly agent: string;
			/**
			 * `--profile`: a switch of profile — Restart Session from another
			 * profile of the agent's CLI, on the same session, the agent, its
			 * pane and its conversation kept. A closed agent of a task is
			 * resumed under it (`agent resume --profile`).
			 */
			readonly profile?: string;
	  }
	| {
			/** The earlier sessions the agent picker offers to resume. */
			readonly verb: "session-list";
			/**
			 * A Workspace as every `--workspace` names one, or a folder that is
			 * not open, by its path on the caller's machine (made absolute by
			 * the CLI).
			 */
			readonly workspace?: string;
			/** Every folder's, newest first (bounded by each CLI's listing). */
			readonly all?: true;
			readonly profile?: string;
			readonly limit: number;
			/** Only the sessions carrying every pair (`model/sessionMeta.ts`). */
			readonly meta?: readonly AgentMetaPair[];
	  }
	| {
			/**
			 * A session's own key/value pairs, kept once its agent is stopped or
			 * closed: list, set one, or unset one, as `agent meta` does.
			 */
			readonly verb: "session-meta";
			readonly session: string;
			readonly workspace?: string;
			readonly profile?: string;
			readonly op: "list" | "set" | "unset";
			readonly key?: string;
			readonly value?: string;
	  }
	| {
			/**
			 * One of them, gone on with in a new GUI Agent — or the latest agent
			 * of a task (`%12`), or a task's agent by its id or name
			 * (`model/tasks.ts`), on its latest session.
			 */
			readonly verb: "agent-resume";
			readonly session: string;
			/**
			 * The person's click in the window, not a command line: never
			 * refused for the run queue (their own act counts, and may go
			 * over the limit). No flag sets it.
			 */
			readonly byPerson?: true;
			/** Sent as its first message once it is back (`-`: stdin). */
			readonly prompt?: string;
			/**
			 * The person's pictures with the prompt (an instruction's: the
			 * loop resuming a member with it), sent as its image blocks. The
			 * loop's only: no flag sets it.
			 */
			readonly pictures?: readonly string[];
			/**
			 * Where it is looked up (and resumed): a Workspace, or a folder
			 * that is not open, by its path.
			 */
			readonly workspace?: string;
			readonly profile?: string;
			readonly name?: string;
			/**
			 * `--model`: the model it goes on on. Absent: the one it ran on
			 * (`session-meta.json`), else its profile's.
			 */
			readonly model?: string;
	  }
	/**
	 * `pane` and `term` (`model/paneCommands.ts`, `docs/decisions/layout.md`):
	 * the words after the noun, read by the same declarations the `:` line
	 * and key bindings read; `-read` for the lines that only read (`pane
	 * list`, `pane asks`, `term capture`, `term wait`).
	 */
	| {
			readonly verb: "pane" | "pane-read" | "term" | "term-read";
			readonly words: readonly string[];
			/** What a `-` in the words read from stdin (`term type|paste <p> -`). */
			readonly stdin?: string;
			/**
			 * The asking `devhub`'s controlling terminal: the pane whose PTY's
			 * terminal it is, is `self`.
			 */
			readonly tty?: string;
			/** Where the asking `devhub` ran: a new terminal's folder, unless `--cwd` says. */
			readonly cwd?: string;
	  }
	/**
	 * The workspace's browser (`docs/browser.md`): the words after `browser`,
	 * parsed by `main/browser/cliCommand.ts` (checked here, so a bad one is a
	 * usage error), what a `-` in them read from stdin, and where the command
	 * ran (its relative paths).
	 */
	| {
			readonly verb: "browser";
			readonly words: readonly string[];
			readonly stdin?: string;
			readonly cwd?: string;
			/** `run <file>`: the script's bytes, base64, by its path, read where the command ran. */
			readonly files?: Readonly<Record<string, string>>;
	  }
	| { readonly verb: "command-list" }
	/**
	 * Each CLI's plan limits, as the Sidebar has them: never a read of its
	 * own. `--json` after the verb, as well as before it.
	 */
	| { readonly verb: "usage"; readonly json?: true }
	/**
	 * DevHub's secret store (`main/secrets/secretStore.ts`), by reference
	 * (`devhub://<namespace>/<name>`, `ref`): `set` reads the value from what
	 * is piped in (`value`, filled by `request.ts`), never from the command
	 * line; `list` names what is stored (of one namespace, or all); `refs`
	 * names every reference the settings make, with where; `migrate` moves
	 * the store and the settings of before references to them. None prints
	 * a value.
	 */
	| {
			readonly verb: "secrets-set";
			readonly ref: string;
			readonly value?: string;
	  }
	| { readonly verb: "secrets-list"; readonly namespace?: string }
	| { readonly verb: "secrets-delete"; readonly ref: string }
	| { readonly verb: "secrets-refs" }
	| { readonly verb: "secrets-migrate" }
	/**
	 * DevHub's login entries (`main/secrets/logins.ts`): the record (origins,
	 * user id, hints) and, for `add` and `edit --password`, the password,
	 * read from what is piped in (`value`, filled by `request.ts`) into the
	 * store at `ref`. None prints a password.
	 */
	| {
			readonly verb: "secrets-logins-add";
			readonly ref: string;
			readonly origins: readonly string[];
			readonly user: string;
			readonly hints: readonly string[];
			readonly value?: string;
	  }
	| {
			readonly verb: "secrets-logins-edit";
			readonly ref: string;
			readonly origins?: readonly string[];
			readonly user?: string;
			readonly hints?: readonly string[];
			/** The password is replaced by what is piped in. */
			readonly password: boolean;
			readonly value?: string;
	  }
	| { readonly verb: "secrets-logins-remove"; readonly ref: string }
	| { readonly verb: "secrets-logins-list"; readonly origin?: string }
	/**
	 * The person's approval of an Agent's fill from a terminal, followed by
	 * Touch ID (`main/secrets/credentials.ts`); with no request, the ones
	 * waiting.
	 */
	| {
			readonly verb: "secrets-approve";
			readonly request?: string;
			readonly user?: string;
	  }
	/** The log of fills and programs given secrets (`credentials-audit.jsonl`). */
	| { readonly verb: "secrets-log" }
	/**
	 * A program run with secrets of `[secrets] for_agents`
	 * (`main/secrets/exec.ts`): each `--env VAR=<reference>` as a variable,
	 * `--stdin <reference>` on its stdin, never in its argv. Approved by the
	 * person each time; an Agent needs `secrets_for_programs` to ask.
	 */
	| {
			readonly verb: "secrets-exec";
			readonly env: readonly { readonly name: string; readonly ref: string }[];
			readonly stdin?: string;
			readonly argv: readonly string[];
			/** Where the asking `devhub` ran: the program's directory. */
			readonly cwd?: string;
	  }
	/**
	 * ssh's askpass (`SSH_ASKPASS`, `main/secrets/ssh/sshSecrets.ts`): the
	 * prompt ssh asked, answered with the password or passphrase on stdout
	 * (ssh's pipe) or refused. `own`: DevHub's own ssh, proven by the token
	 * piped in (`token`), for the Workspace `host`.
	 */
	| {
			readonly verb: "secrets-askpass";
			readonly prompt: string;
			readonly own: boolean;
			readonly host?: string;
			readonly token?: string;
	  }
	/**
	 * An Agent's grants (`model/browserAccess.ts`): the browser's and the
	 * others, said, or each named one checked (`on`) or unchecked (`off`).
	 * The person's.
	 */
	| {
			readonly verb: "agent-access";
			readonly agent: string;
			readonly set: readonly {
				readonly grant: AgentGrant;
				readonly on: boolean;
			}[];
	  }
	/**
	 * A Workspace's terminal access (`model/terminalModes.ts`): said, or
	 * set to `off`, `text` or `full`. The person's.
	 */
	| {
			readonly verb: "terminal-access";
			readonly access?: TerminalAccess;
			readonly workspace?: string;
	  }
	/**
	 * Extensions (`docs/editor-extensions.md`, "Packaging, versions,
	 * updates"): `list` the configured and bundled ones, `update` asks GitHub
	 * for newer tags (the settings' `version` stays the person's to change),
	 * `forget` lets the lock go of one (its approval and pinned bytes).
	 */
	| { readonly verb: "extensions-list" }
	| { readonly verb: "extensions-update" }
	| { readonly verb: "extensions-forget"; readonly repository: string }
	/**
	 * The last keys and where each went (`model/keyTrace.ts`): the page's,
	 * the pty host's and main's rings, merged — for the moment keys stop
	 * reaching a terminal.
	 */
	| { readonly verb: "debug-keys" }
	/**
	 * The slowest recent interactions and where their time went
	 * (`model/perfRecord.ts`): the window's and main's rings — for the moment
	 * DevHub felt slow.
	 */
	| { readonly verb: "perf" }
	/** Main's CPU profile for `seconds` (`diagnostics/cpuProfile.ts`), its path said. */
	| { readonly verb: "debug-cpu-profile"; readonly seconds: number }
	/**
	 * Who used how many tokens (`tokens.ts`): `usage` with `--by`, `--since`,
	 * `--until`, `--cache` or `--tokens`.
	 */
	| {
			readonly verb: "usage-tokens";
			readonly by: TokenGrouping;
			readonly since: TokenSince;
			readonly until?: number;
			readonly cache: TokenView;
			readonly json?: true;
	  }
	| { readonly verb: "run"; readonly command: string }
	| { readonly verb: "focus"; readonly target: string }
	/**
	 * The canonical `devhub:` link to a place (`model/devhubLink.ts`), checked
	 * against what is open. `target` is the agent, workspace, task id, escalation id or
	 * session; for `file`, the absolute path (made so on the CLI's side).
	 */
	| {
			readonly verb: "link";
			readonly kind: LinkTargetKind;
			readonly target?: string;
			readonly line?: number;
			readonly column?: number;
	  }
	| { readonly verb: "notify"; readonly text: string }
	// --- the Orchestrator row (`docs/orchestrator.md`) ----------------------
	| {
			/** `escalation edit ID --agent A`: another of the task's agents to contact. */
			readonly verb: "escalation-edit";
			readonly id: number;
			/** `--agent`: the task's agent to contact. */
			readonly agent?: string;
			/** `--title`, `--body`: the raiser's draft amended (`WordsChanges`). */
			readonly title?: string;
			readonly body?: string;
			/** `--attach` (with `--body`): pictures, each placed in the new body by its file name. */
			readonly attachments?: readonly TellAttachment[];
			/**
			 * `--no-visual-appropriate`: no screenshot or diagram of any kind
			 * could help explain it (`model/escalationVisuals.ts`); recorded.
			 */
			readonly noVisualAppropriate?: true;
	  }
	| {
			/**
			 * `trouble new --title T --body - (--task T | --no-task) [--blocking]`
			 * (`docs/orchestrator.md`, "困りごと"): DevHub is wrong — no
			 * draft, no screening. Separate unless `--blocking`. Every
			 * argument given: nothing is filled from the caller's context.
			 */
			readonly verb: "trouble-new";
			readonly title: string;
			readonly body: string;
			readonly blocking: boolean;
			/** The task it came from (`--task T`); absent: `--no-task`, about no task. */
			readonly task?: number;
	  }
	| {
			/** `trouble list [--task T]`: the open troubles, a line each. */
			readonly verb: "trouble-list";
			readonly task?: number;
	  }
	| {
			/** `trouble show N`: one open trouble, whole. */
			readonly verb: "trouble-show";
			readonly id: number;
	  }
	| {
			/** `trouble separate N [--reason R]`: a blocking report moved to a task of its own. */
			readonly verb: "trouble-separate";
			readonly id: number;
			readonly reason?: string;
	  }
	| {
			/**
			 * `trouble resolve N --reason R` / `trouble pass N --reason R`: the
			 * leader's review of an agent's report — settled without the master
			 * (closed, the task told why), or raised to the master.
			 */
			readonly verb: "trouble-resolve" | "trouble-pass";
			readonly id: number;
			readonly reason: string;
	  }
	| {
			/** `memory show`: the leader's memory, a numbered line each (`model/leaderMemory.ts`). */
			readonly verb: "memory-show";
	  }
	| {
			/** `memory edit N --text T`: line N of the leader's memory rewritten. */
			readonly verb: "memory-edit";
			readonly line: number;
			readonly text: string;
	  }
	| {
			/** `memory forget N`: line N of the leader's memory gone. */
			readonly verb: "memory-forget";
			readonly line: number;
	  }
	| {
			/** `trouble edit N [--title T] [--body -]`: an open report's words revised, by anyone. */
			readonly verb: "trouble-edit";
			readonly id: number;
			readonly title?: string;
			readonly body?: string;
	  }
	| {
			/**
			 * An escalation (`docs/orchestrator.md`, "Raising one: a draft"): a
			 * title, a body, buttons, attachments and links — the leader
			 * screens a member's. What it carries names its kind
			 * (`askedKind`): `--step` an approval, `--event` a mute, neither a
			 * plain question.
			 */
			readonly verb: "escalation-new";
			/** What it is, by what it carries (`askedKind`). */
			readonly kind: AskedKind;
			/** `--step S`: the workflow step an approval approves. */
			readonly step?: string;
			/** `--option TEXT`…: a plain question's buttons. */
			readonly options?: readonly string[];
			/** `--event E [--pr URL]`: what a suppress_event mutes. */
			readonly suppress?: { readonly event: string; readonly pr?: string };
			readonly task: number;
			readonly title: string;
			readonly body: string;
			readonly links: readonly string[];
			/** `--link URL=LABEL`: what each link is, in a line, by its URL as given. */
			readonly linkLabels?: Readonly<Record<string, string>>;
			/** `--attach`: pictures, each placed in the body by its file name. */
			readonly attachments?: readonly TellAttachment[];
			/** `--agent`: the task's agent the report is from, and the answer for. */
			readonly agent?: string;
			/**
			 * `--no-visual-appropriate`: no screenshot or diagram of any kind
			 * could help explain it (`model/escalationVisuals.ts`); recorded.
			 */
			readonly noVisualAppropriate?: true;
	  }
	| {
			/**
			 * A named wrong turn (`model/decoys.ts`): answered with guidance,
			 * nothing carried out.
			 */
			readonly verb: "decoy";
			readonly name: DecoyName;
			readonly values?: Readonly<Record<string, string>>;
	  }
	| {
			/**
			 * The leader's proxy turn's verdict on a member's escalation
			 * (`docs/orchestrator.md`, "Screening: the screener, then the leader"):
			 * answered by the leader for the master (`--text`: its words for the
			 * member), or released as written.
			 */
			readonly verb: "escalation-screen";
			readonly id: number;
			readonly verdict: "release" | "answer";
			readonly reason: string;
			/** `answer --text T`: the leader's words for the task's member. */
			readonly text?: string;
	  }
	| {
			readonly verb: "escalation-show";
			readonly id: number;
			readonly body?: true;
	  }
	| {
			/** A withdrawn escalation raised again as it was (`escalation reraise`). */
			readonly verb: "escalation-reraise";
			readonly id: number;
	  }
	| {
			readonly verb: "escalation-list";
			readonly state?: "draft" | "screening" | "open";
			readonly task?: number;
			/** `--kind approval`: of that kind. */
			readonly kind?: EscalationKind;
			/** `--cause gate.check`: raised in that kind of delivery (every state). */
			readonly cause?: string;
	  }
	| {
			/** The question no longer stands: taken back, with why. */
			readonly verb: "escalation-withdraw";
			readonly id: number;
			readonly note?: string;
	  }
	// --- tasks (`model/tasks.ts`) -------------------------------------------
	| {
			readonly verb: "task-new";
			readonly title: string;
			/** `--issue URL`: its controlling Issue, given now or never. */
			readonly issue?: string;
			/** `--after A,B`: it comes after these nodes. */
			readonly after?: readonly NodeRef[];
			/** `--before C`: these come after it. */
			readonly before?: readonly NodeRef[];
			/** `--deadline`: ms since the epoch. */
			readonly deadline?: number;
			readonly estimate?: string;
			readonly scope?: readonly string[];
			/** `--priority V` / `--priority-before T` / `--priority-after T`: its priority. */
			readonly priority?: PriorityPlace;
			/** `--ephemeral`: a custom timer's scratch task (`Task.ephemeral`). */
			readonly ephemeral?: true;
	  }
	| {
			readonly verb: "task-edit";
			readonly id: number;
			readonly title?: string;
			readonly estimate?: string;
			/** Replaces the scope (`--no-scope`: `[]`). */
			readonly scope?: readonly string[];
	  }
	| {
			/** Its own deadline (`--clear`: taken away). */
			readonly verb: "task-deadline";
			readonly id: number;
			readonly at?: number;
	  }
	| {
			/** `task after T A,B`: T after them; `before`: they after T. */
			readonly verb: "task-after" | "task-before";
			readonly id: number;
			readonly refs: readonly NodeRef[];
			readonly remove?: true;
	  }
	| {
			/**
			 * `task deps set T=A,B T2= …`: each named task's whole set of tasks
			 * it comes after, replaced as one change (its gates untouched).
			 */
			readonly verb: "task-deps-set";
			readonly sets: readonly {
				readonly id: number;
				readonly after: readonly number[];
			}[];
	  }
	| { readonly verb: "task-plan" }
	| {
			readonly verb: "task-gate-new";
			readonly before: readonly NodeRef[];
			readonly after?: readonly NodeRef[];
			readonly until: readonly GateCondition[];
			/** `--by`, as given (`agent=` is resolved by the service). */
			readonly by?: string;
			readonly note?: string;
			readonly expectMs?: number;
			readonly expectAt?: number;
	  }
	| {
			readonly verb: "task-gate-pass";
			readonly id: number;
			readonly note?: string;
	  }
	| {
			/** Every open task, in descending priority. */
			readonly verb: "task-priority";
			readonly order: readonly number[];
	  }
	| {
			/** `orchestrator forks stop <fork-N>`: a running leader turn stopped. */
			readonly verb: "orchestrator-forks-stop";
			readonly key: string;
	  }
	| {
			/** Checked, and not met yet: what was checked. */
			readonly verb: "task-gate-wait";
			readonly id: number;
			readonly note: string;
	  }
	| {
			readonly verb: "task-gate-edit";
			readonly id: number;
			/** `--until`, given whole: the gate's new conditions (any of). */
			readonly until?: readonly GateCondition[];
			readonly by?: string;
			readonly note?: string;
			readonly expectMs?: number;
			readonly expectAt?: number;
	  }
	| { readonly verb: "task-gate-remove"; readonly id: number }
	| {
			/** `task link T <url>`: a pull request of T's work, on its record. */
			readonly verb: "task-link";
			readonly id: number;
			readonly url: string;
	  }
	| {
			/** `task unlink T <url>`: a pull request taken off T's record. */
			readonly verb: "task-unlink";
			readonly id: number;
			readonly url: string;
	  }
	| {
			readonly verb: "task-bind";
			readonly id: number;
			readonly agents: readonly string[];
			/** `--primary` (one agent) or `--secondary`: required. */
			readonly role: TaskRole;
	  }
	| {
			/** `task primary T <agent>`: one of T's agents made its primary member. */
			readonly verb: "task-primary";
			readonly id: number;
			readonly agent: string;
	  }
	| {
			readonly verb: "task-unbind";
			readonly id: number;
			readonly agent: string;
	  }
	| {
			/**
			 * The work is declared done (`docs/orchestrator.md`, "Completion"):
			 * the task's `done` escalation, its report the body.
			 */
			readonly verb: "task-done";
			readonly id: number;
			/** `--agent`: the task's agent it is from and the answer is for. */
			readonly agent?: string;
			readonly title?: string;
			readonly body: string;
			readonly links: readonly string[];
			readonly linkLabels?: Readonly<Record<string, string>>;
			readonly attachments?: readonly TellAttachment[];
			/**
			 * `--no-visual-appropriate`: no screenshot or diagram of any kind
			 * could help explain it (`model/escalationVisuals.ts`); recorded.
			 */
			readonly noVisualAppropriate?: true;
	  }
	| { readonly verb: "task-drop"; readonly id: number }
	| {
			readonly verb: "task-cleanup";
			readonly id: number;
			readonly discard: boolean;
	  }
	| { readonly verb: "task-show"; readonly id: number }
	| {
			readonly verb: "task-workflow-enter";
			readonly id: number;
			readonly state?: string;
			readonly project?: string;
	  }
	| { readonly verb: "task-list" }
	/** The lanes. */
	| { readonly verb: "board" }
	/** One subject's whole state now: a task, an item (URL, `owner/repo#N`) or an agent. */
	| { readonly verb: "status"; readonly ref: string }
	| {
			readonly verb: "orchestrator-start";
			/** Required: the folder it runs in (the window reads orchestrator.root). */
			readonly root?: string;
			/** Sent in place of the init event's message. */
			readonly prompt?: string;
	  }
	| { readonly verb: "orchestrator-status" }
	| { readonly verb: "orchestrator-stop" }
	| { readonly verb: "orchestrator-restart" }
	/** Off (pause) or full (resume): `orchestrator mode` with a name. */
	| { readonly verb: "orchestrator-pause" }
	| { readonly verb: "orchestrator-resume" }
	/** The mode (full, saving, off), or choose one. */
	| {
			readonly verb: "orchestrator-mode";
			readonly mode?: "full" | "saving" | "off";
	  }
	/** 「一括再確認」: every escalation an agent raised re-checked, and the plan reviewed. */
	| { readonly verb: "orchestrator-recheck" }
	/** The forks: waiting, running, the last few that ended. */
	| { readonly verb: "orchestrator-forks"; readonly json?: true }
	/** Drop waiting deliveries (or a failed one held): `forks drop`. */
	| {
			readonly verb: "orchestrator-forks-drop";
			/** One by its key; absent with `allWaiting`. */
			readonly key?: string;
			/** The person's own words too, for this one. */
			readonly words?: true;
			readonly allWaiting?: true;
	  }
	/** The recent events: delivered, filtered, dropped-stale, dropped. */
	| {
			readonly verb: "orchestrator-events";
			readonly last: number;
			/** `--json` after the verb, as well as before it. */
			readonly json?: true;
	  }
	/** A `custom.NAME` event: at once, or kept until on; filtered: refused. */
	| {
			readonly verb: "orchestrator-emit";
			readonly type: string;
			readonly text: string;
	  }
	| { readonly verb: "orchestrator-timer-list" };

export type TellVerb = TellCommand["verb"];

/** The longest `agent wait` there is: a request stays open no longer. */
export const MAX_WAIT_SECONDS = 600;
export const DEFAULT_WAIT_SECONDS = 300;
export const DEFAULT_SESSIONS_LIMIT = 20;
export const MAX_SESSIONS_LIMIT = 200;

/**
 * `pane` and `term` in `--help`: from their declarations, the same the `:`
 * line's `:pane --help` shows, without the `--workspace` every line takes.
 */
const PANE_USAGE = [
	"pane / term (自分のワークスペースのターミナル: そのペインとタブ、その中で動くもの。どの行も",
	"             --workspace <w> を取る。ペインは id (r…、pane list の)、focused、self、または",
	"             場所: left、bottom-right、whole、… タブ 2 なら t2/right)",
	...PANE_DECLARATIONS.flatMap((declaration) =>
		(declaration.signatures ?? []).map((signature) =>
			helpEntry(
				`  ${signatureText(declaration, {
					...signature,
					flags: (signature.flags ?? []).filter(
						(flag) => flag.name !== "workspace",
					),
				}).replace(/^:/u, "")}`,
				signature.title ?? declaration.title ?? "",
			),
		),
	),
].join("\n");

/**
 * How every verb takes text (statiolake/project-items#350), said once —
 * in `--help` and in each refusal of text given another way: always as a
 * named flag's value, never as positional words; a flag of a text that
 * may be long (`STDIN_TEXT_FIELDS`) reads it from stdin with `-`. The
 * words an agent is told are `--text` wherever they go (`agent send`,
 * `agent answer`, `escalation screen … answer`, `notify`, `orchestrator
 * emit`).
 */
export const TEXT_RULE =
	"文はどのコマンドでもフラグの値で渡す (位置引数では渡さない)。相手に伝える言葉は --text、題は --title、本文は --body、始めのメッセージは --prompt、理由は --reason、記録は --note。空白を含むならクォートし、長い文は - で標準入力から読む (1 コマンドに 1 つ)";

const TROUBLE_LIST_HELP = `開いている困りごとを 1 行ずつ (${TROUBLE_IS}。マスターへの問いは escalation list)`;
const ESCALATION_LIST_HELP = `未処理のエスカレーション (${ESCALATION_IS}。困りごとは trouble list)`;

export const TELL_USAGE = `devhub --tell — 動いている DevHub に、ウィンドウでできることを頼む。

usage: devhub --tell [--json] [--as <name>] <subcommand> [arguments]

${helpEntry("  --json", "答えをテキストではなく JSON で出す (スクリプトとエージェント向け)")}
${helpEntry("  --as <name>", 'DevHub が起動していない呼び出し元 (Claude Desktop、スクリプト) の名前。agent wait --any で何を読んだかと、「devhub CLI で <name> が回答」の回答者はこの名前で記録する。付けなければそうした呼び出し元はすべて 1 つの "external"。DevHub の中では断る (呼び出し元はそのエージェント)')}
${helpEntry("  --help, -h", "この説明 (-- より前ならどこに置いてもよい)")}
${helpEntry("  --<flag> <文>|-", TEXT_RULE)}
${helpEntry("  --", "これより後の語はすべて位置引数として読む (- で始まる語など)。これより前で、どのコマンドも取らないオプションは位置引数として読まずに断る")}

${helpEntry("  skill", "この DevHub の devhub コマンドの /devhub スキル (SKILL.md)。DevHub が起動していないエージェント (Claude Desktop、ほかのツール) はこれで CLI を学べる")}
${helpEntry("  skill --orchestrator", "DevHub がリーダーにだけ渡す /devhub-orchestrator スキル (SKILL.md): チームのスキル (領域の知識だけ) の書き方 (DevHub が起動していないリーダー向け)")}
${helpEntry("  skill --config", "/devhub-config スキル (SKILL.md): settings.toml のすべてのキー、名前で断るキー、編集の確かめ方")}
${helpEntry("  skill --member | --terminal | --browser", "/devhub の隣の、必要なときに読むスキル: メンバーの仕事 (エスカレーション、完了の報告)、自分のターミナルのペイン (pane、term)、DevHub のブラウザ")}
${helpEntry("  settings check [--file PATH [--as NAME] | --workspace W]", "DevHub の settings.toml と、その隣の設定ツリーのファイル (と W 自身のツリーのファイル) を DevHub と同じに読む。PATH だけなら、DevHub のマシンでそのファイルを、名前か NAME の示すファイル (例: --as settings.toml) として読む。OK か、断られるもの (コード、キー、行) と取り込まれないものを言う。断られる・取り込まれないものがあれば 0 以外で終わる")}

何かを始めたり作ったりするコマンドは、選ぶことをすべて引数で受け取る。必須のフラグには
既定がないので、結果はマスターの設定や一覧の先頭に左右されない。値は profile list と
issue actions で見る。足りない呼び出しは何も変えず、足りないフラグとその値を言う。

workspaces
${helpEntry("  workspace list", '開いているワークスペースの一覧: id、名前、パス、マシン、ブランチ、worktree、Issue、pull request、未解決のレビューの会話、CI (--json: 行のツールチップの事実を "github" の下に (分からなければ null) と fetchedAt)')}
${helpEntry("  workspace show <w>", "1 つのワークスペースの詳細: ブランチ、worktree、Issue (番号、題、状態、url、Projects のレーン)、pull request (draft、レビューの判定)、未解決の会話、CI の件数、いつの時点か")}
${helpEntry(
	"  workspace open <path> [--worktree <branch> [--worktree-name <folder>]]",
	"フォルダをワークスペースとして開く (Cmd+Q f)。--worktree なら、<path> のクローンの <branch> の worktree を (なければ作って) 開く。どこにもないブランチは origin の既定から始める。Issue を示すブランチ (feature/123-x) は Issue のフォルダ <repo>_123 に、示さないブランチ (investigate-api-500s: まだ Issue のない作業) は <repo>_<branch> に置く。--worktree-name はクローンの隣のフォルダ <folder> にそのまま置き、リーダーの側 (リーダー、fork、管理下のエージェント) からは必須 (そこでは何も導かない)。--worktree なしなら <path> そのもの。ここでは設定を読まない。開いているワークスペースの id を <path> に渡すと、そのマシン上のフォルダ (SSH ワークスペースならホスト上、git もそこで動く)",
)}
${helpEntry("  workspace manage <w>", "ワークスペースを Orchestrator の管理下に置く (Sidebar で Orchestrator 行の下に出る)。リーダーが作業のために開くフォルダと、エージェントを管理下に置いたフォルダは、もう管理下")}
${helpEntry(
	`  workspace close <w> [--worktree keep|remove] [--agents stop]
                      [--terminals close] [--discard-unsaved]`,
	"ウィンドウと同じにワークスペースを閉じる。シートが聞くことはそれぞれフラグで、当てはまるときは必須: worktree のワークスペースなら --worktree (remove はフォルダを消す)、動いているエージェントがあれば --agents stop、動いているターミナルがあれば --terminals close、保存していないエディタがあれば --discard-unsaved (名前を出す)。足りなければ何も閉じず、要るものを並べる。Scratch、リーダーのもの、自分のワークスペースは閉じられない。選択中なら、手で閉じたときと同じく次の行を選ぶ。ほかは何も動かない",
)}

agents
${helpEntry("  profile list", "エージェントのプロファイルを、エージェントの選択と同じに: id、名前、種類、GUI か TUI か (種類で決まる: custom だけが TUI)、ここで始められるか (と、なぜ無理か)。その下にプランの残り (usage が最後に読んだ、窓ごとの割合とリセット) といまセッションを始められない理由、いまメンバーを動かせるか (と、なぜ無理か: bare、GUI なし、上限)、説明 (得手不得手)。リーダーの側は、始めるたびにこの 2 つでメンバーのプロファイルを選ぶ")}
${helpEntry(
	"  agent list [--workspace <w>] [--meta KEY=VALUE]...",
	"エージェントの一覧: id、名前、種類、状態 (とその長さ)、未読の項目、開いている依頼、コンテキスト、活動、メタデータ。--json は各エージェントの agent show の全体を state に持つ。--meta は与えたすべての組を持つエージェントだけ残す",
)}
${helpEntry("  agent show <a>", "1 体の詳細: 種類、プロファイル、モデル、ワークスペース、状態といつからか、番、最後の活動、開いている質問と許可の確認、未読の項目と cursor、コンテキストの使用量、プロンプトのキャッシュ、止まった・壊れた理由、管理下か、不変条件に対してどうか (タスクと、それかタスクが満たさない条項)。状態の全体は status <a>")}
${helpEntry(
	`  agent new --workspace <w> --profile <p> --managed|--unmanaged
            [--name <n>] [--prompt <text>|-] [--meta KEY=VALUE]...
            [--task <t> --primary|--secondary]
            [--model haiku|sonnet|opus|<id>]
            [--branch <b> --worktree-name <folder>]`,
	"エージェントを始め (Cmd+Q c)、--prompt があれば起動後に伝える (なければ待機)。--managed は Orchestrator の管理下に置き (状態をリーダーが整える)、--unmanaged は外す (ウィンドウの New Agent と同じ)。--unmanaged はマスター自身のターミナルからだけ: リーダーの側 (リーダー、fork、管理下のエージェント) からは管理下になり --unmanaged は断る。GUI か TUI かは選ばない: DevHub がプロファイルの種類で決め、GUI のある種類は GUI で始める (custom だけが TUI)。リーダーの側では GUI のないプロファイル (custom) は断る (issue assign と DevHub の待ちの開始も同じ。agent resume は GUI で続ける)。--task は最初からそのタスクに付け、--managed を取る (--unmanaged --task は断る: タスクのエージェントは Orchestrator のもの)。--task には --primary か --secondary が必須: --primary は主担当 (イベントとマスターの言葉が届く。前の主担当は副担当として残る)、--secondary は横に付ける (副担当: 並行の検証役など)。--profile はいつも指定する: リーダーの側 (agent new、issue assign) は、得手不得手とプランの残り (profile list) で毎回選ぶ。bare・GUI なし・いま上限のものは断り、指定なしも断って、いまメンバーを動かせるプロファイルを示す。リーダーの側からは、Issue をリンクするタスクはここで断る (issue assign <url> --task T --name <n> を使う: メンバーを付けて worktree を作る)。--name は必須。クローンのメインのチェックアウトを --workspace にすると、クローンの隣の --worktree-name のフォルダの --branch の worktree に置き換える (そこでは両方必須、ほかのワークスペースでは断る。DevHub は名前を決めない)。マスターはメインのチェックアウトにも両方を付けられる。<w> は開いていないフォルダのパスでもよい: クローンのメインのチェックアウトなら同じく --branch と --worktree-name を取り (クローンではなく worktree を作って開く)、ほかのフォルダはワークスペースとして選択もフォーカスもせずに開いて、そこで始める。答えは何を開いたかを言う。フォルダの信頼はいつもどおり始めるときにマスターに聞く。--model はプロファイルの引数の --model に代えてそのモデルで動かす (Claude のプロファイルだけ。別名か完全な id をそのまま渡す)。再起動・再開をまたいで残り、agent list に出る",
)}
${helpEntry("  agent manage <a>", "エージェントを Orchestrator の管理下に置く (再起動・再開をまたいで残る。agent list、agent show、行に出る)。GUI エージェントだけ: ターミナルは断る")}
${helpEntry(
	`  agent rename <a> <name>
  agent rename <a> --clear`,
	"行のメニューの Rename...: Sidebar、ペイン、再開の一覧に出る名前 (--clear: DevHub の表示名に戻す)",
)}
${helpEntry(
	`  agent meta <a>
  agent meta <a> set <key> <value>
  agent meta <a> unset <key>`,
	"エージェント自身の KEY=VALUE のメタデータ (自分のものもほかのものも: role=reviewer、parent=<id>、…)。再起動をまたいで残り、行のツールチップに出る。キーは英字 1 つに [A-Za-z0-9_.-] が 31 個まで、値は 256 文字までの 1 行",
)}
${helpEntry(
	"  agent read <a> [--last <n>] [--since <cursor>] [--full]",
	"GUI エージェントの記録をテキストで。--since に渡す cursor を出す。長い項目は 2,000 文字で切り (ツールの出力は省く)、そう言って長さと全体を読む --entry を添える。--full は何も切らない (--json: 全文。それ以外は truncated と length)",
)}
${helpEntry("  agent read <a> --entry <id>", "1 つの項目の全体。cursor は動かさない (agent wait --any の未読は変わらない)")}
${helpEntry("  agent send <a> --text <t>|-", "エージェントに話す。忙しい間はコンポーザーと同じに並べる")}
${helpEntry("  agent interrupt <a>", "エージェントのいまの番を止める")}
${helpEntry(
	`  agent goal <a> --text <t>|- [--budget <n>]
  agent goal <a> pause|resume|clear`,
	"GUI エージェントの目標 (コンポーザーの /goal と同じ): 決めると達成までエージェントが自分で続ける。番の最中でもすぐ伝わる。--budget はトークンの上限、pause・resume・--budget は Codex のみ",
)}
${helpEntry("  agent requests <a>", "エージェントが待っている質問と許可の確認を、id と番号つきの選択肢で")}
${helpEntry(
	"  agent answer <a> <request> [--option <n>]... [--text <t>]",
	"AskUserQuestion 型の質問に答える。許可の確認は、DevHub が上げたエスカレーションへのマスターの答えをリーダーが渡す (--option を 1 つ、理由を取る選択肢には --text)",
)}
${helpEntry(
	`  agent answer <a> <request> --q <question> [--option <n>]... [--text <t>]
                           [--q <question> ...]...`,
	"複数の質問のある依頼に 1 回で答える: --q で各質問を指し (agent requests の番号、id、見出し)、その選択肢 (質問ごとの番号。multi-select なら複数) と自分の言葉 (--text、Other を取るとき) を続ける。すべての質問に答える",
)}
${helpEntry(
	"  agent forward <a> <request> [--note <why>]",
	"リーダーが管理下のメンバーの質問を、そのタスクのエスカレーションとしてマスターに上げる (マスターにしか決められないことだけ)。答えはリーダーに戻り、リーダーが質問に答える",
)}
${helpEntry(
	"  agent wait <a> [--until idle|waiting|any] [--timeout <seconds>]",
	"エージェントが待機・誰か待ち・そのどちらか (既定: any) になったら戻る",
)}
${helpEntry(
	"  agent wait --any [<a>...] [--workspace <w>] [--until ...] [--timeout ...]",
	"GUI エージェントのどれかに知らせが出たらすぐ戻る: 未読の項目を持って待機しているか、まだ見ていない依頼がある。どれが、なぜかと、読み始める --since を出す。<a> なしなら自分以外のすべての GUI エージェント。未読は agent read (依頼なら agent requests) まで知らせのままなので、2 回の待ちの間のものも逃さない",
)}
${helpEntry(
	"  agent wait --all [<a>...] [--workspace <w>] [--until ...] [--timeout ...]",
	"すべてがその状態になったら戻る",
)}
${helpEntry("  agent stop <a>", "行と同じに Stop Agent。ウィンドウの確認は聞かない (これが答え): 忙しいエージェントの番も止まり、ターミナルはエディタに移る")}
${helpEntry(
	"  agent restart <a> [--profile <p>]",
	"行のメニューと同じに Restart Session (エージェントは自分を止めたり再起動したりできない)。--profile なしは同じプロファイルのまま。--profile は同じ CLI の別のプロファイルに切り替える (profile list): 同じセッションを <p> で続け、エージェントとペインは残る。CLI は <p> の環境変数・シークレット・アカウントで起動し直し、モデルは <p> のもの (<p> の --model、なければ既定) で、前に --model で選んだモデルは引き継がない。答えは会話を引き継いだか (引き継げない CLI ではそう言う) とモデルを言う。忙しければ agent stop と同じく番も止まる。別の CLI のプロファイルは断る (それは新しいエージェント)。止めたタスクのエージェントは <p> と <p> のモデルで再開する (agent resume)",
)}
${helpEntry(
	`  session list [--workspace <w> | --all] [--profile <p>]
           [--limit <n>] [--meta KEY=VALUE]...`,
	"再開できる以前の Claude/Codex のセッションを、エージェントの選択と同じに: id、プロファイル、いつ、題かエージェント名、ブランチか worktree、再開するフォルダとそれを開いているワークスペース、いま動かしているエージェント、動かしたエージェントのメタデータ (停止・終了後も残る) (既定: 自分のワークスペース、20 件)。<w> は開いていないフォルダのパスでもよい (下の <w>)。--all: このマシンのすべてのフォルダのものを新しい順に (各 CLI の最新 50 件を読む)。--meta は与えたすべての組を持つセッションだけ残す",
)}
${helpEntry(
	`  session meta <session> [--workspace <w>] [--profile <p>]
               [set <key> <value> | unset <key>]`,
	"止まったセッションのメタデータ (agent meta と同じキーと値)。エージェントが動かしているセッションは、そのエージェントのもの。最近変えた 500 セッションまで、それぞれ 180 日残る",
)}
${helpEntry(
	`  agent resume <session> [--workspace <w>] [--profile <p>]
               [--name <n>] [--prompt <text>|-] [--model <m>]
  agent resume %<t>|<agent> [--profile <p>] [--prompt <text>|-] [--model <m>]
               [--workspace <clone>]`,
	"タスク (%12) に付いた最新のエージェント、またはタスクの止まったエージェントを id か名前で、最新のセッション・そのフォルダ (SSH ホストでも)・名前・メタデータ・管理のまま戻し、またタスクに付ける。--prompt は最初のメッセージ。--profile: 動いていたものではなくそのプロファイルで、そのプロファイルのモデル (その --model、なければ既定) で続ける。セッションが動いていたモデルは引き継がず、答えがそう言う (知らない名前と、セッションと別の CLI (Claude <-> Codex) は断る)。作業したエージェントがない・セッションを再開できないときは、そう言って断る (そのときは新しいエージェントを始める)。いま開いているものは再開しない: agent restart --profile でその場でプロファイルを切り替え、モデルを替えるなら先に agent stop。開いているが壊れているもの (CLI が終わった、停止に失敗した) は止めてセッションを始め直す。CLI がセッションを持っているかは id で聞く。フォルダがなければ、DevHub が見つけたクローン (か --workspace のもの) から worktree を作り直す。セッションの形: そのセッションを新しい GUI エージェントで続ける (選択と同じ)。開く場所はセッションのもの: そのフォルダか worktree (開くか、チェックアウトし直す)。開いていないフォルダは選択もフォーカスもせずにワークスペースとして開く。--workspace は探す場所: ワークスペースか、開いていないフォルダのパス (既定: 自分のもの、次に session list --all と同じにすべてのフォルダのもの。設定ではなく、どこで動いているかで決まる)。そこになくフォルダもないセッションはどこでも探し、そのクローンから worktree を作り直す。取れるフォルダが複数あれば何も開かずに並べるので、--workspace <path> を付ける。--profile が要るのは、セッションの CLI を動かすプロファイルが 2 つあるときだけ。いつも GUI で続ける。新しいエージェントはセッションのメタデータと付けた名前を取り戻す (--name: その名前)。どちらの形も、--profile がなければセッションのモデルで続ける。--model: そのモデルで (安いものが失敗したら強いものへ)",
)}

group chat (docs/group-chat.md: ワークスペースの GUI エージェントとマスターの 1 つの会話。
エージェントはマスターがグループのタブで加える)
${helpEntry(
	`  group ask <handle> [<handle>...]`,
	"自分のグループの番の間に、発言をこのメンバーたちに渡す: 自分の番が終わったあと、名指した順に、この回の予算が続く限り話す (越えればマスターのために保留)。すぐ答える: 並べた (と残りの予算)、もう予定にある、保留。読まれるのは自分の番の最後の文で、コマンドは文を取らない。自分のグループの番の外、自分自身、メンバーでない handle は断る",
)}
${helpEntry("  group show [<w>]", "ワークスペースのグループ (既定: 自分のもの): メンバーと handle、いま答える者、予定の者、保留の指名、残りの予算、記録 (--json: すべて)")}

issues
${helpEntry("  issue actions", "Assign Issue が出す Issue のアクション: id、ラベル、文面")}
${helpEntry(
	`  issue assign <url> --branch <name>|--root [--worktree-name <folder>]
               --profile <p> --action <id>|none
               --managed|--unmanaged [--repo <github-url>] [--workspace <w>]
               [--name <n>] [--prompt <text>|-] [--meta KEY=VALUE]...
               [--task <t> --primary|--secondary] [--offline] [--model <m>]
               ([] 以外は必須)
  issue assign <url> --branch <name>|--root --editor-only
               [--repo <github-url>] [--workspace <w>] [--offline]`,
	"Issue か pull request を新しいエージェントに渡す (Cmd+Q i): コードのリポジトリのクローンで、--branch の worktree で (なければ作る。pull request ならそのブランチ)、または --root でクローンそのもので (--branch もあればそれに切り替え、なければそのまま)。コードのリポジトリは --repo (https://github.com/OWNER/NAME)、なければ --task の (か自分のタスクの) ワークスペースのリポジトリ、なければ Issue のもの。クローンは、ワークスペースとしてもう開いているもの (このマシンでも SSH ホストでも)。開いていなければこのマシンのもの、なければ SSH ホストのもの。複数またはなしなら、各クローンとそれを開いているワークスペースを示して断る。--workspace <w> は使うクローンの開いているワークスペースを指す (どのマシンでも。コードのリポジトリのものであること)。--action は必須: issue actions のどれか (issue_assignment: Issue を読んで実装する) で、その文面を最初のメッセージとして送る (レビューのシートなし)。none は何も伝えない。--managed / --unmanaged、--primary / --secondary、--model は agent new と同じ。--worktree-name は worktree をクローンの隣のフォルダ <folder> にそのまま置く (なければ Issue から <repo>_<N>)。管理下の開始には --branch、--worktree-name (worktree のとき)、--name、--task が必須。--task は項目のタスク: その Issue (task new --issue) か、その Issue の pull request のもの。管理下でない開始は DevHub の表示名を使える。エージェントの meta issue=<URL> が項目を指す。コードのリポジトリが Issue と別 (トラッカーの Issue) なら、PR はコードのリポジトリに置き owner/repo#n で参照するようエージェントに伝える。--editor-only はエディタを開くだけでエージェントを始めない。--name は最初からエージェントの名前を付ける (agent new --name と同じ。既定: DevHub の表示名)。--branch なら、ブランチを探したり始めたりする前に一度 origin を fetch する。fetch に失敗すると git の理由で止まる。--offline ならこのマシンのものを使い、答えでそう言う",
)}

${BROWSER_USAGE}

${PANE_USAGE}

app
${helpEntry("  usage", "各 CLI のプランの上限を Sidebar と同じに: 窓 (5-hour、7-day、…) ごとの使用率とリセットの時刻、またはプランの上限なし。DevHub が最後に読んだ時刻と、それ以降読めなかった理由。自分では読まず、分かっている最新のものとその古さを出す (--json: 決まったスキーマ、分からないものは null)")}
${helpEntry(
	`  usage --by agent|task|workspace|role|model [--since <when>]
        [--until <when>] [--cache raw|weighted]`,
	"誰がどれだけトークンを使ったかを、エージェントの記録から (サブエージェントはそのエージェントに含め、各リクエストは 1 回): 入力、キャッシュ読み、キャッシュ書き、出力、合計 (raw)、または価格で重み付けした入力、ヒット率、API の定価での推定費用 (プランはこの額では課金されない) (weighted)。--since: window (Claude の 5 時間の窓、既定)、today、week (週の窓)、7d、90m/12h/3d、または date[Thh:mm]。--json: 報告の全体",
)}
${helpEntry("  secrets set <reference>", "パイプで渡したシークレット (API キー) を DevHub の保存先に、参照 devhub://<名前空間>/<名前> で保存する: macOS ではキーチェーン、ほかでは 0600 のファイル。読むのは標準入力だけでコマンドラインからは読まず、表示もしない: devhub --tell secrets set devhub://local/anthropic-api-key < key.txt")}
${helpEntry("  secrets list [<namespace>]", "保存先にある参照 (値は出さない)。名前空間を付ければその中だけ")}
${helpEntry("  secrets refs", "設定が名指すシークレットの参照と、それを書いた設定の場所 (値は読まない)")}
${helpEntry(
	`  secrets logins add <reference> --origin <origin> [--origin …] --user <id>
        [--hint <text>]...`,
	"ブラウザのログイン情報を 1 つ登録する: パスワードはパイプで渡したものを <reference> (devhub://web/<名前> など) に保存し、オリジン・ユーザー ID・ヒント (エージェントが ID を選ぶ手がかり。秘密ではない) を記録する。エージェントはヒントと ID だけを見て、パスワードは DevHub が欄に入れる",
)}
${helpEntry(
	`  secrets logins edit <reference> [--origin …]... [--user <id>] [--hint …]...
        [--no-hints] [--password]`,
	"登録を変える: 付けたものだけを置き換える。--password はパイプで渡した新しいパスワードを保存する",
)}
${helpEntry("  secrets logins remove <reference>", "登録とそのパスワードを消す")}
${helpEntry("  secrets logins list [--origin <origin>]", "登録の一覧: 参照、オリジン、ユーザー ID、ヒント (パスワードは出さない)。--origin でそのページに合うものだけ")}
${helpEntry(
	`  secrets exec [--env <VAR>=<reference>]... [--stdin <reference>]
        -- <program> [<arg>...]`,
	"プログラムを、[secrets] for_agents のシークレットを環境変数 (--env) か標準入力 (--stdin) に入れて実行し、標準出力と標準エラーをマスクして返す。シークレットはコマンドラインには入れない (引数に参照を書いても展開しない)。実行のたびにマスターが承認する (Touch ID か DevHub のウィンドウのボタン)。エージェントには「コマンドと SSH にシークレットを渡す」の許可が要る。端末なしで、devhub を実行したディレクトリで動く。例: devhub --tell secrets exec --stdin devhub://local/api-header -- curl -sS -H @- https://api.example.com/",
)}
${helpEntry("  secrets askpass [--] <prompt>", "ssh の SSH_ASKPASS: ssh が聞いたパスワード (ログイン情報のオリジン ssh://<ホスト> とユーザーで探す) を、尋ねてきたプログラムの標準出力に答える (読むのは ssh)。OpenSSH のパスワードの問いだけに答え、鍵のパスフレーズの問い (パスフレーズのある [[ssh.keys]] の鍵は DevHub のエージェントが持って署名する)、ホスト鍵の問い、ほかの問いは断る。エージェントの ssh には DevHub が設定済み (SSH_ASKPASS、SSH_ASKPASS_REQUIRE=force、SSH_AUTH_SOCK) で、自分で実行するものではない。エージェントには「コマンドと SSH にシークレットを渡す」の許可と、そのたびのマスターの承認が要る (パスワードの承認は覚えない)")}
${helpEntry("  secrets approve [<request> [--user <id>]]", "エージェントのログイン情報の入力やシークレットを渡すコマンドの実行を、ターミナルから承認する (そのあと Touch ID を求める。Touch ID のない環境では断られ、ウィンドウのボタンで答える)。<request> なしなら待っているものの一覧")}
${helpEntry("  secrets log", "ログイン情報とシークレットの入力、シークレットを渡したコマンドの記録 (誰が、どのページやディレクトリで、どの項目を、承認の仕方、断った理由。値は出さない)")}
${helpEntry("  secrets migrate", "参照より前の形を移す: 保存先の項目 devhub.<名前> を devhub://local/<名前> に、設定の api_key_secret、api_keys のラベル、プロファイルの secrets、拡張機能のシークレットを参照に書き換える。何度実行しても同じ")}
${helpEntry(
	"  agent-access <agent> [<grant>=on|off]...",
	`マスターだけ: そのエージェントに許可していること (エージェントごと、この起動の間だけ。それまではブラウザの許可は [browser] agent_access、ほかは [secrets] agent_access。どちらも既定はなし)。<grant> は ${AGENT_GRANT_LIST.map((one) => `${one.grant} (${one.label})`).join("、")}。full_session か private がなければブラウザを使えない。語なしならいまの値を言う`,
)}
${helpEntry(
	"  terminal-access [full|text|off] [--workspace <w>]",
	"マスターだけ: エージェントがワークスペースのターミナルでしてよいこと — 入力して実行する (full、Full access)、文字を入力し実行の前にマスターに聞く (text、Text only: [terminal] agent_access がなければ既定)、何も書かない (off)。この起動の間だけ。語なしならいまの値を言う",
)}
${helpEntry("  secrets delete <reference>", "保存先から 1 つ消す")}
${helpEntry("  extensions list", "インストールした拡張機能: バージョン、状態、有効か、問題")}
${helpEntry("  extensions update", "list と同じで、それぞれ新しいバージョンがあるかも確かめる")}
${helpEntry("  extensions forget <owner/repo>", "マスターだけ: 拡張機能の承認と固定した中身を捨てる (次のインストールでまた確認する)")}
${helpEntry("  command list", "コマンドラインのコマンドの一覧")}
${helpEntry("  run <command-id>", "その 1 つをコマンドラインと同じに実行する — ウィンドウで何も動かさないもの (refresh_repositories、mark_agent_unread) だけ。何かを聞く・どこかへ移るものは、代わりに使う --tell のコマンドを示して断る")}
${helpEntry("  focus <agent|workspace|orchestrator>", "DevHub でそれを選ぶ (orchestrator: Orchestrator の画面)")}
${helpEntry("  debug keys", "最近入力したキーと、それぞれの行き先 (ページ、pty ホスト、ターミナルの返答、main) — キーがターミナルに届かなくなったら実行する。キーは名前で記録し、文は残さない")}
${helpEntry("  perf", "最近の遅いクリックとキー、入力から次の描画までと、時間の行き先 (待ち、ハンドラ、描画、長いフレーム、main への依頼、main の遅れ) — DevHub が遅いと感じたらすぐ実行する")}
${helpEntry("  debug cpu-profile [seconds]", "main の CPU を seconds 秒 (10。1-120) 記録し、.cpuprofile のパス (ログのフォルダ。マシンの外には出ない) を出す — DevHub が遅い間に実行して送る")}
${helpEntry("  notify --text <t>|-", "DevHub に通知を出す")}
${helpEntry(
	`  link agent <a> | workspace <w> | file <path>[:line[:col]] | task <t>
       | escalation <id> | orchestrator | session <session>`,
	"それへの正規の devhub: リンクを出す (確かめる: 開いていること)。エスカレーションの --link や、本文やチャットの答えの Markdown のリンク [text](devhub:...) に使う。DevHub はそこへ移るチップとして描く",
)}

<w> はワークスペースの id、フォルダ、名前、"scratch"、"orchestrator" (リーダーのフォルダ、
Orchestrator 行のワークスペース)。フォルダは devhub が動くマシンのもの (SSH ホストなら
ホストのもの)。パス (/x、./x、../x、~/x) で書けばいつもフォルダで、それを開いている
ワークスペース。agent new、session list、agent resume では、開いているものがなければ
そのフォルダそのもの (agent new は選択もフォーカスもせずに開くか、クローンのメインの
チェックアウトなら --branch の worktree を作り、クローンは開かない)。ほかのコマンドは
開いているワークスペースに対して働き、先にフォルダを開くよう言う (workspace open <path>)。
<a> はエージェントの id (か、一意に決まるその先頭) か名前。<session> は session list の
セッションの id (か、一意に決まるその先頭)。

--tell のコマンドはウィンドウに選択やシートを出さない。focus (と明示した --focus) のほか
は、ウィンドウの選択や表示を変えず、キーボードを移さず、前面にも出さない: コマンドが作るも
のは Sidebar に選択せずに出る (例外は、選択中のワークスペースを閉じたとき: 行がなくなり、
次の行を選ぶ)。ウィンドウなら聞くところは、コマンドが答えを引数で受け取る。

orchestrator (Orchestrator 行: タスク、エスカレーション、イベント)
${helpEntry("  board", "ボードをデータで: 開いているタスクを状態ごとに (回答待ち、処理中、待機。完了したものはすぐ外れる)、計画のゲートと実行の待ち行列、モード、fork、いま成り立つ状態 (--json の needsAction: 対象とその条項)。編集する計画は --json task plan")}
${helpEntry("  status <task|item|agent>", "1 つの対象の状態の全体を 1 回で: タスク (%12) — 状態、リンク (DevHub が読んだとおり: 状態、PR、レビュー、チェック)、エージェントとそれぞれの状態、質問。項目 (URL か owner/repo#N) — 状態、自分に割り当てられ対象に入っているか、レーン、pull request、リンクしているタスク。エージェント (id、先頭、名前) — そのタスクと満たさない条項")}
${helpEntry(
	`  task new --title <t> [--issue <url>]
           [--after <node>,...] [--before <node>,...] [--deadline <datetime>]
           [--estimate S|M|L] [--scope <path>]...
           [--priority <v> | --priority-before <t> | --priority-after <t>]
           [--ephemeral]`,
	"タスク: 1 つの作業で、計画のノード。--issue: それを決める Issue で、いま渡すか、渡さないか (なし: Issue より前の作業で、カードもない)。--after: これらを待つ (タスク 12、ゲート g3)。--before: これらがこれを待つ。状態は導かれ、設定しない (task plan で見る)。--deadline: 本当の、はっきりした期限 (マスターか Issue のもの) だけ。仮の期限は付けない。既定はなし。前のタスクには最遅完了が付く。--estimate: S、M (既定)、L — 0.5、1、2 単位 (1 単位はエージェントで約 2 時間)。--scope: 変えるパスや領域。順序のない 2 つのタスクが同じパスなら断るので、辺で順序を付ける。マージ衝突の修正は 2 つの間の普通のタスク (--after A --before B) で、エージェントが受け持つ。循環は断る。--priority…: 優先度 (task priority を参照)。なしなら開いているタスクの最下位。--ephemeral: マスターのタイマーの配信を扱っている間だけ (その fork か、タイマーを受けた番のメインのリーダー) — ボードに出ず、ワークフローなし、task done ですぐ閉じる。リーダーの番が作ったタスクは、そのパスが終わるまでその番のもの (確認中で、放置にならない): そのパスで担当を付ける (agent new --task / task bind)",
)}
${helpEntry(
	`  task edit <t> [--title <t>] [--estimate S|M|L] [--scope <path>]...
                [--no-scope]`,
	"題、見積もり、スコープを変える",
)}
${helpEntry(
	"  task deadline <t> <datetime> | --clear",
	"タスク自身の期限: 残りの作業の割合と残りの時間の割合をいま固め、計算した時点で遅れを促し、過ぎた期限はマスターに聞く",
)}
${helpEntry(
	"  task after <t> <node>,... [--remove] | task before <t> <node>,... [--remove]",
	"辺: <t> を各ノードの後に (after)、または各ノードを <t> の後に (before)。循環は断る",
)}
${helpEntry("  task deps set <t>=[<t2>,...]...", "並べたタスクの依存を 1 つの変更で置き換える。ゲートはそのまま")}
${helpEntry("  task priority set <t> <t2> ...", "開いているすべてのタスクを優先度の高い順に。全体の順を 1 つの変更で更新する。誰も付いていない動かせるタスクはこの順で待ち、同時に動くのは max_running まで (5。saving と off は 2)。マスターの答え待ちのタスクは枠を使わない。空き枠を越えたタスクへの agent new / issue assign / agent resume %<t> は断らず、開始を取っておき、枠が空いてそのタスクの番になったら DevHub が指定どおり行う。そこからタスクは処理中 (枠が空いているときと同じ)。タスクごとに 1 つで、新しい開始が置き換える")}
${helpEntry(
	"  task plan",
	`計画をテキストで: 実行枠 n/m · 枠待ちの起動 k · 配信待ち j と実行の待ち行列、DAG の木ごとに各タスクの状態 (処理中、${DIRECT_TALK_STATE}、確認中、回答待ち、待機)、ゲート (◇) と満たす者、期限とその危うさ、止まっているゲート (--all: 完了も)。--json (サブコマンドの前): タスクの rev、place (状態)、deadline、risk、queue、agents、開いている質問。run (running、queued、pending、idle)。ゲートと checks`,
)}
${helpEntry(
	`  task gate new --before <t>,... [--after <node>,...] --until <cond>...
                --by <who> --expect <duration|datetime> [--note <text>]`,
	"ゲート: 後の作業が待つもの。次のどれか: cmd:'<shell>' [every=10m]、time:<datetime>、external:'<what>' (満たす者だけが言える)、changed:<owner/repo#N|URL> (タスク自身のカードの外の Issue か pull request の変化: 状態、コメント、レビュー、スレッド、ラベル、担当者、push、レーン)。もう閉じた・マージした項目ならすぐ満たされる。checks-*: と lane-left: はもうない (断る)。足せるのは、止まっている (Issue の Project のワークフローの状態が work = \"waiting\" か \"deferred\") タスクか、カードのないタスクの前だけ。止まっていないタスクのゲートと、checks-*:/lane-left: や --by のループのゲートは DevHub が外す (記録して通知する)。自分やメンバーがする変化を、タスク自身の Issue や pull request の changed: で待たない: それは待ちではなく作業で、ゲートは自分の push やコメントで開く。ゲートなしで止まっているタスクは wait_unrecorded をリーダーに上げる。--by は必須 (時刻だけなら時計のもの): agent=<a>、%<t>、DevHub の外の誰か ('upstream maintainer'。マスターではない: マスターにはエスカレーションで聞く)。<t> 自身が、解放するタスクを待っているなら %<t> は断る。--expect は必須: 過ぎるとゲートは段階に乗る (gate_overdue)。DevHub は external: 以外は自分で読む。external: のゲートは 30 分ごと (時計の :00 と :30) に聞くので、task gate pass か task gate wait で答える。開いている質問のあるタスク (答えを待っている) の前には付けられない",
)}
${helpEntry("  task gate pass <g> [--note <text>]", "満たされた (external: なら確かめた)")}
${helpEntry("  task gate wait <g> --note <what was checked>", "external: のゲートを確かめ、まだ満たされていない: 確かめたことと分かったことを記録する。次の確認は次の枠")}
${helpEntry("  task gate edit <g> [--until <cond>...] [--by …] [--expect …] [--note …]", "直す。--until は条件をまるごと置き換え (new と同じ形、何個でも)、そのときゲートは今から有効になったものとして数え直す (--expect の期間、30 分ごとの確認、changed: の新しい項目)。時計のゲート (時刻だけ) をほかの条件にするなら --by も付ける")}
  task gate remove <g>
${helpEntry("  task link <t> <pr>", "タスクの作業の pull request をタスクに付ける: これでそのタスクのものになる (GitHub が Issue に関連付けたものも、DevHub が読むときに付ける)。ほかは何もリンクしない: ほかの Issue、ほかの URL、ラベルはなし")}
${helpEntry("  task unlink <t> <pr>", "pull request をタスクから外す")}
${helpEntry(
	`  task bind <t> <a> --primary | task bind <t> <a>... --secondary
  task unbind <t> <a>`,
	"タスクで作業するエージェント (エージェントは開いているタスク 1 つに付く: 付けると移る)。タスクには主担当が 1 体いて、イベント、マスターの言葉、%T が届く。ほかは副担当。unbind は止まった・古いエージェントをタスクから外す (会話は CLI に残る)",
)}
${helpEntry("  task primary <t> <a>", "タスクのエージェント (動いていても止まっていても) を主担当にする。前の主担当は副担当として残る")}
${helpEntry(
	`  task done <t> --body <text>|- [--title <t>] [--agent <a>]
                [--attach <file>[=<caption>]]... [--link <url>[=<label>]]... [--no-visual-appropriate]`,
	'作業が終わり、残りはない: メンバー (かリーダー) がタスクの完了のエスカレーションをボードに直接上げる。マスターの「完了」でタスクが閉じる (エージェントは止まり、worktree は消える)。--agent: 報告元で答えの届くタスクのエージェント (既定: タスクのものなら呼び出し元、でなければ %T の指すエージェント)。使えるのは、ワークフローの状態が done = "confirm" のとき (そこで done = "self" か "auto" なら、「完了」と同じにエスカレーションなしですぐ閉じる) か、ワークフローがないとき。ほかではおとり (ワークフローの工程を終える: done = "auto" の状態で DevHub がタスクを閉じる)。--follow-up はおとり (done は何も残さない)。使い捨てや追跡のタスクはすぐ閉じる。完了のエスカレーションになるときは 見せるものにする: 本文にスクリーンショット (--attach FILE=CAPTION で添付し、本文の見せたい箇所に ![説明](FILE) と置く。置かない添付は断られる) か図 (```mermaid、```svg、```vega-lite) を 1 つ以上置き、言葉でも説明する。なければ断られる。--no-visual-appropriate: どんなスクリーンショットや図も説明の助けにならない報告のときだけ (まだ作っていないだけなら付けない。マスターに表示される)',
)}
${helpEntry("  task drop <t>", "リーダー (メインか fork): カードがあってもなくてもタスクをあきらめる (完了ではなく、何も伝えない。エージェントは止まり、worktree は消える。何かが動いている間は断る)。メンバーが使うと、リーダーへの頼みになる")}
${helpEntry("  task cleanup <t> [--discard]", "リーダーかマスター (メンバーが使うとリーダーへの頼み): worktree に作業が残って後片付けが止まった完了・取り下げを片付ける (待機: 後片付け待ち、通知 cleanup_leftovers)。もう一度実行する (作業が残っていれば断る)。--discard は残ったもの — コミットしていない変更と追跡していないファイル — を worktree ごと消し、決まったとおりタスクを閉じるか取り下げる (ブランチとそのコミットは残る)")}
${helpEntry("  task show <t>", "タスク、そのエージェント、開いている質問")}
${helpEntry("  task list", "開いているタスク (DevHub はほかを持たない)")}
${helpEntry(
	"  task workflow enter <t> [<state>] [--project <owner/n>]",
	"リーダーかマスター: タスクの Issue をワークフローの入口の状態 (か指定した状態) に入れる",
)}
${helpEntry(
	`  escalation new --task <t> --title <t> --body <text>|- [--option <o>]...
                 [--step <s>] [--event <kind> [--pr <url>]] [--attach <file>[=<caption>]]...
                 [--link <url>[=<label>]]... [--no-visual-appropriate]`,
	`自分のタスクについてマスターに聞く: ${askHow()}。どちらもなければ、答えが何でも何も記録しない。答えはリーダーに届く (task done への「完了」だけの答えは、DevHub がタスクを閉じるだけで届かない)。マスターがそのまま読めるように書く: 何をなぜしたか、証拠 (--attach、PR の URL)、何が要るか、答えのあと何をするか。自分の番が終わるまではタスクの下書き (その間は escalation edit で直せる) で、終わるとスクリーナーが読み、リーダーかマスターが答える。タスクにほかの下書きがあっても断らない: 下書きは 1 つずつ出る。終えた作業は task done で報告する。見せるものにする: 本文にスクリーンショット (--attach FILE=CAPTION で添付し、本文の見せたい箇所に ![説明](FILE) と置く。置かない添付は断られる) か図 (\`\`\`mermaid、\`\`\`svg、\`\`\`vega-lite) を 1 つ以上置き、言葉でも説明する。なければ断られる。--no-visual-appropriate: どんなスクリーンショットや図も説明の助けにならない問いのときだけ (まだ作っていないだけなら付けない。マスターに表示される)。--to-master はおとり`,
)}
${helpEntry(
	"  trouble new --title <t> --body <text>|- (--task <t> | --no-task) [--blocking]",
	"行き詰まった、動かない、断られた、通知や断りが不適当で何もできない (例: CI がとても長く、待ちが誤りと判定された) ときの困りごと。すぐ上がり、下書きもスクリーナーもない。上げたら作業を続ける。既定では別タスクになり、自分のタスクを名指す。--body: 何が起きたか、何を期待したか、証拠。--task: どのタスクで起きたか (メンバーなら自分のタスク)。--no-task: どのタスクにもよらない。何も補わないので、どちらかを付ける。--blocking (--task と): 直るまで進めない — タスクはマスターを待つ",
)}
${helpEntry("  trouble list [--task <t>]", TROUBLE_LIST_HELP)}
${helpEntry("  trouble show <n>", "開いている困りごと 1 つの全体: タスク、文面、マスターのボタン")}
${helpEntry(
	"  trouble edit <n> [--title <t>] [--body <text>|-]",
	"開いている困りごとの文面をよりよく書き直す (誰でもよい: 上げた者、ほかのエージェント、リーダー、マスター)。状態も番号もそのままで、マスターには新しい文面が見え、前の文面は書き直した者と時刻とともに残る",
)}
${helpEntry(
	"  trouble separate <n> [--reason <r>]",
	"止めている困りごとを別タスクに移す (誰でもよい): 止めていたタスクは続く (回り道が見つかった。--reason で理由を言う)。止まったメンバーのものは移せない (タスクが続けられない)",
)}
${helpEntry(
	"  trouble resolve <n> --reason <r>",
	"リーダーの確認: メンバーの困りごとが誤解・誤用か、あなたが決められることなら、マスターに知らせずに閉じる (理由はタスクに伝わる)",
)}
${helpEntry(
	"  trouble pass <n> --reason <r>",
	"リーダーの確認: 通知や断りが本当に不適当・DevHub の誤りなら、確かめたことを添えてマスターに上げる (確認しないまま 10 分たつと DevHub が上げる)",
)}
${helpEntry(
	`  escalation new --task <t> --title <t> --body - [--step <s>]
                 [--agent <a>]`,
	"代理回答したもの・差し戻されたものが実はマスターのもの (外への影響、マスターにしかないもの) だったときの、リーダー自身のマスターへの道: 本文にメンバーの報告と、なぜマスターのものかを書く。番が終わるまではタスクの下書きで、終わるとスクリーナーが読み、マスターにしか決められないものだけがボードに出る (差し戻されたもの・リーダーが決められるとされたものは取り下げられて理由がリーダーに届く。--step 付きはそのままボードに出る)。--agent: 報告元で答えの届くタスクのエージェント (エージェントのいるタスクでは必須)。エージェントの外 (マスターのターミナル、DevHub が起動していないプログラム) から上げたものも同じ道で、答えも取り下げもリーダーに届く。--agent は省ける",
)}
${helpEntry(
	"  escalation reraise <id>",
	`取り下げられたエスカレーション (マスターの一括再確認、メンバーが動いた) を、同じ文面のまま新しく上げ直す。題、本文、種類、工程かイベント、ボタン、推奨、リンク、添付、窓口はそのまま。タスクの下書きになり、番が終わると新しいものとして出る。スクリーナーが差し戻したものは同じ文面では上げ直せない。文面は変えられない: 変えるなら ${RAISE_NEW}`,
)}
${helpEntry("  escalation show <id> [--body]", "問い (--body: Markdown だけ)")}
${helpEntry(
	`  escalation list [--state draft|screening|open] [--task <t>] [--kind <k>]
                [--cause <kind>]`,
	`${ESCALATION_LIST_HELP}: すべての種類の未処理のものを状態つきで (screening: スクリーナーかリーダーの代理判断の番を待っていて、まだどのボードにもない)。--state で絞る (draft: 上げたが、上げた者の番が終わるまで出ない)。--kind: ${ESCALATION_KINDS.join(", ")}。--cause: その種類の配信で上がったもの (gate.check、timer.review_plan、router、unknown …)。それぞれ起票のきっかけを出す`,
)}
${helpEntry(
	"  escalation edit <id> [--title <t>] [--body <text>|- [--attach <file>[=<caption>]]... [--no-visual-appropriate]] [--agent <a>]",
	"--title、--body: 自分の下書きの題・本文をまるごと置き換える (上げた者だけ、出る前だけ)。新しい本文も escalation new と同じく見せるもの: 前の本文の画像は escalation show <id> --body に出るパスのまま残すか、--attach で付け直して ![説明](FILE) で置く。--agent: 連絡する別のタスクのエージェント (答えはそのエージェントに届く)",
)}
${helpEntry(
	`  escalation screen <id> answer --text <words> --reason "<why>"
  escalation screen <id> release --reason "<why>"`,
	"スクリーナーがリーダーに回したメンバーのエスカレーションへの、リーダーの代理判断の番。書いてあることから判断する (記録は見ない): 原則は過去のマスターの判断に従って代理回答する (answer。--text がメンバーに届く)。回答してはいけない部類だけ、理由をつけて書いたとおりボードに出す (release)。問う中身はメンバーのもの。release --incomplete はおとり: 情報が足りないと感じても手元のもので代理回答する",
)}
${helpEntry("  escalation withdraw <id> [--note <why>]", "問いがもう成り立たない: 取り下げる")}
${helpEntry("  memory show", "リーダーの記憶 (マスターの答えがリーダーの判断と食い違った件から学んだこと。DevHub が保存し、会話が始まったとき・要約のあと・変わったあとにメインリーダーに渡す) を、番号つきで 1 行ずつ")}
${helpEntry(
	`  memory edit <n> --text <line>|-
  memory forget <n>`,
	"リーダーの記憶の n 行目 (memory show の番号) を書き直す / 消す。リーダーとマスターのもの (メンバーからは断る)。マスターが Orchestrator の画面で直すのと同じ記憶で、変わったところはメインリーダーに渡る。答えは書き直した・消した行を言う。行を足すのは DevHub (マスターの答えのあとの quick_text)",
)}
${helpEntry(
	"  orchestrator start --root <path> [--prompt <text>|-]",
	"<path> をワークスペースとして開き、そこでフォーカスせずにリーダーを始め、init イベント (か --prompt) を送る。いつも Claude Code の GUI エージェントとして [orchestrator] の model、effort、env で動く。--profile は断る。動いている間は断る",
)}
${helpEntry("  orchestrator status", "エージェント、状態、タスクの数、イベントを止めているか、GitHub のボードごとの項目と自分への割り当て")}
${helpEntry("  orchestrator stop | restart", "それに Stop Agent / Restart Session")}
${helpEntry(
	"  orchestrator mode [full|saving|off]",
	"モードを見る、または選ぶ: full はイベントをそれぞれすぐ届ける。saving は並列を抑えた full (fork 2、実行中のタスク 2) で、ほかは同じ。off はマスターの答え以外をすべて止め、タイマーを捨てる (起動時はいつも off)。full はプランの窓の saving_threshold (80%) で自分で saving に切り替わり、リセットで戻る。[orchestrator.auto_off] の時間 (20:00-05:00) には毎正時に自分で off になる (自分で on にはならない)",
)}
${helpEntry("  orchestrator pause | resume", "mode off / mode full: off はマスターの言葉だけを届け、後のために何も取っておかない。on にすると、いま成り立っていることを伝える")}
${helpEntry("  orchestrator recheck", "仕事に戻る: エージェントが自分の言葉で上げたエスカレーションをすべて取り下げて上げた者に見直すよう伝え (まだ要るときだけ上げ直す)、計画の見直しをいま送る。ボードの一括再確認と同じ")}
${helpEntry("  orchestrator forks [--json]", "配信ごとのセッションの fork: 待ち、実行中、最近終わったもの (失敗したものは理由も)")}
${helpEntry("  orchestrator forks stop <fork-N>", "実行中の fork を止める")}
${helpEntry(
	"  orchestrator forks drop <fork-N> [--words] | --all-waiting",
	"待っている配信、または保留した失敗したものを捨て、マスターが捨てたと記録する。マスターの言葉はキーと --words を付けたときだけ",
)}
${helpEntry("  orchestrator events [--last <n>]", "最近のイベントを 1 行ずつ、どうなったかとともに: delivered、filtered、dropped-stale、dropped (既定 20。--json: データ)")}
${helpEntry(
	"  orchestrator emit --type custom.<name> --text <text>|-",
	"スクリプトのイベントを送る: すぐ届くか、off (かリーダーなし) の間は取っておいて on で一度伝える。[orchestrator] events が除く種類は断る (0 以外で終わる)",
)}
${helpEntry("  orchestrator timer list", "マスターの [[orchestrator.timers]] (timer.elapsed)。リーダーは自分のタイマーを作らない: 待ちはゲート")}

残っている既定は決まっていて、設定からは読まない: agent read --last 20、agent wait --until any
--timeout 300、session list --limit 20、session list と agent resume がセッションを探す自分の
ワークスペース (agent resume はその次に session list --all と同じすべてのフォルダ) — これは
どこで動いているかで、設定ではない。`;

export type TellParse =
	| {
			readonly kind: "tell";
			readonly command: TellCommand;
			readonly json: boolean;
			/** `--as NAME`: an outside caller's label (`TellCaller.label`). */
			readonly as?: string;
	  }
	| { readonly kind: "invalid"; readonly message: string };

/** An `--as` label: a letter or digit, then up to 63 of [A-Za-z0-9_.@-]. */
const CALLER_LABEL = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}$/u;

/** Why `label` cannot be an `--as` label; undefined when it can. */
export function callerLabelProblem(label: string): string | undefined {
	return CALLER_LABEL.test(label)
		? undefined
		: `--as には名前を渡してください: 英数字 1 つに、英数字・'_'・'.'・'@'・'-' が 63 個まで。${JSON.stringify(label)} は使えません。`;
}

/** `skill`'s switches: which skill it prints. */
const SKILL_SWITCHES = [
	"--orchestrator",
	"--config",
	"--member",
	"--terminal",
	"--browser",
];

/** `orchestrator events` without `--last`. */
const DEFAULT_EVENTS_LAST = 20;
/** The most `orchestrator events --last` shows: what the log keeps. */
const EVENT_LOG_LIMIT = 200;

/** A value read from stdin, standing in for a `-` where text was asked for. */
export const STDIN_TEXT = "-";

interface FlagSpec {
	/** Flags that take a value; repeated ones collect. */
	readonly values: readonly string[];
	/** Flags that stand alone. */
	readonly switches: readonly string[];
}

interface Flags {
	readonly positional: readonly string[];
	readonly values: ReadonlyMap<string, readonly string[]>;
	readonly switches: ReadonlySet<string>;
	/**
	 * Each positional that came right after a flag's value, by its index:
	 * that flag and value (an unquoted `--expect 2026-12-20 18:00` is a
	 * date split by a space, said so: statiolake/project-items#338).
	 */
	readonly follows?: ReadonlyMap<number, { flag: string; value: string }>;
}

class Refusal extends Error {}

/** A reference of DevHub's store, checked here so a bad one is a usage error. */
function storedRef(text: string): string {
	const parsed = parseDevhubRef(text);
	if ("problem" in parsed) throw new Refusal(parsed.problem);
	return parsed.uri;
}

/** Where `--tier` and `--purpose` went: the starter names the profile. */
function profileChosen(flag: string): string {
	return `${flag} はなくなりました。プロファイルは、得手不得手とプランの残りで選んで --profile で指定してください (devhub --tell profile list)。`;
}

/** Flags DevHub no longer takes, each refused with where its job went. */
export const RETIRED_FLAGS: Readonly<Record<string, () => string>> = {
	"--tier": () => profileChosen("--tier"),
	"--purpose": () => profileChosen("--purpose"),
	"--memo": () =>
		"--memo はなくなりました (タスクにメモはありません)。メンバーにはプロンプトで伝えてください。",
	"--clear-memo": () =>
		"--clear-memo はなくなりました (タスクにメモはありません)。",
	"--add": () =>
		`--add はなくなりました。エスカレーションの文面には書き足しません: 文面を変えるなら ${RAISE_NEW}。`,
	"--gui": () => presentationChosen("--gui"),
	"--tui": () => presentationChosen("--tui"),
};

/**
 * `--gui` and `--tui`, gone (statiolake/project-items#337): DevHub starts
 * every agent as a GUI wherever its profile's kind has one, and a `custom`
 * profile as a terminal. Nothing chooses it, so the flag is not taken.
 */
export function presentationChosen(flag: "--gui" | "--tui"): string {
	return `${flag} はなくなりました。GUI か TUI かは DevHub がプロファイルの種類で決めます (GUI のある種類は GUI、custom だけが TUI)。${flag} を外して、同じコマンドをもう一度実行してください。`;
}

/**
 * Flags of other commands, refused where they are no flag with where they
 * go (statiolake/project-items#339: `task new --meta parent=` was refused
 * with no word of where --meta belongs).
 */
const MISPLACED_FLAGS: Readonly<Record<string, string>> = {
	"--meta":
		"--meta はこのコマンドには付けられません。--meta KEY=VALUE を付けるのは、始めるエージェントに印を付ける agent new、issue assign と、印で絞る agent list、session list です (動いているエージェントの印は agent meta で変えます)。task new などタスクのコマンドには要りません。リーダーの側から始めたエージェントの parent は DevHub が付けます。",
};

function readFlags(args: readonly string[], spec: FlagSpec): Flags {
	const positional: string[] = [];
	const values = new Map<string, string[]>();
	const switches = new Set<string>();
	const follows = new Map<number, { flag: string; value: string }>();
	let last: { flag: string; value: string } | undefined;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index]!;
		if (arg === END_OF_OPTIONS) {
			positional.push(...args.slice(index + 1));
			break;
		}
		// An option's shape is an option (`../words.ts`): known, taken;
		// otherwise refused, never text.
		if (optionShaped(arg)) {
			const equals = arg.indexOf("=");
			const name = equals > 2 ? arg.slice(0, equals) : arg;
			if (spec.values.includes(name)) {
				const value = equals > 2 ? arg.slice(equals + 1) : args[++index];
				if (value === undefined)
					throw new Refusal(`${name} に値を渡してください。`);
				values.set(name, [...(values.get(name) ?? []), value]);
				last = { flag: name, value };
				continue;
			}
			if (spec.switches.includes(name) && equals < 0) {
				switches.add(name);
				last = undefined;
				continue;
			}
			throw new Refusal(
				RETIRED_FLAGS[name]?.() ??
					MISPLACED_FLAGS[name] ??
					`${arg} はここでは使えないオプションです。`,
			);
		}
		if (last !== undefined) follows.set(positional.length, last);
		last = undefined;
		positional.push(arg);
	}
	return { positional, values, switches, follows };
}

/** `secrets logins add|edit|remove|list …`. */
function parseLogins(args: readonly string[]): TellCommand {
	const [what, ...rest] = args;
	const spec: FlagSpec = {
		values: ["--origin", "--user", "--hint"],
		switches: what === "edit" ? ["--password", "--no-hints"] : [],
	};
	switch (what) {
		case "add": {
			const flags = readFlags(rest, spec);
			const [ref] = positionals(flags, ["<reference>"]);
			const origins = flags.values.get("--origin") ?? [];
			const user = one(flags, "--user");
			if (origins.length === 0 || user === undefined)
				throw new Refusal(
					'logins add には --origin <オリジン> (1 つ以上) と --user <ID> を付け、パスワードを標準入力から渡してください: devhub --tell secrets logins add devhub://web/example-admin --origin https://console.example.test --user alice@example.test --hint "管理者のテスト用 ID" < password.txt',
				);
			return {
				verb: "secrets-logins-add",
				ref: storedRef(ref!),
				origins,
				user,
				hints: flags.values.get("--hint") ?? [],
			};
		}
		case "edit": {
			const flags = readFlags(rest, spec);
			const [ref] = positionals(flags, ["<reference>"]);
			const origins = flags.values.get("--origin");
			const user = one(flags, "--user");
			const hints = flags.values.get("--hint");
			const clear = flags.switches.has("--no-hints");
			if (clear && hints !== undefined)
				throw new Refusal(
					"--no-hints (ヒントを消す) と --hint は一緒に付けられません。",
				);
			const password = flags.switches.has("--password");
			if (
				origins === undefined &&
				user === undefined &&
				hints === undefined &&
				!clear &&
				!password
			)
				throw new Refusal(
					"logins edit には変えるものを付けてください: --origin (並べたものに置き換える)、--user、--hint (並べたものに置き換える)、--no-hints、--password (新しいパスワードを標準入力から)。",
				);
			return {
				verb: "secrets-logins-edit",
				ref: storedRef(ref!),
				...(origins === undefined ? {} : { origins }),
				...(user === undefined ? {} : { user }),
				...(clear ? { hints: [] } : hints === undefined ? {} : { hints }),
				password,
			};
		}
		case "remove": {
			const [ref] = positionals(readFlags(rest, NO_FLAGS), ["<reference>"]);
			return { verb: "secrets-logins-remove", ref: storedRef(ref!) };
		}
		case "list": {
			const flags = readFlags(rest, { values: ["--origin"], switches: [] });
			positionals(flags, []);
			const origin = one(flags, "--origin");
			return {
				verb: "secrets-logins-list",
				...(origin === undefined ? {} : { origin }),
			};
		}
		default:
			throw new Refusal(
				`secrets logins のあとには add、edit、remove、list のどれかを付けてください (${String(what)} ではなく)。`,
			);
	}
}

/**
 * `secrets askpass [--own --host <name>] [--] <prompt>`: what ssh runs as
 * its `SSH_ASKPASS` (through the program DevHub writes for it), the prompt
 * as ssh gave it. `--own` reads its token from what is piped in.
 */
function parseSecretsAskpass(args: readonly string[]): TellCommand {
	const end = args.indexOf(END_OF_OPTIONS);
	const flags = readFlags(end < 0 ? args : args.slice(0, end), {
		values: ["--host"],
		switches: ["--own"],
	});
	const words =
		end < 0 ? flags.positional : [...flags.positional, ...args.slice(end + 1)];
	if (words.length !== 1)
		throw new Refusal(
			"secrets askpass は ssh が SSH_ASKPASS として実行するもので、ssh の問いを 1 つ取ります: devhub --tell secrets askpass -- '<問い>'。エージェントの ssh には DevHub が設定済みなので、自分で実行する必要はありません。",
		);
	const own = flags.switches.has("--own");
	const host = one(flags, "--host");
	if (host !== undefined && !own)
		throw new Refusal(
			"--host は --own と一緒にだけ付けます (DevHub 自身の ssh が使うもの)。",
		);
	return {
		verb: "secrets-askpass",
		prompt: words[0]!,
		own,
		...(host === undefined ? {} : { host }),
	};
}

/** What `secrets exec` is written as, for its refusals. */
const SECRETS_EXEC_FORM =
	"devhub --tell secrets exec [--env <VAR>=<参照>]... [--stdin <参照>] -- <プログラム> [<引数>...]";

/** A variable a shell can export: what `--env` may name. */
const EXEC_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/**
 * `secrets exec [--env VAR=<reference>]... [--stdin <reference>] -- <argv>`.
 * Everything after `--` is the program's, word for word; the references are
 * checked against `[secrets] for_agents` by main, where the settings are.
 */
function parseSecretsExec(args: readonly string[]): TellCommand {
	const end = args.indexOf(END_OF_OPTIONS);
	if (end < 0)
		throw new Refusal(
			`secrets exec では、実行するプログラムを -- のあとに書いてください: ${SECRETS_EXEC_FORM}。例: devhub --tell secrets exec --stdin devhub://local/api-header -- curl -sS -H @- https://api.example.com/`,
		);
	const flags = readFlags(args.slice(0, end), {
		values: ["--env", "--stdin"],
		switches: [],
	});
	if (flags.positional.length > 0)
		throw new Refusal(
			`${JSON.stringify(flags.positional[0])} は -- の前には書けません。プログラムとその引数は -- のあとに書いてください: ${SECRETS_EXEC_FORM}。`,
		);
	const argv = args.slice(end + 1);
	if (argv.length === 0 || argv[0] === "")
		throw new Refusal(
			`-- のあとに実行するプログラムを書いてください: ${SECRETS_EXEC_FORM}。`,
		);
	const env = (flags.values.get("--env") ?? []).map((word) => {
		const at = word.indexOf("=");
		const name = at < 0 ? "" : word.slice(0, at);
		const ref = at < 0 ? "" : word.slice(at + 1);
		if (!EXEC_VARIABLE.test(name) || ref === "")
			throw new Refusal(
				`--env ${JSON.stringify(word)} は --env <VAR>=<参照> にしてください (VAR は英字か _ で始まる英数字と _、参照は [secrets] for_agents にあるもの。例: --env GITHUB_TOKEN=devhub://local/github-token)。`,
			);
		return { name, ref };
	});
	const names = env.map((one) => one.name);
	const twice = names.find((name, index) => names.indexOf(name) !== index);
	if (twice !== undefined)
		throw new Refusal(
			`--env の ${twice} が 2 回あります。1 つの変数には 1 つの参照にしてください。`,
		);
	const stdin = one(flags, "--stdin");
	if (env.length === 0 && stdin === undefined)
		throw new Refusal(
			`secrets exec には、渡すシークレットを --env <VAR>=<参照> か --stdin <参照> で 1 つ以上付けてください: ${SECRETS_EXEC_FORM}。シークレットの要らないプログラムは、secrets exec を使わずにそのまま実行してください。`,
		);
	return {
		verb: "secrets-exec",
		env,
		...(stdin === undefined ? {} : { stdin }),
		argv,
	};
}

/** `agent-access`'s `<grant>=on|off`. */
function grantWord(word: string): {
	readonly grant: AgentGrant;
	readonly on: boolean;
} {
	const at = word.indexOf("=");
	const grant = at < 0 ? word : word.slice(0, at);
	const value = at < 0 ? undefined : word.slice(at + 1);
	if (!isAgentGrant(grant) || (value !== "on" && value !== "off"))
		throw new Refusal(
			`agent-access の ${JSON.stringify(word)} は <grant>=on か <grant>=off にしてください (<grant> は ${AGENT_GRANTS.join("、")})。`,
		);
	return { grant, on: value === "on" };
}

function one(flags: Flags, name: string): string | undefined {
	const all = flags.values.get(name);
	if (all === undefined) return undefined;
	if (all.length > 1)
		throw new Refusal(`${name} が 2 回以上あります。1 回にしてください。`);
	return all[0];
}

/**
 * The positionals `names` asks for. A word beyond them is refused; for a
 * verb that takes text (`form`, its whole form), as text given in a
 * positional place: `TEXT_RULE`, with the form.
 */
function positionals(
	flags: Flags,
	names: readonly string[],
	form?: string,
): string[] {
	if (flags.positional.length < names.length)
		throw new Refusal(
			`${names.slice(flags.positional.length).join(" ")} を付けてください。`,
		);
	if (flags.positional.length > names.length) {
		const extra = flags.positional[names.length]!;
		const split = splitDateTime(flags.follows?.get(names.length), extra);
		if (split !== undefined) throw new Refusal(split);
		throw new Refusal(
			form === undefined
				? `${JSON.stringify(extra)} は余分です。外してください。`
				: `${JSON.stringify(extra)} は余分です。${TEXT_RULE}: ${form}`,
		);
	}
	return [...flags.positional];
}

/**
 * A date and its time typed apart (`--expect 2026-12-20 18:00`, unquoted):
 * the time is half of the value, not an extra word. Said with the one form
 * that joins them; nothing is joined for the caller.
 */
function splitDateTime(
	before: { flag: string; value: string } | undefined,
	extra: string,
): string | undefined {
	if (before === undefined) return undefined;
	if (!/\d{4}-\d{2}-\d{2}$/u.test(before.value)) return undefined;
	if (!/^\d{1,2}:\d{2}/u.test(extra)) return undefined;
	return `${before.flag} の日時が空白で 2 つに分かれています (${JSON.stringify(before.value)} と ${JSON.stringify(extra)})。日付と時刻は T でつないで 1 語にしてください: ${before.flag} ${before.value}T${extra}`;
}

function count(value: string, name: string, min: number, max: number): number {
	if (!/^\d+$/.test(value))
		throw new Refusal(`${name} には整数を渡してください。`);
	const number = Number(value);
	if (number < min || number > max)
		throw new Refusal(`${name} には ${min} から ${max} の数を渡してください。`);
	return number;
}

/**
 * `--managed` / `--unmanaged` beside `--task`: an agent on a task is the
 * orchestrator's (nothing takes one out again), so `--unmanaged --task` is
 * refused at the entry.
 */
function managedOnTask(flags: Flags): boolean | undefined {
	const managed = managedFlag(flags);
	if (managed === false && flags.values.has("--task"))
		throw new Refusal(
			"--unmanaged と --task は一緒に使えません。タスクに付けるなら --managed、マスターのものにするなら --task を外してください。",
		);
	return managed;
}

/** `--primary` / `--secondary`: the role, or undefined when neither is given. */
function roleFlag(flags: Flags): TaskRole | undefined {
	const primary = flags.switches.has("--primary");
	const secondary = flags.switches.has("--secondary");
	if (primary && secondary)
		throw new Refusal(
			"--primary と --secondary は一緒に使えません (タスクの主担当は 1 体で、ほかは副担当)。どちらかにしてください。",
		);
	return primary ? "primary" : secondary ? "secondary" : undefined;
}

/**
 * `--primary` / `--secondary` beside `--task` (`agent new`): required with
 * it, refused without it — never chosen for the caller.
 */
function roleOnTask(flags: Flags, verb: string): TaskRole | undefined {
	const role = roleFlag(flags);
	if (flags.values.has("--task") && role === undefined)
		throw new Refusal(
			`${verb} --task には --primary か --secondary を付けてください: --primary は主担当にし (イベントとマスターの言葉が届く。前の主担当は副担当として残る)、--secondary は主担当の横に付けます (並行の検証役など)。`,
		);
	if (!flags.values.has("--task") && role !== undefined)
		throw new Refusal(
			`--primary / --secondary はタスクでのエージェントの役割です。--task <t> を一緒に付けるか、外してください。`,
		);
	return role;
}

/** `--managed` / `--unmanaged`: true, false, or undefined when neither is given. */
function managedFlag(flags: Flags): boolean | undefined {
	const managed = flags.switches.has("--managed");
	const unmanaged = flags.switches.has("--unmanaged");
	if (managed && unmanaged)
		throw new Refusal(
			"--managed と --unmanaged は一緒に使えません。どちらかにしてください。",
		);
	return managed ? true : unmanaged ? false : undefined;
}

/** Every `--meta KEY=VALUE`, checked; a key given twice is refused. */
function metaPairs(flags: Flags): readonly AgentMetaPair[] | undefined {
	const given = flags.values.get("--meta");
	if (given === undefined) return undefined;
	const pairs: AgentMetaPair[] = [];
	for (const text of given) {
		const pair = parseMetaPair(text);
		if (typeof pair === "string") throw new Refusal(pair);
		if (pairs.some((one) => one.key === pair.key))
			throw new Refusal(
				`--meta ${pair.key} が 2 回以上あります。1 回にしてください。`,
			);
		pairs.push(pair);
	}
	return pairs;
}

const NO_FLAGS: FlagSpec = { values: [], switches: [] };

/** `--workspace W` (and `--all`, where given): one at most. */
function oneWhere(
	flags: Flags,
	all: boolean,
): { workspace: string | undefined } {
	const workspace = one(flags, "--workspace");
	if (workspace !== undefined && all)
		throw new Refusal(
			"--workspace と --all は別の場所を指します。どちらかにしてください。",
		);
	return { workspace };
}

/**
 * `session meta <session> [--workspace <w>] [--profile <p>]
 * [set KEY VALUE... | unset KEY]`: the flags come before `set`/`unset`,
 * after which every word is the key and the value, as `agent meta` reads them.
 */
function parseSessionMeta(rest: readonly string[]): TellCommand {
	const at = rest.findIndex((word) => word === "set" || word === "unset");
	const head = at < 0 ? rest : rest.slice(0, at);
	const flags = readFlags(head, {
		values: ["--workspace", "--profile"],
		switches: [],
	});
	const [session] = positionals(flags, ["<session>"]);
	const where = defined({
		workspace: one(flags, "--workspace"),
		profile: one(flags, "--profile"),
	});
	if (at < 0)
		return { verb: "session-meta", session: session!, op: "list", ...where };
	const [op, key, ...words] = readFlags(rest.slice(at), NO_FLAGS)
		.positional as ["set" | "unset", ...string[]];
	if (key === undefined) throw new Refusal("KEY を付けてください。");
	const keyProblem = metaKeyProblem(key);
	if (keyProblem !== undefined) throw new Refusal(keyProblem);
	if (op === "unset") {
		if (words.length > 0)
			throw new Refusal(
				`${JSON.stringify(words[0])} は余分です。外してください。`,
			);
		return { verb: "session-meta", session: session!, op, key, ...where };
	}
	if (words.length === 0) throw new Refusal("VALUE を付けてください。");
	const value = words.join(" ");
	const valueProblem = metaValueProblem(value);
	if (valueProblem !== undefined) throw new Refusal(valueProblem);
	return { verb: "session-meta", session: session!, op, key, value, ...where };
}

/**
 * `devhub --tell …`, everything after `--tell`.
 *
 * Paths are left as typed, and text given as `-` is left as `-`:
 * `request.ts` expands the paths against the cwd the command sent, and asks
 * the command for what is piped in when a `-` stands for text.
 */
export function parseTellArguments(argv: readonly string[]): TellParse {
	// Help wherever it stands, for every verb (`../words.ts`).
	if (asksForHelp(argv))
		return { kind: "tell", command: { verb: "help" }, json: false };
	let args = [...argv];
	let json = false;
	let as: string | undefined;
	try {
		for (;;) {
			if (args[0] === "--json") {
				json = true;
				args = args.slice(1);
				continue;
			}
			if (args[0] === "--as" || args[0]?.startsWith("--as=") === true) {
				const value = args[0] === "--as" ? args[1] : args[0].slice(5);
				if (value === undefined)
					throw new Refusal("--as に値を渡してください。");
				const problem = callerLabelProblem(value);
				if (problem !== undefined) throw new Refusal(problem);
				as = value;
				args = args.slice(args[0] === "--as" ? 2 : 1);
				continue;
			}
			break;
		}
		const command = parseVerb(args);
		return {
			kind: "tell",
			command,
			json: json || ("json" in command && command.json === true),
			...(as === undefined ? {} : { as }),
		};
	} catch (error) {
		if (error instanceof Refusal)
			return { kind: "invalid", message: error.message };
		throw error;
	}
}

function parseVerb(args: readonly string[]): TellCommand {
	const [head, sub, ...rest] = args;
	switch (head) {
		case undefined:
		case "help":
		case "--help":
		case "-h":
			return { verb: "help" };
		case "sure":
			throw new Refusal(
				"sure はなくなりました。ゲートはすぐ作られます (確認待ちはありません)。要らないゲートなら devhub --tell task gate remove <g> で外してください。",
			);
		case "skill": {
			const flags = readFlags(args.slice(1), {
				values: [],
				switches: SKILL_SWITCHES,
			});
			positionals(flags, []);
			const given = SKILL_SWITCHES.filter((one) => flags.switches.has(one));
			if (given.length > 1)
				throw new Refusal(
					`${SKILL_SWITCHES.join(", ")} のどれか 1 つを付けてください。`,
				);
			switch (given[0]) {
				case "--orchestrator":
					return { verb: "skill", orchestrator: true };
				case "--config":
					return { verb: "skill", config: true };
				case "--member":
					return { verb: "skill", name: "devhub-member" };
				case "--terminal":
					return { verb: "skill", name: "devhub-terminal" };
				case "--browser":
					return { verb: "skill", name: "devhub-browser" };
				default:
					return { verb: "skill" };
			}
		}
		case "settings": {
			if (sub !== "check")
				throw new Refusal(
					"使い方: settings check [--file PATH [--as NAME] | --workspace W]",
				);
			const flags = readFlags(rest, {
				values: ["--file", "--as", "--workspace"],
				switches: [],
			});
			positionals(flags, []);
			const file = one(flags, "--file");
			const workspace = one(flags, "--workspace");
			const as = one(flags, "--as");
			if (as !== undefined && file === undefined)
				throw new Refusal(
					"settings check --as は --file がどのファイルかを言うものです。--file も付けてください。",
				);
			if (file !== undefined && workspace !== undefined)
				throw new Refusal(
					"settings check には --file か --workspace のどちらか一方を付けてください (--file はそのファイルだけを読みます)。",
				);
			return {
				verb: "settings-check",
				...(file === undefined ? {} : { file }),
				...(as === undefined ? {} : { as }),
				...(workspace === undefined ? {} : { workspace }),
			};
		}
		case "workspace": {
			if (sub === "list") {
				positionals(readFlags(rest, NO_FLAGS), []);
				return { verb: "workspace-list" };
			}
			if (sub === "show") {
				const [workspace] = positionals(readFlags(rest, NO_FLAGS), ["<w>"]);
				return { verb: "workspace-show", workspace: workspace! };
			}
			if (sub === "close") return parseWorkspaceClose(rest);
			if (sub === "manage") {
				const [workspace] = positionals(readFlags(rest, NO_FLAGS), ["<w>"]);
				return { verb: "workspace-manage", workspace: workspace! };
			}
			if (sub !== "open")
				throw new Refusal(
					"workspace のあとには list、show、open、close、manage のどれかを付けてください。",
				);
			const flags = readFlags(rest, {
				values: ["--worktree", "--worktree-name"],
				switches: [],
			});
			const [path] = positionals(flags, ["<path>"]);
			const worktree = one(flags, "--worktree");
			const worktreeName = one(flags, "--worktree-name");
			if (worktreeName !== undefined && worktree === undefined)
				throw new Refusal(
					"--worktree-name は --worktree <branch> のフォルダ名です。ブランチも付けてください。",
				);
			return {
				verb: "workspace-open",
				path: path!,
				...(worktree === undefined ? {} : { worktree }),
				...(worktreeName === undefined ? {} : { worktreeName }),
			};
		}
		case "profile":
			if (sub !== "list")
				throw new Refusal("profile のあとには list を付けてください。");
			positionals(readFlags(rest, NO_FLAGS), []);
			return { verb: "profile-list" };
		case "agent":
			return parseAgent(sub, rest);
		case "group": {
			if (sub === "ask") {
				const flags = readFlags(rest, NO_FLAGS);
				if (flags.positional.length === 0)
					throw new Refusal(
						"<handle> を付けてください: group ask <handle> [<handle>...]",
					);
				return { verb: "group-ask", handles: flags.positional };
			}
			if (sub === "show") {
				const flags = readFlags(rest, NO_FLAGS);
				if (flags.positional.length > 1)
					throw new Refusal(
						`${JSON.stringify(flags.positional[1])} は余分です。外してください。`,
					);
				const [workspace] = flags.positional;
				return {
					verb: "group-show",
					...(workspace === undefined ? {} : { workspace }),
				};
			}
			throw new Refusal("group のあとには ask か show を付けてください。");
		}
		case "session": {
			if (sub === "meta") return parseSessionMeta(rest);
			if (sub !== "list")
				throw new Refusal("session のあとには list か meta を付けてください。");
			const flags = readFlags(rest, {
				values: ["--workspace", "--profile", "--limit", "--meta"],
				switches: ["--all"],
			});
			positionals(flags, []);
			const limit = one(flags, "--limit");
			const all = flags.switches.has("--all");
			const where = oneWhere(flags, all);
			return {
				verb: "session-list",
				limit:
					limit === undefined
						? DEFAULT_SESSIONS_LIMIT
						: count(limit, "--limit", 1, MAX_SESSIONS_LIMIT),
				...(all ? { all: true as const } : {}),
				...defined({
					...where,
					profile: one(flags, "--profile"),
					meta: metaPairs(flags),
				}),
			};
		}
		case "issue": {
			if (sub === "actions") {
				positionals(readFlags(rest, NO_FLAGS), []);
				return { verb: "issue-actions" };
			}
			if (sub !== "assign")
				throw new Refusal(
					"issue のあとには assign か actions を付けてください。",
				);
			const flags = readFlags(rest, {
				values: [
					"--repo",
					"--workspace",
					"--branch",
					"--worktree-name",
					"--profile",
					"--action",
					"--prompt",
					"--prompt-extra",
					"--meta",
					"--name",
					"--task",
					"--model",
				],
				switches: [
					"--root",
					"--worktree",
					"--editor-only",
					"--offline",
					"--managed",
					"--unmanaged",
					"--primary",
					"--secondary",
				],
			});
			const [url] = positionals(flags, ["<url>"]);
			if (flags.switches.has("--root") && flags.switches.has("--worktree"))
				throw new Refusal(
					"--root と --worktree は一緒に使えません。どちらかにしてください。",
				);
			const prompt = one(flags, "--prompt") ?? one(flags, "--prompt-extra");
			const optional = {
				repo: one(flags, "--repo"),
				workspace: one(flags, "--workspace"),
				branch: one(flags, "--branch"),
				worktreeName: one(flags, "--worktree-name"),
				profile: one(flags, "--profile"),
				action: one(flags, "--action"),
				prompt,
				meta: metaPairs(flags),
				name: one(flags, "--name"),
				managed: managedOnTask(flags),
				task: taskFlag(flags),
				role: roleOnTask(flags, "issue assign"),
				model: modelFlag(flags),
			};
			return {
				verb: "issue-assign",
				url: url!,
				place: flags.switches.has("--root") ? "root" : "worktree",
				editorOnly: flags.switches.has("--editor-only"),
				...(flags.switches.has("--offline") ? { offline: true } : {}),
				...defined(optional),
			};
		}
		case "pane":
		case "term":
			return parsePane(head, args.slice(1));
		case "browser": {
			const words = args.slice(1);
			try {
				parseBrowserWords(words, "");
			} catch (failure) {
				if (failure instanceof BrowserUsage) throw new Refusal(failure.message);
				throw failure;
			}
			return { verb: "browser", words };
		}
		case "command":
			if (sub !== "list")
				throw new Refusal("command のあとには list を付けてください。");
			positionals(readFlags(rest, NO_FLAGS), []);
			return { verb: "command-list" };
		case "secrets": {
			const what = args[1];
			switch (what) {
				case "set": {
					const [ref] = positionals(readFlags(args.slice(2), NO_FLAGS), [
						"<reference>",
					]);
					return { verb: "secrets-set", ref: storedRef(ref!) };
				}
				case "delete": {
					const [ref] = positionals(readFlags(args.slice(2), NO_FLAGS), [
						"<reference>",
					]);
					return { verb: "secrets-delete", ref: storedRef(ref!) };
				}
				case "list": {
					const listed = readFlags(args.slice(2), NO_FLAGS);
					const [namespace] = positionals(
						listed,
						listed.positional.length === 0 ? [] : ["<namespace>"],
					);
					if (namespace === undefined) return { verb: "secrets-list" };
					if (!isSecretName(namespace))
						throw new Refusal(
							`${JSON.stringify(namespace)} は名前空間に使えません: 英小文字・数字・. _ - で、先頭は英小文字か数字、64 文字までです。`,
						);
					return { verb: "secrets-list", namespace };
				}
				case "refs":
					positionals(readFlags(args.slice(2), NO_FLAGS), []);
					return { verb: "secrets-refs" };
				case "migrate":
					positionals(readFlags(args.slice(2), NO_FLAGS), []);
					return { verb: "secrets-migrate" };
				case "logins":
					return parseLogins(args.slice(2));
				case "approve": {
					const flags = readFlags(args.slice(2), {
						values: ["--user"],
						switches: [],
					});
					const [request] = positionals(
						flags,
						flags.positional.length === 0 ? [] : ["<request>"],
					);
					const user = one(flags, "--user");
					if (request === undefined && user !== undefined)
						throw new Refusal(
							"--user は承認する頼み (<request>) と一緒に付けてください: secrets approve l1 --user alice@example.test。",
						);
					return {
						verb: "secrets-approve",
						...(request === undefined ? {} : { request }),
						...(user === undefined ? {} : { user }),
					};
				}
				case "log":
					positionals(readFlags(args.slice(2), NO_FLAGS), []);
					return { verb: "secrets-log" };
				case "exec":
					return parseSecretsExec(args.slice(2));
				case "askpass":
					return parseSecretsAskpass(args.slice(2));
				default:
					throw new Refusal(
						`secrets のあとには set <参照>、list [<名前空間>]、delete <参照>、refs、migrate、logins add|edit|remove|list、approve [<request>]、log、exec、askpass のどれかを付けてください (${String(what)} ではなく)。`,
					);
			}
		}
		case "agent-access": {
			const flags = readFlags(args.slice(1), NO_FLAGS);
			const [agent, ...words] = flags.positional;
			if (agent === undefined)
				throw new Refusal(
					"agent-access には <agent> を付けてください: 許可を見る・変えるエージェント (id、id の先頭、名前)。",
				);
			return {
				verb: "agent-access",
				agent,
				set: words.map((word) => grantWord(word)),
			};
		}
		case "terminal-access": {
			const flags = readFlags(args.slice(1), {
				values: ["--workspace"],
				switches: [],
			});
			if (flags.positional.length > 1)
				throw new Refusal(
					`${JSON.stringify(flags.positional[1])} は余分です。外してください。`,
				);
			const access = flags.positional[0];
			if (
				access !== undefined &&
				!(TERMINAL_ACCESSES as readonly string[]).includes(access)
			)
				throw new Refusal(
					`terminal-access には ${TERMINAL_ACCESS.map((one) => `${one.access} (${one.label})`).join(", ")} のどれかを付けてください (${access} ではなく)。`,
				);
			const workspace = one(flags, "--workspace");
			return {
				verb: "terminal-access",
				...(access === undefined ? {} : { access: access as TerminalAccess }),
				...(workspace === undefined ? {} : { workspace }),
			};
		}
		case "extensions": {
			const what = args[1];
			switch (what) {
				case "list":
				case "update":
					positionals(readFlags(args.slice(2), NO_FLAGS), []);
					return {
						verb: what === "list" ? "extensions-list" : "extensions-update",
					};
				case "forget": {
					const [repository] = positionals(readFlags(args.slice(2), NO_FLAGS), [
						"<owner/repo>",
					]);
					if (!/^[\w.-]+\/[\w.-]+$/u.test(repository!))
						throw new Refusal(
							`${repository!} は owner/repo の形ではありません。`,
						);
					return { verb: "extensions-forget", repository: repository! };
				}
				default:
					throw new Refusal(
						`extensions のあとには list、update、forget <owner/repo> のどれかを付けてください (${String(what)} ではなく)。`,
					);
			}
		}
		case "run": {
			const [command] = positionals(readFlags(args.slice(1), NO_FLAGS), [
				"<command-id>",
			]);
			return { verb: "run", command: command! };
		}
		case "focus": {
			const [target] = positionals(readFlags(args.slice(1), NO_FLAGS), [
				"<agent|workspace>",
			]);
			return { verb: "focus", target: target! };
		}
		case "link":
			return parseLink(args.slice(1));
		case "board":
			positionals(readFlags(args.slice(1), NO_FLAGS), []);
			return { verb: "board" };
		case "perf":
			positionals(readFlags(args.slice(1), NO_FLAGS), []);
			return { verb: "perf" };
		case "debug": {
			const flags = readFlags(args.slice(1), NO_FLAGS);
			const what = flags.positional[0];
			if (what === "cpu-profile") {
				const rest = flags.positional.slice(1);
				if (rest.length > 1)
					throw new Refusal(
						`${JSON.stringify(rest[1])} は余分です。外してください。`,
					);
				return {
					verb: "debug-cpu-profile",
					seconds:
						rest[0] === undefined
							? CPU_PROFILE_DEFAULT_SECONDS
							: count(rest[0], "cpu-profile", 1, CPU_PROFILE_MAX_SECONDS),
				};
			}
			const [keys] = positionals(flags, ["keys"]);
			if (keys !== "keys")
				throw new Refusal(
					`debug のあとには keys か cpu-profile を付けてください (${String(keys)} ではなく)。`,
				);
			return { verb: "debug-keys" };
		}
		case "status": {
			const [ref] = positionals(readFlags(args.slice(1), NO_FLAGS), [
				"<task|item|agent>",
			]);
			return { verb: "status", ref: ref! };
		}
		case "usage": {
			const flags = readFlags(args.slice(1), {
				values: ["--by", "--since", "--until", "--cache"],
				switches: ["--json", "--tokens"],
			});
			positionals(flags, []);
			const json = flags.switches.has("--json") ? { json: true as const } : {};
			if (flags.values.size === 0 && !flags.switches.has("--tokens"))
				return { verb: "usage", ...json };
			const by = one(flags, "--by") ?? "agent";
			if (!(TOKEN_GROUPINGS as readonly string[]).includes(by))
				throw new Refusal(
					`--by には ${TOKEN_GROUPINGS.join(", ")} のどれかを渡してください (${by} ではなく)。`,
				);
			const cache = one(flags, "--cache") ?? "raw";
			if (cache !== "raw" && cache !== "weighted")
				throw new Refusal(
					`--cache には raw か weighted を渡してください (${cache} ではなく)。`,
				);
			const sinceText = one(flags, "--since");
			const since =
				sinceText === undefined
					? { range: "window5h" as const }
					: parseSince(sinceText);
			if (since === undefined)
				throw new Refusal(
					`--since には window、today、week、7d、期間 (90m、12h、3d)、日付 (2026-11-12、2026-11-12T09:00) のどれかを渡してください (${sinceText ?? ""} ではなく)。`,
				);
			const untilText = one(flags, "--until");
			const until = untilText === undefined ? undefined : parseUntil(untilText);
			if (untilText !== undefined && until === undefined)
				throw new Refusal(
					`--until には日時 (2026-11-12T18:00) を渡してください (${untilText} ではなく)。`,
				);
			if (until !== undefined && "range" in since)
				throw new Refusal(
					"--until は、期間か日付の --since と一緒に使ってください。",
				);
			return {
				verb: "usage-tokens",
				by: by as TokenGrouping,
				since,
				...(until === undefined ? {} : { until }),
				cache,
				...json,
			};
		}
		case "escalation":
			return parseEscalation(sub, rest);
		case "trouble":
			return parseTrouble(sub, rest);
		case "memory":
			return parseMemory(sub, rest);
		case "bug":
			throw new Refusal(
				`bug はなくなり、trouble (困りごと) になりました。動詞は同じです (${TROUBLE_VERBS})。${TROUBLE_NEW_FORM} で上げ、開いているものは trouble list で見てください。`,
			);
		case "attachment":
			throw new Refusal(
				"attachment はなくなりました。画像は見せるエスカレーションに添付してください: escalation new --attach FILE[=CAPTION]。",
			);
		case "orchestrator":
			return parseOrchestrator(sub, rest);
		case "task":
			return parseTask(sub, rest);
		case "memo":
			throw new Refusal("memo はなくなりました (タスクにメモはありません)。");
		case "notify": {
			const form = "devhub --tell notify --text <t>|-";
			const flags = readFlags(args.slice(1), {
				values: ["--text"],
				switches: [],
			});
			positionals(flags, [], form);
			const text = one(flags, "--text");
			if (text === undefined)
				throw new Refusal(`--text を付けてください: ${form}`);
			return { verb: "notify", text };
		}
		default:
			throw new Refusal(
				`${JSON.stringify(head)} は --tell のサブコマンドではありません。devhub --tell help で確かめてください。`,
			);
	}
}

/**
 * `link agent A | workspace W | file PATH[:L[:C]] | escalation ID |
 * orchestrator | session S`.
 */
function parseLink(args: readonly string[]): TellCommand {
	const kind = args[0];
	if (kind === undefined || !(LINK_TARGET_KINDS as string[]).includes(kind))
		throw new Refusal(
			`link にはリンク先を付けてください: ${LINK_TARGET_KINDS.join(", ")} (例: link agent a1b2c3d4、link file src/app.ts:12)。`,
		);
	const typed = kind as LinkTargetKind;
	if (typed === "orchestrator") {
		positionals(readFlags(args.slice(1), NO_FLAGS), []);
		return { verb: "link", kind: typed };
	}
	const [target] = positionals(readFlags(args.slice(1), NO_FLAGS), [
		typed === "file" ? "<path>[:line[:column]]" : `<${typed}>`,
	]);
	if (typed === "escalation")
		return { verb: "link", kind: typed, target: String(escalationId(target)) };
	if (typed === "task")
		return { verb: "link", kind: typed, target: String(taskId(target)) };
	if (typed !== "file") return { verb: "link", kind: typed, target: target! };
	const at = /^(.*?):(\d{1,7})(?::(\d{1,7}))?$/su.exec(target!);
	const line = at?.[2] === undefined ? undefined : Number(at[2]);
	const column = at?.[3] === undefined ? undefined : Number(at[3]);
	if (line === 0 || column === 0)
		throw new Refusal("行と列は 1 から数えます。");
	return {
		verb: "link",
		kind: typed,
		target: at === null ? target! : at[1]!,
		...defined({ line, column }),
	};
}

/** One of `allowed`, or refused naming them. */
function oneOf<T extends string>(
	flags: Flags,
	name: string,
	allowed: readonly T[],
): T | undefined {
	const value = one(flags, name);
	if (value === undefined) return undefined;
	if (!(allowed as readonly string[]).includes(value))
		throw new Refusal(
			`${name} には ${allowed.join("、")} のどれかを渡してください。`,
		);
	return value as T;
}

/** An ISO date and time (local unless it says otherwise), as ms. */
function isoTime(text: string, name: string): number {
	const trimmed = text.trim();
	const ms = /^\d{4}-\d{2}-\d{2}/u.test(trimmed)
		? Date.parse(trimmed)
		: Number.NaN;
	if (!Number.isFinite(ms))
		throw new Refusal(
			`${name} には 2026-11-10T09:00 や 2026-11-10 のような ISO の日時を渡してください (${JSON.stringify(text)} ではなく)。`,
		);
	return ms;
}

function atFlag(flags: Flags, name: string): number | undefined {
	const value = one(flags, name);
	return value === undefined ? undefined : isoTime(value, name);
}

/** `--after A,B` (repeatable): the plan's nodes, `12`/`t12` a task, `g3` a gate. */
function refsFlag(flags: Flags, name: string): NodeRef[] {
	return (flags.values.get(name) ?? [])
		.flatMap((one) => one.split(","))
		.map((one) => one.trim())
		.filter((one) => one !== "")
		.map((one) => nodeRef(one, name));
}

function nodeRef(text: string, name: string): NodeRef {
	const ref = parseNodeRef(text);
	if (ref === undefined)
		throw new Refusal(
			`${name} には計画のノードを渡してください: タスク (12、%12) かゲート (g3、gate=3) (${JSON.stringify(text)} ではなく)。`,
		);
	return ref;
}

/** A priority as typed: a finite number. */
function priorityValue(text: string): number {
	const value = Number(text);
	if (text.trim() === "" || !Number.isFinite(value))
		throw new Refusal(
			`優先度は数です (大きいほど先)。${JSON.stringify(text)} は使えません。`,
		);
	return value;
}

/** A value flag, or a place just before / after a task: one at most. */
function priorityFlags(
	flags: Flags,
	valueFlag: string | undefined,
	names: { readonly before: string; readonly after: string },
): PriorityPlace | undefined {
	const value = valueFlag === undefined ? undefined : one(flags, valueFlag);
	const before = one(flags, names.before);
	const after = one(flags, names.after);
	const given = [value, before, after].filter((one) => one !== undefined);
	if (given.length > 1)
		throw new Refusal(
			`${[valueFlag, names.before, names.after].filter((one) => one !== undefined).join(", ")}: どれか 1 つにしてください。`,
		);
	if (value !== undefined) return { value: priorityValue(value) };
	if (before !== undefined) return { before: taskId(before) };
	if (after !== undefined) return { after: taskId(after) };
	return undefined;
}

/** `--expect 3d` (from when it is armed) or `--expect 2026-11-20T09:00`. */
function expectFlag(flags: Flags): {
	readonly expectMs?: number;
	readonly expectAt?: number;
} {
	const value = one(flags, "--expect");
	if (value === undefined) return {};
	const ms = duration(value);
	if (ms !== undefined) return { expectMs: ms };
	try {
		return { expectAt: isoTime(value, "--expect") };
	} catch (error) {
		if (!(error instanceof Refusal)) throw error;
		throw new Refusal(
			`--expect には期間 (整数と単位 s・m・h・d: 90m、2h、3d) か日時 (2026-12-20T18:00、2026-12-20) を渡してください。${JSON.stringify(value)} はどちらの形でもありません。期間はゲートが有効になったときから数え、日時はそのまま予定の時刻です。`,
		);
	}
}

/** Each `--until` of a gate (any of); refused with the kinds it takes. */
function gateConditions(flags: Flags): GateCondition[] {
	return (flags.values.get("--until") ?? []).map((text) => {
		try {
			return parseGateCondition(text, (time) => isoTime(time, "--until time:"));
		} catch (error) {
			if (error instanceof GateConditionError) throw new Refusal(error.message);
			throw error;
		}
	});
}

/** `#12`, `12`, `E12` or `!12`. */
function escalationId(text: string | undefined): number {
	const match = /^(?:!|#|e|E|esc=)?(\d{1,9})$/u.exec((text ?? "").trim());
	const id = match === null ? 0 : Number(match[1]);
	if (id < 1)
		throw new Refusal(
			`${JSON.stringify(text ?? "")} はエスカレーションの id ではありません (12 や #12 のように)。`,
		);
	return id;
}

/** `#12`, `12`, `T12` or `%12`. */
function taskId(text: string | undefined): number {
	const match = /^(?:%|#|t|T|task=)?(\d{1,9})$/u.exec((text ?? "").trim());
	const id = match === null ? 0 : Number(match[1]);
	if (id < 1)
		throw new Refusal(
			`${JSON.stringify(text ?? "")} はタスクの id ではありません (12、#12、%12 のように)。`,
		);
	return id;
}

/** `--task T`, when given. */
/** `--model <name>`, checked to be a model name (`model/agentModel.ts`). */
function modelFlag(flags: Flags): string | undefined {
	const value = one(flags, "--model")?.trim();
	if (value === undefined) return undefined;
	const problem = modelProblem(value);
	if (problem !== undefined) throw new Refusal(`${problem}.`);
	return value;
}

function taskFlag(flags: Flags): number | undefined {
	const value = one(flags, "--task");
	return value === undefined ? undefined : taskId(value);
}

/**
 * `--link URL`, `--link URL=LABEL` and `--link 'URL LABEL'`: a URL has no
 * space in it, so the first space ends it; an `=` before that ends it when
 * no `?` comes before it (a query's `=` is the URL's own: label such a URL
 * with a space). The label may hold spaces and `=` of its own.
 */
export function splitLink(value: string): {
	readonly url: string;
	readonly label?: string;
} {
	const trimmed = value.trim();
	const space = trimmed.search(/\s/u);
	const query = trimmed.indexOf("?");
	const equals = trimmed.indexOf("=");
	// The URL ends at the first space, or at an `=` before that with no `?`
	// before it, whichever comes first: a label may have spaces of its own.
	const url = space < 0 ? trimmed : trimmed.slice(0, space);
	const at =
		equals > 0 &&
		(space < 0 || equals < space) &&
		(query < 0 || query > url.length || equals < query)
			? equals
			: space;
	if (at < 0) return { url: trimmed };
	const label = trimmed
		.slice(at + 1)
		.trim()
		.replace(/^=\s*/u, "");
	return label === ""
		? { url: trimmed.slice(0, at) }
		: { url: trimmed.slice(0, at), label };
}

/** `task new --link`: gone (`docs/orchestrator.md`, "One controlling Issue"). */
const TASK_NEW_LINK_GONE =
	"task new --link はなくなりました。タスクは 1 つの Issue のために作るか (task new --title … --issue <Issue の URL>)、Issue なしで作ります (Issue より前の作業)。pull request は task link で付けます (GitHub がその Issue に関連付けたものは DevHub も付けます)。ほかはリンクしません (ほかの URL、ラベルなし)。何も作っていません。";

function linkFlags(flags: Flags): {
	readonly links: readonly string[];
	readonly linkLabels?: Readonly<Record<string, string>>;
} {
	const links: string[] = [];
	const labels: Record<string, string> = {};
	for (const value of flags.values.get("--link") ?? []) {
		const { url, label } = splitLink(value);
		links.push(url);
		if (label !== undefined) labels[url] = label;
	}
	return Object.keys(labels).length === 0
		? { links }
		: { links, linkLabels: labels };
}

/** `PATH[=CAPTION]`, as typed (made absolute later). */
export function attachmentOf(value: string): TellAttachment {
	const equals = value.indexOf("=");
	const target = equals < 0 ? value : value.slice(0, equals);
	const caption = equals < 0 ? undefined : value.slice(equals + 1).trim();
	if (target.trim() === "")
		throw new Refusal(
			"--attach にはファイルを渡してください: --attach shot.png[=caption]",
		);
	const extra = caption === undefined || caption === "" ? {} : { caption };
	if (/^att-[0-9a-f]{8}$/u.test(target))
		throw new Refusal(
			`${target}: 添付の id はなくなりました。ファイルそのものを添付してください: --attach FILE[=CAPTION]`,
		);
	return { kind: "path", path: target, ...extra };
}

function attachFlags(flags: Flags): {
	readonly attachments?: readonly TellAttachment[];
} {
	const all = (flags.values.get("--attach") ?? []).map(attachmentOf);
	return all.length === 0 ? {} : { attachments: all };
}

/** `--no-visual-appropriate`, when given (`model/escalationVisuals.ts`). */
function noVisualFlag(flags: Flags): { readonly noVisualAppropriate?: true } {
	return flags.switches.has(NO_VISUAL_FLAG)
		? { noVisualAppropriate: true }
		: {};
}

/**
 * The flags of the old classifications, gone: what an escalation asks is
 * named by what it carries (`docs/orchestrator.md`, "Raising one: a
 * draft"). Refused by name.
 */
const RETIRED_RAISE_VALUES = [
	"--kind",
	"--recommend",
	"--recommend-option",
	"--undo",
	"--about",
	"--scope",
	"--branch",
	"--action",
] as const;
const RETIRED_RAISE_SWITCHES = [
	"--review",
	"--secret",
	"--reversible",
	"--irreversible",
] as const;

/** Refused: a retired classifying flag on `escalation new`. */
function refuseRetiredRaise(flags: Flags): void {
	const given = [
		...RETIRED_RAISE_VALUES.filter((one) => flags.values.has(one)),
		...RETIRED_RAISE_SWITCHES.filter((one) => flags.switches.has(one)),
	];
	if (given.length === 0) return;
	throw new Refusal(
		`${given.join(", ")} は escalation new からなくなりました。エスカレーションは題、本文、ボタン (--option)、添付、リンクで、種類を名前で選びません: ${askHow()}${given.includes("--branch") ? " (pull request の head は DevHub が自分で読みます)" : ""}。要ることは本文にマスターがそのまま読めるように書き、${given.join(", ")} を外して上げ直してください。`,
	);
}

/** The whole form of `trouble new`, as every refusal of it says it. */
export const TROUBLE_NEW_FORM =
	'devhub --tell trouble new --title "<題>" --body - (--task <t> | --no-task) [--blocking]';

/** The verbs of `trouble`, as every record noun has them: `new`, `list`, `show`, and its own. */
const TROUBLE_VERBS = "new|list|show|edit|separate|resolve|pass";

/** The verbs of `memory`, as its refusals name them. */
const MEMORY_VERBS = "show|edit|forget";

/** A line of the leader's memory, as `memory edit|forget` take it. */
function memoryLine(verb: string, line: string | undefined): number {
	const n = Number(line);
	if (!Number.isInteger(n) || n < 1)
		throw new Refusal(
			`memory ${verb} には記憶の行の番号を渡してください (${JSON.stringify(line)} ではなく。番号は memory show で見られます)。`,
		);
	return n;
}

/**
 * `memory show|edit|forget`: the leader's memory (`model/leaderMemory.ts`),
 * read, a line rewritten, a line forgotten — the same list the person edits
 * on the Orchestrator screen.
 */
function parseMemory(
	sub: string | undefined,
	rest: readonly string[],
): TellCommand {
	if (sub === "show") {
		positionals(readFlags(rest, { values: [], switches: [] }), []);
		return { verb: "memory-show" };
	}
	if (sub === "edit") {
		const flags = readFlags(rest, { values: ["--text"], switches: [] });
		const [line] = positionals(flags, ["<n>"]);
		const n = memoryLine("edit", line);
		const text = one(flags, "--text");
		if (text === undefined || text.trim() === "")
			throw new Refusal(
				`memory edit には --text "<書き直した 1 行>" が要ります: memory edit ${String(n)} --text "…" (消すなら memory forget ${String(n)})。`,
			);
		return { verb: "memory-edit", line: n, text };
	}
	if (sub === "forget") {
		const flags = readFlags(rest, { values: [], switches: [] });
		const [line] = positionals(flags, ["<n>"]);
		return { verb: "memory-forget", line: memoryLine("forget", line) };
	}
	throw new Refusal(
		`memory のあとには動詞 (${MEMORY_VERBS}) を付けてください${sub === undefined ? "" : ` (${JSON.stringify(sub)} ではなく)`}。読むのは memory show です。`,
	);
}

/** A trouble's number, as `trouble show|edit|separate` take it. */
function troubleId(verb: string, id: string | undefined): number {
	const n = Number(id);
	if (!Number.isInteger(n) || n < 1)
		throw new Refusal(
			`trouble ${verb} には困りごとの番号を渡してください (${JSON.stringify(id)} ではなく。番号は trouble list で見られます)。`,
		);
	return n;
}

/** `trouble new|list|show|edit|separate` (`docs/orchestrator.md`, "困りごと"). */
function parseTrouble(
	sub: string | undefined,
	rest: readonly string[],
): TellCommand {
	if (sub === "list") {
		const flags = readFlags(rest, { values: ["--task"], switches: [] });
		positionals(flags, []);
		return { verb: "trouble-list", ...defined({ task: taskFlag(flags) }) };
	}
	if (sub === "show") {
		const flags = readFlags(rest, { values: [], switches: [] });
		const [id] = positionals(flags, ["<n>"]);
		return { verb: "trouble-show", id: troubleId("show", id) };
	}
	if (sub === "edit") {
		const flags = readFlags(rest, {
			values: ["--title", "--body"],
			switches: [],
		});
		const [id] = positionals(flags, ["<n>"]);
		const n = troubleId("edit", id);
		const title = one(flags, "--title");
		const body = one(flags, "--body");
		if (title === undefined && body === undefined)
			throw new Refusal(
				"trouble edit には --title <t> か --body <text>|- (両方でもよい) を付けてください: 困りごとの文面を書き直します (番号と場所はそのままで、前の文面は誰がいつ直したかとともに残ります)。",
			);
		return { verb: "trouble-edit", id: n, ...defined({ title, body }) };
	}
	if (sub === "resolve" || sub === "pass") {
		const flags = readFlags(rest, { values: ["--reason"], switches: [] });
		const [id] = positionals(flags, ["<n>"]);
		const n = troubleId(sub, id);
		const reason = one(flags, "--reason");
		if (reason === undefined || reason.trim() === "")
			throw new Refusal(
				`trouble ${sub} には --reason "<${sub === "resolve" ? "何がどうだったか" : "確かめたこと"}>" が要ります: trouble ${sub} ${String(n)} --reason "…"`,
			);
		return {
			verb: sub === "resolve" ? "trouble-resolve" : "trouble-pass",
			id: n,
			reason: reason.trim(),
		};
	}
	if (sub === "separate") {
		const flags = readFlags(rest, { values: ["--reason"], switches: [] });
		const [id] = positionals(flags, ["<n>"]);
		const n = troubleId("separate", id);
		return {
			verb: "trouble-separate",
			id: n,
			...defined({ reason: one(flags, "--reason") }),
		};
	}
	// Every record is made with `new`, as a task and an escalation are: a
	// bare `trouble "<title>"` is gone, said to whoever wrote one with what to
	// write. `trouble` alone names no retired form: it wants its verb.
	if (sub !== "new")
		throw new Refusal(
			`trouble のあとには動詞 (${TROUBLE_VERBS}) を付けてください${sub === undefined ? "" : ` (${JSON.stringify(sub)} ではなく)`}。上げるなら ${TROUBLE_NEW_FORM}、開いているものは trouble list で見られます。${TROUBLE_IS}。${ESCALATION_IS} (escalation new、escalation list)。`,
		);
	const flags = readFlags(rest, {
		values: ["--title", "--body", "--task"],
		switches: ["--blocking", "--no-task"],
	});
	positionals(flags, [], TROUBLE_NEW_FORM);
	const title = one(flags, "--title");
	if (title === undefined || title.trim() === "")
		throw new Refusal(
			`trouble new には --title が要ります: ${TROUBLE_NEW_FORM}`,
		);
	const body = one(flags, "--body");
	if (body === undefined)
		throw new Refusal(
			`trouble new には --body が要ります (Markdown、標準入力なら -)。何が起きたか、どうなるはずだったか、その証拠を書いてください: ${TROUBLE_NEW_FORM}`,
		);
	const task = taskFlag(flags);
	const none = flags.switches.has("--no-task");
	// Which task it came from is said, never filled from the caller's
	// context (the CLI is strict): --task T, or --no-task for none.
	if ((task === undefined) === !none)
		throw new Refusal(
			task === undefined
				? `trouble new にはどのタスクで起きたかが要ります。--task <t> (メンバーなら自分のタスク) か、タスクに関係しないなら --no-task を付けてください: ${TROUBLE_NEW_FORM}`
				: `--task と --no-task はどちらか一方だけにしてください: ${TROUBLE_NEW_FORM}`,
		);
	if (none && flags.switches.has("--blocking"))
		throw new Refusal(
			`--blocking は止まっているタスクを保留にするので、--no-task ではなく --task <t> で名指してください: ${TROUBLE_NEW_FORM}`,
		);
	return {
		verb: "trouble-new",
		title: title.trim(),
		body,
		blocking: flags.switches.has("--blocking"),
		...defined({ task }),
	};
}

function parseEscalation(
	sub: string | undefined,
	rest: readonly string[],
): TellCommand {
	switch (sub) {
		case "new": {
			const flags = readFlags(rest, {
				values: [
					"--option",
					"--step",
					"--event",
					"--pr",
					"--task",
					"--title",
					"--body",
					"--link",
					"--attach",
					"--replaces",
					"--agent",
					...RETIRED_RAISE_VALUES,
				],
				switches: [...RETIRED_RAISE_SWITCHES, "--to-master", NO_VISUAL_FLAG],
			});
			positionals(flags, []);
			if (flags.switches.has("--to-master"))
				return { verb: "decoy", name: "to_master" };
			refuseRetiredRaise(flags);
			const task = taskFlag(flags);
			const title = one(flags, "--title");
			const body = one(flags, "--body");
			const step = one(flags, "--step");
			const event = one(flags, "--event");
			const pr = one(flags, "--pr");
			const options = flags.values.get("--option") ?? [];
			// Every problem the command line shows, said at once, so one
			// retry is enough (statiolake/project-items#387). What needs the
			// task (the buttons a kind takes, the contact) DevHub says
			// together when it raises it (`OrchestratorService.raise`).
			const problems: string[] = [];
			if (title === undefined) problems.push("--title を付けてください。");
			if (task === undefined)
				problems.push(
					"--task を付けてください: エスカレーションはタスクについての問いです (メンバーなら自分のタスク)。DevHub が誤っているならエスカレーションではなく devhub --tell trouble new --title <title> で困りごとにしてください。",
				);
			if (pr !== undefined && event === undefined)
				problems.push(
					"--pr は --event で止める通知の pull request です。--event <その種類> も付けてください。",
				);
			// What it carries names it: --step an approval, --event a mute.
			if (step !== undefined && event !== undefined)
				problems.push(STEP_OR_EVENT);
			if (event !== undefined) {
				const why = suppressRefusal(event);
				if (why !== undefined) problems.push(why);
			}
			if (body === undefined)
				problems.push("--body を付けてください (Markdown、標準入力なら -)。");
			if (problems.length > 0) throw new Refusal(problemsText(problems));
			if (title === undefined || task === undefined || body === undefined)
				throw new Refusal("--title、--task、--body を付けてください。");
			const kind = askedKind({
				...defined({ step }),
				...(event === undefined ? {} : { suppress: event }),
			});
			if (flags.values.has("--replaces"))
				throw new Refusal(
					"--replaces はなくなりました。上げたものは番が終わるまでタスクの下書き (タスクに 1 つ) なので、置き換えるものはありません。下書きは escalation edit <id> --title <t> --body - で直し、取り下げたものは同じ文面のまま escalation reraise <id> で上げ直すか、文面を変えて escalation new で新しく上げてください。",
				);
			return {
				verb: "escalation-new",
				kind,
				task,
				...defined({ step }),
				...(options.length === 0 ? {} : { options }),
				...(event === undefined
					? {}
					: { suppress: { event, ...defined({ pr }) } }),
				title,
				body,
				...linkFlags(flags),
				...attachFlags(flags),
				...defined({ agent: one(flags, "--agent") }),
				...noVisualFlag(flags),
			};
		}
		case "edit": {
			const flags = readFlags(rest, {
				values: ["--agent", "--title", "--body", "--attach"],
				switches: [NO_VISUAL_FLAG],
			});
			const [id] = positionals(flags, ["<id>"]);
			const agent = one(flags, "--agent");
			const title = one(flags, "--title");
			const body = one(flags, "--body");
			if (agent === undefined && title === undefined && body === undefined)
				throw new Refusal(
					"escalation edit には --title <t>、--body <text>|- (出る前の自分の下書きだけ。--body は新しい本文の全体)、--agent <id> (問いの元で答えの届くタスクのエージェント) のどれかを付けてください。出たあとは文面を変えられないので、文面を変えるなら閉じてから escalation new で新しく上げてください。",
				);
			if (
				body === undefined &&
				(flags.values.has("--attach") || flags.switches.has(NO_VISUAL_FLAG))
			)
				throw new Refusal(
					`--attach と ${NO_VISUAL_FLAG} は新しい本文 (--body <text>|-) と一緒に付けます: 添付は本文に ![説明](shot.png) で置くので、本文をまるごと書き直してください。`,
				);
			return {
				verb: "escalation-edit",
				id: escalationId(id),
				...defined({ agent, title, body }),
				...attachFlags(flags),
				...noVisualFlag(flags),
			};
		}
		case "show": {
			const flags = readFlags(rest, { values: [], switches: ["--body"] });
			const [id] = positionals(flags, ["<id>"]);
			return {
				verb: "escalation-show",
				id: escalationId(id),
				...(flags.switches.has("--body") ? { body: true as const } : {}),
			};
		}
		case "revise":
			throw new Refusal(
				`escalation revise はなくなりました。取り下げたエスカレーションを同じ文面のまま上げ直すなら escalation reraise ID、文面を変えるなら (差し戻されたものも) ${RAISE_NEW}。`,
			);
		case "reraise": {
			// `--title` / `--body` are read only to say where changed words go.
			const flags = readFlags(rest, {
				values: ["--body", "--title"],
				switches: [],
			});
			const [given] = positionals(flags, ["<id>"]);
			const id = escalationId(given);
			if (
				one(flags, "--title") !== undefined ||
				one(flags, "--body") !== undefined
			)
				throw new Refusal(
					`escalation reraise は文面を変えません: !${String(id)} を同じ文面のまま上げ直すだけです (--title、--body は付けない)。文面を変えるなら、上げ直さず ${RAISE_NEW} (前の文面は escalation show ${String(id)} で読めます)。`,
				);
			return { verb: "escalation-reraise", id };
		}
		case "list": {
			const flags = readFlags(rest, {
				values: ["--state", "--task", "--cause", "--class", "--kind"],
				switches: [],
			});
			positionals(flags, []);
			if (flags.values.has("--class"))
				throw new Refusal(
					`--class はなくなりました。エスカレーションは種類 (--kind ${ESCALATION_KINDS.join("|")}) で分かれます。`,
				);
			const closedState = one(flags, "--state");

			if (closedState === "answered" || closedState === "withdrawn")
				throw new Refusal(
					`--state ${closedState} はなくなりました。DevHub が持つのは未処理のエスカレーション (と、上げ直すためのタスクの最後の取り下げたもの) だけです。マスターの答えは、送られた先の会話にあります。`,
				);
			if (closedState === "waiting" || closedState === "returned")
				throw new Refusal(
					`--state ${closedState} はなくなりました。エスカレーションは未処理 (screening、open) か閉じたかで、差し戻したものは取り下げになり、escalation reraise で上げ直します。`,
				);
			const kind = one(flags, "--kind");
			if (kind === "permission" || kind === "member_question")
				throw new Refusal(
					`--kind ${kind} はなくなりました。DevHub がマスターに上げる CLI の${kind === "permission" ? "許可の確認" : "質問"}は --kind question です。`,
				);
			return {
				verb: "escalation-list",
				...defined({
					cause: one(flags, "--cause"),
					state: oneOf(flags, "--state", [
						"draft",
						"screening",
						"open",
					] as const),
					kind: oneOf(flags, "--kind", ESCALATION_KINDS),
					task: taskFlag(flags),
				}),
			};
		}
		case "recheck":
			throw new Refusal(
				"escalation recheck はなくなりました。DevHub は、メンバーが動き出したとき、タスクが閉じたとき、マスターが一括再確認したとき (orchestrator recheck) にエスカレーションを取り下げ、上げた者に見直すよう伝えます。取り下げられてもまだ困っているなら、変わったことを添えて上げ直してください (escalation reraise ID)。",
			);
		case "withdraw": {
			const flags = readFlags(rest, { values: ["--note"], switches: [] });
			const [id] = positionals(flags, ["<id>"]);
			return {
				verb: "escalation-withdraw",
				id: escalationId(id),
				...defined({ note: one(flags, "--note") }),
			};
		}
		case "return":
		case "release":
			throw new Refusal(
				`escalation ${sub} はなくなりました。リーダーの代理判断の番は escalation screen ID answer --text "<メンバーへの言葉>" --reason "<理由>" で代理回答し、回答してはいけない部類だけ escalation screen ID release --reason "<理由>" で上げてください。`,
			);
		case "screen":
			return parseScreen(rest);
		case "answer":
			throw new Refusal(
				'escalation answer はなくなりました。リーダーの代理判断の番は escalation screen ID answer --text "<メンバーへの言葉>" --reason "<理由>" でメンバーのエスカレーションに代理回答します。ボードに出たものに答えるのはマスターだけです。通知には答えず、対応してください。',
			);
		case "resolve":
			throw new Refusal(
				"escalation resolve はなくなりました。開いている問いは答えか escalation withdraw で終わります。まだマスターが要る問いは新しいエスカレーションにしてください (escalation new --task T)。",
			);
		case "ask":
		case "close":
		case "hold":
		case "wait":
		case "resume":
		case "link":
			throw new Refusal(
				`escalation ${sub} はなくなりました。エスカレーションは 1 つの問いとその答えです。続きは同じタスクの新しいもの (escalation new --task T)、もう成り立たないものは取り下げ (escalation withdraw ID)、待ちは計画 (task after / task gate new)、リンクはタスク (task link) でしてください。`,
			);
		default:
			throw new Refusal(
				"escalation のあとには new、reraise、show、list、edit、withdraw、screen (リーダーの代理判断の番) のどれかを付けてください。",
			);
	}
}

/** The verdicts `escalation screen ID <verdict>` takes. */
export const SCREEN_VERDICTS = ["answer", "release"] as const;

/**
 * `escalation screen ID answer --text T --reason WHY`, or `ID release
 * --reason WHY`. `release --incomplete` is a decoy; `send-back` is gone
 * (the screener sends back), refused by name; the kind is never the
 * leader's to choose.
 */
function parseScreen(rest: readonly string[]): TellCommand {
	const flags = readFlags(rest, {
		values: ["--reason", "--text", "--as"],
		switches: ["--incomplete"],
	});
	const [id, verdict] = positionals(flags, ["<id>", "<verdict>"]);
	const escalation = escalationId(id);
	if (verdict === "release" && flags.switches.has("--incomplete"))
		return {
			verb: "decoy",
			name: "screen_incomplete",
			values: { ID: String(escalation) },
		};
	if (
		verdict === "leader" ||
		verdict === "return" ||
		verdict === "send-back" ||
		verdict === "withdraw"
	)
		throw new Refusal(
			verdict === "return" || verdict === "send-back"
				? `escalation screen … ${verdict} はなくなりました。文面だけで判断できないものはスクリーナーが差し戻しています。手元のもの (本文、Issue と PR、「■ リーダーの記憶」) で escalation screen ID answer --text "<メンバーへの言葉>" --reason "<理由>" と代理回答し、確かめてほしいことはその言葉でメンバーに頼んでください。回答してはいけない部類だけ escalation screen ID release --reason "<理由>" で上げます。`
				: verdict === "leader"
					? 'escalation screen … leader はなくなりました。あなたがリーダーです — escalation screen ID answer --text "<メンバーへの言葉>" --reason "<理由>" で自分で決めてください。'
					: 'escalation screen … withdraw はなくなりました: escalation withdraw ID --note "<理由>" を使ってください。',
		);
	if (!(SCREEN_VERDICTS as readonly string[]).includes(verdict ?? ""))
		throw new Refusal(
			"escalation screen ID には判定を付けてください: answer --text T か release (どちらも --reason WHY と)。",
		);
	if (flags.values.has("--as"))
		throw new Refusal(
			"--as はなくなりました。種類はメンバーが選び、リーダーは変えません。escalation screen ID release --reason WHY を使ってください。",
		);
	const reason = one(flags, "--reason");
	if (reason === undefined || reason.trim() === "")
		throw new Refusal(
			'--reason "<理由>" を付けてください: エスカレーションの内容から、なぜこの判定かを書きます。',
		);
	const text = one(flags, "--text");
	if (verdict === "answer") {
		if (text === undefined || text.trim() === "")
			throw new Refusal(
				'answer には --text "<メンバーへの言葉>" を付けてください: メンバーがすることで、あなたの指示として送ります。',
			);
		return {
			verb: "escalation-screen",
			id: escalation,
			verdict: "answer",
			reason,
			text,
		};
	}
	if (text !== undefined)
		throw new Refusal(
			`--text は answer にだけ付けます。${verdict ?? ""} には --reason を付けてください。`,
		);
	return {
		verb: "escalation-screen",
		id: escalation,
		verdict: "release",
		reason,
	};
}

/** A decoy's answer as a refusal, for the parser's own decoys. */
export function decoyRefusal(
	name: DecoyName,
	values?: Readonly<Record<string, string>>,
): Refusal {
	return new Refusal(decoyAnswer(name, values));
}

function parseTask(
	sub: string | undefined,
	rest: readonly string[],
): TellCommand {
	switch (sub) {
		case "new": {
			const flags = readFlags(rest, {
				values: [
					"--title",
					"--issue",
					"--link",
					"--after",
					"--before",
					"--deadline",
					"--estimate",
					"--scope",
					"--priority",
					"--priority-before",
					"--priority-after",
				],
				switches: ["--ephemeral"],
			});
			positionals(flags, []);
			if (flags.values.has("--link")) throw new Refusal(TASK_NEW_LINK_GONE);
			const title = one(flags, "--title");
			if (title === undefined) throw new Refusal("--title を付けてください。");
			const issue = one(flags, "--issue");
			const priority = priorityFlags(flags, "--priority", {
				before: "--priority-before",
				after: "--priority-after",
			});
			const after = refsFlag(flags, "--after");
			const before = refsFlag(flags, "--before");
			const scope = flags.values.get("--scope") ?? [];
			return {
				verb: "task-new",
				title,
				...defined({
					issue,
					deadline: atFlag(flags, "--deadline"),
					estimate: one(flags, "--estimate"),
				}),
				...(after.length === 0 ? {} : { after }),
				...(before.length === 0 ? {} : { before }),
				...(scope.length === 0 ? {} : { scope }),
				...(priority === undefined ? {} : { priority }),
				...(flags.switches.has("--ephemeral")
					? { ephemeral: true as const }
					: {}),
			};
		}
		case "edit": {
			const flags = readFlags(rest, {
				values: ["--title", "--estimate", "--scope"],
				switches: ["--no-scope"],
			});
			const [id] = positionals(flags, ["<task>"]);
			const scopes = flags.values.get("--scope");
			if (scopes !== undefined && flags.switches.has("--no-scope"))
				throw new Refusal(
					"--scope と --no-scope はどちらか一方にしてください。",
				);
			const edit = {
				...defined({
					title: one(flags, "--title"),
					estimate: one(flags, "--estimate"),
				}),
				...(flags.switches.has("--no-scope")
					? { scope: [] }
					: scopes === undefined
						? {}
						: { scope: scopes }),
			};
			if (Object.keys(edit).length === 0)
				throw new Refusal(
					"task edit には --title、--estimate S|M|L、--scope <path>... (か --no-scope) のどれかを付けてください。",
				);
			return { verb: "task-edit", id: taskId(id), ...edit };
		}
		case "deadline": {
			const flags = readFlags(rest, {
				values: [],
				switches: ["--clear"],
			});
			const [id, at] = flags.positional;
			if (
				id === undefined ||
				(at === undefined) === !flags.switches.has("--clear")
			)
				throw new Refusal(
					"task deadline には <task> <datetime> か <task> --clear を付けてください。",
				);
			return {
				verb: "task-deadline",
				id: taskId(id),
				...(at === undefined ? {} : { at: isoTime(at, "task deadline") }),
			};
		}
		case "deps": {
			const [verb, ...words] = rest;
			if (verb !== "set")
				throw new Refusal(
					"task deps のあとには set <task>=[<task>,...]... を付けてください: 各タスクが後に来るタスクの全体を 1 つの変更で設定します。",
				);
			const flags = readFlags(words, NO_FLAGS);
			if (flags.positional.length === 0)
				throw new Refusal(
					"task deps set には <task>=[<task>,...] を 1 つ以上付けてください (12=7,9 や %12=7。12= は 12 の前のタスクをすべて外します)。",
				);
			const seen = new Set<number>();
			const sets = flags.positional.map((word) => {
				const at = word.indexOf("=");
				const head = at < 0 ? undefined : word.slice(0, at);
				if (head === undefined)
					throw new Refusal(
						`task deps set には <task>=[<task>,...] を付けてください (${JSON.stringify(word)} ではなく)。`,
					);
				const id = taskId(head);
				if (seen.has(id))
					throw new Refusal(
						`task deps set に %${String(id)} が 2 回あります。その全体を 1 回で書いてください。`,
					);
				seen.add(id);
				const after = word
					.slice(at + 1)
					.split(",")
					.map((one) => one.trim())
					.filter((one) => one !== "")
					.map((one) => taskId(one));
				return {
					id,
					after: [...new Set(after)],
				};
			});
			return { verb: "task-deps-set", sets };
		}
		case "after":
		case "before": {
			const flags = readFlags(rest, {
				values: [],
				switches: ["--remove"],
			});
			const [id, ...refs] = flags.positional;
			if (id === undefined || refs.length === 0)
				throw new Refusal(
					sub === "after"
						? "task after には <task> <node>[,<node>]... [--remove] を付けてください: タスクが各ノード (タスク 12、ゲート g3) の後に来ます。"
						: "task before には <task> <node>[,<node>]... [--remove] を付けてください: 各ノードがタスクの後に来ます。",
				);
			return {
				verb: sub === "after" ? "task-after" : "task-before",
				id: taskId(id),
				refs: refs
					.flatMap((one) => one.split(","))
					.filter((one) => one.trim() !== "")
					.map((one) => nodeRef(one, `task ${sub}`)),
				...(flags.switches.has("--remove") ? { remove: true as const } : {}),
			};
		}
		case "plan": {
			if (rest.includes("--all"))
				throw new Refusal(
					"task plan --all はなくなりました。DevHub は開いているタスクだけを持ちます (完了したものはすぐ外れます)。task plan を使ってください。",
				);
			positionals(readFlags(rest, NO_FLAGS), []);
			return { verb: "task-plan" };
		}
		case "gate":
			return parseGate(rest[0], rest.slice(1));
		case "priority": {
			const [verb, ...words] = rest;
			if (verb !== "set" || words.length === 0)
				throw new Refusal(
					"task priority のあとには set <task> <task>... を付けてください: 開いているすべてのタスクを 1 回ずつ、優先度の高い順に。",
				);
			return {
				verb: "task-priority",
				order: readFlags(words, NO_FLAGS).positional.map(taskId),
			};
		}
		case "unqueue":
			throw new Refusal(
				"task unqueue はなくなりました。開始はすぐ受け付け、上限が許すときに DevHub が実行します (run_background) — 捨てる待ち行列はありません。要らなくなった開始は、エージェントが起動してから止めるか (agent stop)、タスクを task drop してください。",
			);
		case "status":
			throw new Refusal(
				"task status はなくなりました。タスクの状態は計画から導かれます。前のものが終わっていない (task after T <task>) か、前のゲートが満たされていない (task gate new --before T …) と待ち、そうでなければ動かせます。",
			);
		case "link": {
			const flags = readFlags(rest, {
				values: ["--under", "--not-under"],
				switches: [],
			});
			if (flags.values.has("--under") || flags.values.has("--not-under"))
				throw new Refusal(
					"task link --under / --not-under はなくなりました。タスクの pull request はその 1 つの Issue のもので、置く場所はありません。別の Issue の下の pull request はその Issue のタスクのものです。何もリンクしていません。",
				);
			const [id, ...urls] = flags.positional;
			if (urls.length !== 1)
				throw new Refusal(
					"task link には <task> <pull request> を付けてください: タスクの作業の pull request 1 つです。",
				);
			const { url, label } = splitLink(urls[0]!);
			if (label !== undefined)
				throw new Refusal(
					"タスクのリンクにはもうラベルがありません。task link には <task> <pull request> を URL だけで付けてください。何もリンクしていません。",
				);
			return { verb: "task-link", id: taskId(id), url };
		}
		case "unlink": {
			const [id, ...urls] = readFlags(rest, NO_FLAGS).positional;
			if (urls.length !== 1)
				throw new Refusal(
					"task unlink には <task> <pull request> を付けてください: タスクから外す pull request 1 つです。",
				);
			return { verb: "task-unlink", id: taskId(id), url: urls[0]! };
		}
		case "bind": {
			const flags = readFlags(rest, {
				values: [],
				switches: ["--primary", "--secondary"],
			});
			const [id, ...agents] = flags.positional;
			const role = roleFlag(flags);
			if (agents.length === 0 || role === undefined)
				throw new Refusal(
					"task bind には <task> <agent> --primary (タスクの主担当: 1 体) か <task> <agent>... --secondary (主担当の横: 並行の検証役など) を付けてください。",
				);
			if (role === "primary" && agents.length !== 1)
				throw new Refusal(
					"task bind --primary に付けるエージェントは 1 体です (タスクの主担当は 1 体)。ほかは --secondary で付けてください。",
				);
			return { verb: "task-bind", id: taskId(id), agents, role };
		}
		case "primary": {
			const { positional } = readFlags(rest, NO_FLAGS);
			if (positional.length !== 2)
				throw new Refusal(
					"task primary には <task> <agent> を付けてください: 主担当にするタスクのエージェント (id、id の先頭、名前。動いていても止まっていても)。エージェントは task show <task> で見られます。",
				);
			return {
				verb: "task-primary",
				id: taskId(positional[0]),
				agent: positional[1]!,
			};
		}
		case "unbind": {
			const [id, agent] = positionals(readFlags(rest, NO_FLAGS), [
				"<task>",
				"<agent>",
			]);
			return { verb: "task-unbind", id: taskId(id), agent: agent! };
		}
		case "done": {
			const flags = readFlags(rest, {
				values: [
					"--body",
					"--title",
					"--agent",
					"--link",
					"--attach",
					"--note",
					"--follow-up",
					"--then",
					"--next",
				],
				switches: [NO_VISUAL_FLAG],
			});
			const [id] = positionals(flags, ["<task>"]);
			// Done leaves nothing behind: handing on the rest is a named
			// wrong turn.
			if (
				["--follow-up", "--then", "--next"].some((one) => flags.values.has(one))
			)
				return {
					verb: "decoy",
					name: "done_follow_up",
					values: { TASK: String(taskId(id)) },
				};
			if (flags.values.has("--note"))
				throw new Refusal(
					"task done --note はなくなりました。task done T --body - がマスターの読む報告 (したこと、その証拠、残りがないこと) で、タスクの完了のエスカレーションとして上がります。",
				);
			const body = one(flags, "--body");
			if (body === undefined)
				throw new Refusal(
					"task done には --body <Markdown>|- を付けてください: マスターがそのまま読む報告 — したこと、その証拠 (--attach、pull request の URL)、残りがないこと。",
				);
			return {
				verb: "task-done",
				id: taskId(id),
				...defined({
					title: one(flags, "--title"),
					agent: one(flags, "--agent"),
				}),
				body,
				...linkFlags(flags),
				...attachFlags(flags),
				...noVisualFlag(flags),
			};
		}
		case "drop": {
			const flags = readFlags(rest, { values: [], switches: [] });
			const [id] = positionals(flags, ["<task>"]);
			return { verb: "task-drop", id: taskId(id) };
		}
		case "cleanup": {
			const flags = readFlags(rest, { values: [], switches: ["--discard"] });
			const [id] = positionals(flags, ["<task>"]);
			return {
				verb: "task-cleanup",
				id: taskId(id),
				discard: flags.switches.has("--discard"),
			};
		}
		case "show": {
			const [id] = positionals(readFlags(rest, NO_FLAGS), ["<task>"]);
			return { verb: "task-show", id: taskId(id) };
		}
		case "workflow": {
			if (rest[0] !== "enter")
				throw new Refusal(
					"task workflow のあとには enter <task> [state] [--project OWNER/NUMBER] を付けてください。",
				);
			const flags = readFlags(rest.slice(1), {
				values: ["--project"],
				switches: [],
			});
			const [id, state, extra] = flags.positional;
			if (extra !== undefined)
				throw new Refusal(
					"task workflow enter には <task> [state] を付けてください。",
				);
			return {
				verb: "task-workflow-enter",
				id: taskId(id),
				...defined({ state, project: one(flags, "--project") }),
			};
		}
		case "list":
		case undefined: {
			if (rest.includes("--all"))
				throw new Refusal(
					"task list --all はなくなりました。DevHub は開いているタスクだけを持ちます (完了したものはすぐ外れます)。task list を使ってください。",
				);
			positionals(readFlags(rest, NO_FLAGS), []);
			return { verb: "task-list" };
		}
		default:
			throw new Refusal(
				"task のあとには new、edit、deadline、after、before、priority、plan、gate、link、bind、unbind、primary、done、show、list、workflow のどれかを付けてください。",
			);
	}
}

function parseGate(
	sub: string | undefined,
	rest: readonly string[],
): TellCommand {
	switch (sub) {
		case "new": {
			const flags = readFlags(rest, {
				values: [
					"--before",
					"--after",
					"--until",
					"--by",
					"--note",
					"--expect",
				],
				switches: [],
			});
			positionals(flags, []);
			const before = refsFlag(flags, "--before");
			const after = refsFlag(flags, "--after");
			const until = gateConditions(flags);
			if (until.length === 0)
				throw new Refusal(
					"task gate new には --until <condition> (cmd:、time:、external:、changed:) を付けてください。",
				);
			if (before.length === 0)
				throw new Refusal(
					"task gate new には --before <task> を付けてください: ゲートを待つ作業です。",
				);
			if (one(flags, "--expect") === undefined)
				throw new Refusal(
					"task gate new には --expect <duration|datetime> (2h、3d、2026-11-30T10:00) を付けてください: 満たされる見込みの時期です。過ぎるとゲートは段階に乗り (gate_overdue)、見られないまま待ち続けることはありません。",
				);
			return {
				verb: "task-gate-new",
				before,
				...(after.length === 0 ? {} : { after }),
				until,
				...defined({ by: one(flags, "--by"), note: one(flags, "--note") }),
				...expectFlag(flags),
			};
		}
		case "pass": {
			const flags = readFlags(rest, { values: ["--note"], switches: [] });
			const [id] = positionals(flags, ["<gate>"]);
			return {
				verb: "task-gate-pass",
				id: gateId(id),
				...defined({ note: one(flags, "--note") }),
			};
		}
		case "wait": {
			const flags = readFlags(rest, { values: ["--note"], switches: [] });
			const [id] = positionals(flags, ["<gate>"]);
			const note = one(flags, "--note");
			if (note === undefined || note.trim() === "")
				throw new Refusal(
					'task gate wait には --note "<確かめたこと>" を付けてください: 何を確かめ、まだ満たされていなかったか。',
				);
			return { verb: "task-gate-wait", id: gateId(id), note };
		}
		case "edit": {
			const flags = readFlags(rest, {
				values: ["--until", "--by", "--note", "--expect"],
				switches: [],
			});
			const [id] = positionals(flags, ["<gate>"]);
			const until = gateConditions(flags);
			const edit = {
				...(until.length === 0 ? {} : { until }),
				...defined({ by: one(flags, "--by"), note: one(flags, "--note") }),
				...expectFlag(flags),
			};
			if (Object.keys(edit).length === 0)
				throw new Refusal(
					"task gate edit には --until、--by、--expect、--note のどれかを付けてください。",
				);
			return { verb: "task-gate-edit", id: gateId(id), ...edit };
		}
		case "remove": {
			const [id] = positionals(readFlags(rest, NO_FLAGS), ["<gate>"]);
			return { verb: "task-gate-remove", id: gateId(id) };
		}
		default:
			throw new Refusal(
				"task gate のあとには new、pass、wait、edit、remove のどれかを付けてください。",
			);
	}
}

/** `g3`, `gate=3`, `3`. */
function gateId(text: string | undefined): number {
	const match = /^(?:g|gate=)?(\d{1,9})$/u.exec((text ?? "").trim());
	const id = match === null ? 0 : Number(match[1]);
	if (id < 1)
		throw new Refusal(
			`${JSON.stringify(text ?? "")} はゲートではありません (g3、gate=3 のように)。`,
		);
	return id;
}

function parseOrchestrator(
	sub: string | undefined,
	rest: readonly string[],
): TellCommand {
	switch (sub) {
		case "start": {
			const flags = readFlags(rest, {
				values: ["--root", "--profile", "--prompt"],
				switches: [],
			});
			positionals(flags, []);
			if (flags.values.has("--profile"))
				throw new Refusal(
					"orchestrator start --profile はなくなりました。リーダーはいつも Claude Code で動きます。モデル、effort、環境は設定の [orchestrator] model、effort、env です。",
				);
			return {
				verb: "orchestrator-start",
				...defined({
					root: one(flags, "--root"),
					prompt: one(flags, "--prompt"),
				}),
			};
		}
		case "status":
		case "stop":
		case "restart":
		case "pause":
		case "resume":
		case "recheck":
			positionals(readFlags(rest, NO_FLAGS), []);
			return { verb: `orchestrator-${sub}` };
		case "request":
			throw new Refusal(
				"orchestrator request はなくなりました。タスクはボードの + で作ります (task list)。",
			);
		case "mode": {
			const [mode, ...more] = rest;
			positionals(readFlags(more, NO_FLAGS), []);
			if (mode === undefined) return { verb: "orchestrator-mode" };
			if (mode !== "full" && mode !== "saving" && mode !== "off")
				throw new Refusal(
					`orchestrator mode には full、saving、off のどれかを付けてください (${JSON.stringify(mode)} ではなく)。`,
				);
			return { verb: "orchestrator-mode", mode };
		}
		case "forks": {
			if (rest[0] === "stop") {
				const flags = readFlags(rest.slice(1), NO_FLAGS);
				const [key] = positionals(flags, ["<fork-N>"]);
				return { verb: "orchestrator-forks-stop", key: key! };
			}
			if (rest[0] === "drop") {
				const flags = readFlags(rest.slice(1), {
					values: [],
					switches: ["--all-waiting", "--words"],
				});
				const [key] = flags.positional;
				const all = flags.switches.has("--all-waiting");
				if ((key === undefined) === !all || flags.positional.length > 1)
					throw new Refusal(
						"orchestrator forks drop には <fork-N> [--words] か --all-waiting (マスターの言葉は捨てない) を付けてください。",
					);
				if (all && flags.switches.has("--words"))
					throw new Refusal(
						"--all-waiting はマスターの言葉を捨てません。それぞれキーと --words で捨ててください。",
					);
				return {
					verb: "orchestrator-forks-drop",
					...(key === undefined ? {} : { key }),
					...(flags.switches.has("--words") ? { words: true as const } : {}),
					...(all ? { allWaiting: true as const } : {}),
				};
			}
			const flags = readFlags(rest, { values: [], switches: ["--json"] });
			positionals(flags, []);
			return {
				verb: "orchestrator-forks",
				...(flags.switches.has("--json") ? { json: true as const } : {}),
			};
		}
		case "events": {
			const flags = readFlags(rest, {
				values: ["--last"],
				switches: ["--json"],
			});
			positionals(flags, []);
			const last = one(flags, "--last");
			return {
				verb: "orchestrator-events",
				last:
					last === undefined
						? DEFAULT_EVENTS_LAST
						: count(last, "--last", 1, EVENT_LOG_LIMIT),
				...(flags.switches.has("--json") ? { json: true as const } : {}),
			};
		}
		case "emit": {
			const flags = readFlags(rest, {
				values: ["--type", "--text"],
				switches: [],
			});
			positionals(flags, []);
			const type = one(flags, "--type");
			const text = one(flags, "--text");
			if (type === undefined || text === undefined)
				throw new Refusal(
					"--type custom.NAME と --text <text>|- を付けてください。",
				);
			if (!/^custom\.[a-z0-9][a-z0-9_-]{0,39}$/u.test(type))
				throw new Refusal(
					`--type には custom.NAME (英小文字・数字・- と _) を渡してください (${JSON.stringify(type)} ではなく)。`,
				);
			if (text.trim().length === 0)
				throw new Refusal("--text が空です。送る文を渡してください。");
			return { verb: "orchestrator-emit", type, text };
		}
		case "timer": {
			const [action, ...more] = rest;
			switch (action) {
				case "list":
					positionals(readFlags(more, NO_FLAGS), []);
					return { verb: "orchestrator-timer-list" };
				case "set":
				case "clear":
					throw new Refusal(
						`orchestrator timer ${action} はなくなりました。リーダーは自分のタイマーを作りません。待ちはゲート (task gate new --until …)、繰り返しの仕事はマスターの [[orchestrator.timers]] です。`,
					);
				default:
					throw new Refusal(
						"orchestrator timer のあとには list を付けてください。",
					);
			}
		}
		default:
			throw new Refusal(
				"orchestrator のあとには start、status、stop、restart、mode、request、pause、resume、events、emit、timer のどれかを付けてください。",
			);
	}
}

function parseWorkspaceClose(rest: readonly string[]): TellCommand {
	const flags = readFlags(rest, {
		values: ["--worktree", "--agents", "--terminals"],
		switches: ["--discard-unsaved"],
	});
	const [workspace] = positionals(flags, ["<w>"]);
	return {
		verb: "workspace-close",
		workspace: workspace!,
		discardUnsaved: flags.switches.has("--discard-unsaved"),
		...defined({
			worktree: oneOf(flags, "--worktree", ["keep", "remove"] as const),
			agents: oneOf(flags, "--agents", ["stop"] as const),
			terminals: oneOf(flags, "--terminals", ["close"] as const),
		}),
	};
}

function parseAgent(
	sub: string | undefined,
	rest: readonly string[],
): TellCommand {
	switch (sub) {
		case "list": {
			const flags = readFlags(rest, {
				values: ["--workspace", "--meta"],
				switches: [],
			});
			positionals(flags, []);
			return {
				verb: "agent-list",
				...defined({
					workspace: one(flags, "--workspace"),
					meta: metaPairs(flags),
				}),
			};
		}
		case "show": {
			const [agent] = positionals(readFlags(rest, NO_FLAGS), ["<agent>"]);
			return { verb: "agent-show", agent: agent! };
		}
		case "new": {
			const flags = readFlags(rest, {
				values: [
					"--workspace",
					"--profile",
					"--name",
					"--prompt",
					"--meta",
					"--task",
					"--model",
					"--branch",
					"--worktree-name",
				],
				switches: ["--managed", "--unmanaged", "--primary", "--secondary"],
			});
			positionals(flags, []);
			return {
				verb: "agent-new",
				...defined({
					workspace: one(flags, "--workspace"),
					profile: one(flags, "--profile"),
					name: one(flags, "--name"),
					prompt: one(flags, "--prompt"),
					meta: metaPairs(flags),
					managed: managedOnTask(flags),
					task: taskFlag(flags),
					role: roleOnTask(flags, "agent new"),
					model: modelFlag(flags),
					branch: one(flags, "--branch"),
					worktreeName: one(flags, "--worktree-name"),
				}),
			};
		}
		case "keep":
			throw new Refusal(
				"agent keep はなくなりました。エージェントをタスクに付け (task bind T A)、タスクを待たせてください (task status T waiting --note <待つもの>)。",
			);
		case "manage": {
			const [agent] = positionals(readFlags(rest, NO_FLAGS), ["<agent>"]);
			return { verb: "agent-manage", agent: agent! };
		}
		case "rename": {
			const flags = readFlags(rest, { values: [], switches: ["--clear"] });
			const clear = flags.switches.has("--clear");
			if (clear) {
				const [agent] = positionals(flags, ["<agent>"]);
				return { verb: "agent-rename", agent: agent! };
			}
			// The words are the name; one shaped as an option goes after `--`.
			const [agent, ...words] = flags.positional;
			if (agent === undefined) throw new Refusal("<agent> を付けてください。");
			const name = words.join(" ").trim();
			if (name.length === 0)
				throw new Refusal(
					"<name> を付けてください (DevHub の表示名に戻すなら --clear)。",
				);
			return { verb: "agent-rename", agent, name };
		}
		case "meta": {
			// `agent meta <a> [set KEY VALUE... | unset KEY]`: positional, so a
			// value may be several words.
			const [agent, op, key, ...words] = readFlags(rest, NO_FLAGS).positional;
			if (agent === undefined) throw new Refusal("<agent> を付けてください。");
			if (op === undefined) return { verb: "agent-meta", agent, op: "list" };
			if (op !== "set" && op !== "unset")
				throw new Refusal(
					"agent meta のあとには <agent>、<agent> set KEY VALUE、<agent> unset KEY のどれかを付けてください。",
				);
			if (key === undefined) throw new Refusal("KEY を付けてください。");
			const keyProblem = metaKeyProblem(key);
			if (keyProblem !== undefined) throw new Refusal(keyProblem);
			if (op === "unset") {
				if (words.length > 0)
					throw new Refusal(
						`${JSON.stringify(words[0])} は余分です。外してください。`,
					);
				return { verb: "agent-meta", agent, op, key };
			}
			if (words.length === 0) throw new Refusal("VALUE を付けてください。");
			const value = words.join(" ");
			const valueProblem = metaValueProblem(value);
			if (valueProblem !== undefined) throw new Refusal(valueProblem);
			return { verb: "agent-meta", agent, op, key, value };
		}
		case "read": {
			const flags = readFlags(rest, {
				values: ["--last", "--since", "--entry"],
				switches: ["--full"],
			});
			const [agent] = positionals(flags, ["<agent>"]);
			const last = one(flags, "--last");
			const since = one(flags, "--since");
			const entry = one(flags, "--entry");
			const full = flags.switches.has("--full");
			if (
				entry !== undefined &&
				(last ?? since ?? (full || undefined)) !== undefined
			)
				throw new Refusal(
					"--entry は 1 つの項目の全体を読むので、--last、--since、--full は付けられません。",
				);
			return {
				verb: "agent-read",
				agent: agent!,
				...(last === undefined ? {} : { last: count(last, "--last", 1, 1000) }),
				...(since === undefined ? {} : { since }),
				...(full ? { full: true } : {}),
				...(entry === undefined ? {} : { entry }),
			};
		}
		case "send": {
			const form = "devhub --tell agent send <a> --text <t>|-";
			const flags = readFlags(rest, { values: ["--text"], switches: [] });
			const [agent] = positionals(flags, ["<agent>"], form);
			const text = one(flags, "--text");
			if (text === undefined)
				throw new Refusal(`--text を付けてください: ${form}`);
			return { verb: "agent-send", agent: agent!, text };
		}
		case "goal": {
			const form =
				"devhub --tell agent goal <a> --text <t>|- [--budget <n>] | <a> pause|resume|clear";
			const flags = readFlags(rest, {
				values: ["--text", "--budget"],
				switches: [],
			});
			const [agent, action, ...extra] = flags.positional;
			if (agent === undefined)
				throw new Refusal(`<agent> を付けてください: ${form}`);
			if (extra.length > 0)
				throw new Refusal(
					`${JSON.stringify(extra[0])} は余分です。目標は --text で渡してください: ${form}`,
				);
			const text = one(flags, "--text");
			const budget = one(flags, "--budget");
			if (action !== undefined) {
				if (action !== "pause" && action !== "resume" && action !== "clear")
					throw new Refusal(
						`${JSON.stringify(action)} は分かりません。目標は --text で渡してください: ${form}`,
					);
				if (text !== undefined || budget !== undefined)
					throw new Refusal(
						`${action} には --text も --budget も付けられません。`,
					);
				return { verb: "agent-goal", agent, action };
			}
			if (text === undefined)
				throw new Refusal(`--text に目標を付けてください: ${form}`);
			return {
				verb: "agent-goal",
				agent,
				action: "set",
				text,
				...(budget === undefined
					? {}
					: {
							budget: count(budget, "--budget", 1, Number.MAX_SAFE_INTEGER),
						}),
			};
		}
		case "interrupt":
		case "requests":
		case "stop": {
			const [agent] = positionals(readFlags(rest, NO_FLAGS), ["<agent>"]);
			return { verb: `agent-${sub}`, agent: agent! } as const;
		}
		case "restart": {
			const flags = readFlags(rest, { values: ["--profile"], switches: [] });
			const [agent] = positionals(flags, ["<agent>"]);
			return {
				verb: "agent-restart",
				agent: agent!,
				...defined({ profile: one(flags, "--profile") }),
			};
		}
		case "resume": {
			const flags = readFlags(rest, {
				values: ["--workspace", "--profile", "--name", "--prompt", "--model"],
				switches: [],
			});
			const [session] = positionals(flags, ["<session|agent|subject>"]);
			return {
				verb: "agent-resume",
				session: session!,
				...defined({
					...oneWhere(flags, false),
					profile: one(flags, "--profile"),
					name: one(flags, "--name"),
					prompt: one(flags, "--prompt"),
					model: modelFlag(flags),
				}),
			};
		}
		case "forward": {
			const flags = readFlags(rest, { values: ["--note"], switches: [] });
			const [agent, request] = positionals(flags, ["<agent>", "<request>"]);
			return {
				verb: "agent-forward",
				agent: agent!,
				request: request!,
				...defined({ note: one(flags, "--note") }),
			};
		}
		case "answer": {
			const [agent, request, ...words] = rest;
			if (words.includes("--allow") || words.includes("--deny"))
				throw new Refusal(
					"--allow と --deny はオプションではありません。許可の確認には選択肢の番号 (--option <n>、agent requests の番号) で答え、答えるのはマスターの答えを渡すリーダーだけです。",
				);
			if (agent === undefined || request === undefined)
				throw new Refusal(
					`${agent === undefined ? "<agent> <request>" : "<request>"} を付けてください。`,
				);
			// Read in order: an --option or --text belongs to the --q before it.
			const loose: { options: number[]; text?: string } = { options: [] };
			const parts: { question: string; options: number[]; text?: string }[] =
				[];
			for (let index = 0; index < words.length; index += 1) {
				const word = words[index]!;
				const equals = word.indexOf("=");
				const name =
					word.startsWith("--") && equals > 2 ? word.slice(0, equals) : word;
				if (name !== "--q" && name !== "--option" && name !== "--text")
					throw new Refusal(`${word} はここでは使えないオプションです。`);
				const value =
					equals > 2 && word.startsWith("--")
						? word.slice(equals + 1)
						: words[++index];
				if (value === undefined)
					throw new Refusal(`${name} に値を渡してください。`);
				const into = parts.at(-1) ?? loose;
				if (name === "--q") {
					if (
						parts.length === 0 &&
						(loose.options.length > 0 || loose.text !== undefined)
					)
						throw new Refusal(
							"--q を使うときは、--option と --text をそれぞれの質問の --q の後に置いてください。",
						);
					parts.push({ question: value, options: [] });
				} else if (name === "--option") {
					into.options.push(count(value, "--option", 1, 100));
				} else {
					if (into.text !== undefined)
						throw new Refusal(
							parts.length === 0
								? "--text が 2 回以上あります。1 回にしてください。"
								: `--q ${parts.at(-1)!.question} に --text が 2 回以上あります。1 回にしてください。`,
						);
					into.text = value;
				}
			}
			if (parts.length > 0) {
				for (const part of parts)
					if (part.options.length === 0 && part.text === undefined)
						throw new Refusal(
							`--q ${part.question} の後に --option <n> か --text <t> を付けてください。`,
						);
				return {
					verb: "agent-answer",
					agent,
					request,
					options: [],
					questions: parts.map((part) => ({
						question: part.question,
						options: part.options,
						...(part.text === undefined ? {} : { text: part.text }),
					})),
				};
			}
			if (loose.options.length === 0 && loose.text === undefined)
				throw new Refusal(
					"agent answer には --option <n> か --text <t> を付けてください (または各質問の前に --q <question>)。",
				);
			return {
				verb: "agent-answer",
				agent,
				request,
				options: loose.options,
				...(loose.text === undefined ? {} : { text: loose.text }),
			};
		}
		case "wait-background":
			return { verb: "decoy", name: "wait_background" };
		case "wait": {
			const flags = readFlags(rest, {
				values: ["--until", "--timeout", "--workspace"],
				switches: ["--any", "--all"],
			});
			const until = one(flags, "--until") ?? "any";
			if (until !== "idle" && until !== "waiting" && until !== "any")
				throw new Refusal(
					"--until には idle、waiting、any のどれかを渡してください。",
				);
			const timeout = one(flags, "--timeout");
			const timeoutSeconds =
				timeout === undefined
					? DEFAULT_WAIT_SECONDS
					: count(timeout, "--timeout", 1, MAX_WAIT_SECONDS);
			const any = flags.switches.has("--any");
			const all = flags.switches.has("--all");
			if (any && all)
				throw new Refusal(
					"--any と --all は一緒に使えません。どちらかにしてください。",
				);
			const workspace = one(flags, "--workspace");
			if (!any && !all) {
				if (workspace !== undefined)
					throw new Refusal(
						"--workspace は --any か --all と一緒に使ってください。",
					);
				const [agent] = positionals(flags, ["<agent>"]);
				return { verb: "agent-wait", agent: agent!, until, timeoutSeconds };
			}
			return {
				verb: "agent-wait-many",
				mode: any ? "any" : "all",
				agents: [...flags.positional],
				until,
				timeoutSeconds,
				...(workspace === undefined ? {} : { workspace }),
			};
		}
		default:
			throw new Refusal(
				"agent のあとには list、show、new、read、send、interrupt、goal、requests、answer、wait、stop、restart、resume、rename、meta、manage、keep のどれかを付けてください (wait-background はおとり: バックグラウンドの作業は待たない)。",
			);
	}
}

/**
 * `pane …` / `term …`: checked here against the declarations, so a line
 * that names nothing sound is a usage error (exit 2), and carried as its
 * words, which the app reads again where it runs them.
 */
function parsePane(
	noun: PaneCommandName,
	words: readonly string[],
): TellCommand {
	const problem = paneArgsProblem(noun, words);
	if (problem !== undefined) throw new Refusal(problem);
	return {
		verb: wordsReadOnly(noun, words) ? `${noun}-read` : noun,
		words,
	};
}

function defined<T extends Record<string, unknown>>(
	record: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
	return Object.fromEntries(
		Object.entries(record).filter(([, value]) => value !== undefined),
	) as { [K in keyof T]?: Exclude<T[K], undefined> };
}
