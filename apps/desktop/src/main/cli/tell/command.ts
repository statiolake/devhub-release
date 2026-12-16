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

import { isSecretName } from "../../../model/config.js";
import {
	TERMINAL_ACCESSES,
	type TerminalAccess,
} from "../../../model/terminalModes.js";
import { TERMINAL_ACCESS } from "../../../model/terminalModes.js";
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
	KIND_CARDS,
	STEP_OR_EVENT,
	suppressRefusal,
	type AskedKind,
	type EscalationKind,
} from "../../../model/escalations.js";
import { decoyAnswer } from "../../../model/decoys.js";
import {
	BUG_REPORT_IS,
	ESCALATION_IS,
	askHow,
	helpColumn,
	type DecoyName,
} from "../../../model/ruleCards.js";
import { parseNodeRef, type NodeRef } from "../../../model/plan.js";
import type { PriorityPlace } from "../../../model/priority.js";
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
	DECISION_KINDS,
	type DecisionKind,
} from "../../orchestrator/decisions.js";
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
	/** `sure <confirm-id>`: the held command, confirmed (`confirmations.ts`). */
	| { readonly verb: "sure"; readonly id: string }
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
			readonly presentation?: "gui" | "tui";
			readonly meta?: readonly AgentMetaPair[];
			/** `--managed` / `--unmanaged`: required, refused when missing. */
			readonly managed?: boolean;
			/** `--task T`: bound to that task from the start. */
			readonly task?: number;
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
			 * `--repo`: the code repository's GitHub URL. Absent: the caller's
			 * task's repository, else the Issue's own (`tell/service.ts`).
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
			readonly presentation?: "gui" | "tui";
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
	 * DevHub's secret store (`main/secrets/secretStore.ts`): `set` reads the
	 * value from what is piped in (`value`, filled by `request.ts`), never
	 * from the command line; `list` names them; none prints a value.
	 */
	| {
			readonly verb: "secrets-set";
			readonly name: string;
			readonly value?: string;
	  }
	| { readonly verb: "secrets-list" }
	| { readonly verb: "secrets-delete"; readonly name: string }
	/**
	 * A Workspace's ファイル送信 (`model/browserFiles.ts`): said, or set to
	 * `ask` (送る前に確かめる) or `agent` (確かめずに送る). The person's.
	 */
	| {
			readonly verb: "file-sending";
			readonly sending?: "ask" | "agent";
			readonly workspace?: string;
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
			/** `--title`, `--body`, `--add`: the raiser's draft amended (`WordsChanges`). */
			readonly title?: string;
			readonly body?: string;
			readonly addition?: string;
	  }
	| {
			/**
			 * `bug new "TITLE" [--body -] [--blocking] [--task T]`
			 * (`docs/orchestrator.md`, "Bug reports"): DevHub is wrong — no
			 * draft, no screening. Separate unless `--blocking`.
			 */
			readonly verb: "bug-new";
			readonly title: string;
			readonly body?: string;
			readonly blocking: boolean;
			/** The task it came from: the caller's own when absent. */
			readonly task?: number;
	  }
	| {
			/** `bug list [--task T]`: the open bug reports, a line each. */
			readonly verb: "bug-list";
			readonly task?: number;
	  }
	| {
			/** `bug show N`: one open bug report, whole. */
			readonly verb: "bug-show";
			readonly id: number;
	  }
	| {
			/** `bug separate N [--reason R]`: a blocking report moved to a task of its own. */
			readonly verb: "bug-separate";
			readonly id: number;
			readonly reason?: string;
	  }
	| {
			/** `bug edit N [--title T] [--body -]`: an open report's words revised, by anyone. */
			readonly verb: "bug-edit";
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
			/** `--attach`: pictures drawn under the body (`## 添付`). */
			readonly attachments?: readonly TellAttachment[];
			/** `--agent`: the task's agent the report is from, and the answer for. */
			readonly agent?: string;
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
			 * The screening leader turn's verdict on a member's escalation
			 * (`docs/orchestrator.md`, "Screening: the screener, then the leader"):
			 * released as written, sent back, or answered by the leader
			 * (`--text`: its words for the member).
			 */
			readonly verb: "escalation-screen";
			readonly id: number;
			readonly verdict: "release" | "send-back" | "answer";
			readonly reason: string;
			/** `answer --text T`: the leader's words for the task's member. */
			readonly text?: string;
			/** `answer --decision <id>`: the decision-log entry it rests on. */
			readonly decision?: string;
	  }
	| {
			readonly verb: "escalation-show";
			readonly id: number;
			readonly body?: true;
	  }
	| {
			/** A withdrawn escalation raised again (`escalation reraise`). */
			readonly verb: "escalation-reraise";
			readonly id: number;
			/** `--title`, `--body`, `--add`: what it changes (`WordsChanges`); the rest is carried. */
			readonly body?: string;
			readonly title?: string;
			readonly addition?: string;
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
			/** `decisions search <words>`: the decision log, newest first. */
			readonly verb: "decisions-search";
			readonly words: readonly string[];
			readonly task?: number;
			/** `--since 3d` (ago, ms) or a date (`at`, ms since the epoch). */
			readonly since?: { readonly agoMs: number } | { readonly at: number };
			readonly kind?: DecisionKind;
			readonly limit?: number;
	  }
	| { readonly verb: "decisions-show"; readonly id: number }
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
			readonly presentation?: "gui" | "tui";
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
	"pane / term (your Workspace's terminal: its panes and tabs, and what runs",
	"             in them; every line takes --workspace <w>; a pane is its id",
	"             (r…, from 'pane list'), focused, self, or where it is:",
	"             left, bottom-right, whole, … or t2/right for tab 2)",
	...PANE_DECLARATIONS.flatMap((declaration) =>
		(declaration.signatures ?? []).flatMap((signature) => [
			`  ${signatureText(declaration, {
				...signature,
				flags: (signature.flags ?? []).filter(
					(flag) => flag.name !== "workspace",
				),
			}).replace(/^:/u, "")}`,
			`${" ".repeat(35)}${signature.title ?? declaration.title}`,
		]),
	),
].join("\n");

const BUG_LIST_HELP = `the open bug reports, a line each (${BUG_REPORT_IS}; questions to the master are escalation list)`;
const ESCALATION_LIST_HELP = `the pending escalations (${ESCALATION_IS}; reports that DevHub is wrong are bug list)`;

export const TELL_USAGE = `devhub --tell — ask the running DevHub to do what its window does.

usage: devhub --tell [--json] [--as <name>] <subcommand> [arguments]

  --json       print the answer as JSON (for scripts and agents) instead of text
  --as <name>  for a caller DevHub did not start (Claude Desktop, a script):
               the name it is known by - what it has read for 'agent wait
               --any', and who answered in 'answered via devhub CLI by
               <name>'. Without it every such caller is one, "external".
               Refused inside DevHub, where the caller is its agent
  --help, -h   this text, wherever it stands before a --
  --           every word after it is text, whatever it looks like (a
               message starting with -); before it an option no command
               takes is refused, never read as text

  skill                            the /devhub skill (SKILL.md) for this
                                   DevHub's devhub command: an agent DevHub
                                   did not start (Claude Desktop, another
                                   tool) can read this to learn the CLI
  skill --orchestrator             the /devhub-orchestrator skill (SKILL.md)
                                   DevHub gives the orchestrator agent only:
                                   how to write the team's skill
                                   (domain knowledge only) (for an
                                   orchestrator DevHub did not start)
  skill --config                   the /devhub-config skill (SKILL.md): every
                                   settings.toml key, those refused by
                                   name, and how to check an edit
  skill --member | --terminal | --browser
                                   the on-demand skills beside /devhub: a
                                   member's work (escalations, completion
                                   reports), your terminal's panes (pane,
                                   term), DevHub's browser
  settings check [--file PATH [--as NAME] | --workspace W]
                                   read DevHub's settings.toml and the
                                   settings tree's file beside it as DevHub
                                   reads them (and W's own files of the
                                   tree; or PATH alone, read on DevHub's
                                   machine, as the file its name or NAME
                                   says, e.g. --as settings.toml): OK, or what would
                                   be refused (code, key, line) and what
                                   would not be taken. Exits non-zero when
                                   anything would be refused or not taken

Commands that start or create something take every choice as an argument:
the flags marked (required) have no default, so what you get never depends
on the person's settings or on which item is listed first. Run 'profile list'
and 'issue actions' for the values. A call missing one changes nothing and
says which flags, and their values.

workspaces
  workspace list                   list open workspaces: id, name, path,
                                   machine, branch, worktree, Issue, pull
                                   request, unresolved review conversations,
                                   CI (--json: the row tooltip's facts under
                                   "github", null when unknown, and fetchedAt)
  workspace show <w>               one workspace in detail: branch, worktree,
                                   Issue (number, title, state, url, its
                                   Projects lanes), pull request (draft,
                                   review decision), unresolved
                                   conversations, CI counts, and as of when
  workspace open <path> [--worktree <branch> [--worktree-name <folder>]]
                                   open a folder as a workspace (Cmd+Q f);
                                   with --worktree, open (making it if needed)
                                   the worktree of <branch> in the clone at
                                   <path>: a branch that is nowhere yet is
                                   started from origin's default. One that
                                   names an Issue (feature/123-x) goes in
                                   the Issue's folder, <repo>_123; one that
                                   names none (investigate-api-500s: work
                                   with no Issue yet) in <repo>_<branch>.
                                   --worktree-name puts it in the folder
                                   <folder> beside the clone, exactly, and
                                   is required from the orchestrator's side
                                   (the orchestrator, a fork, a managed
                                   agent): nothing is derived there.
                                   Without --worktree, <path> itself:
                                   nothing here reads a setting. An open
                                   workspace's id for <path> is its folder
                                   on its own machine (an SSH workspace's
                                   on its host, git run there)
  workspace manage <w>             put a workspace under the orchestrator's
                                   management (the Sidebar draws it under the
                                   Orchestrator row). A folder the
                                   orchestrator opens for its work, and one an
                                   agent is put under management in, is
                                   managed already
  workspace close <w> [--worktree keep|remove] [--agents stop]
                      [--terminals close] [--discard-unsaved]
                                   Close Workspace, as the window does. Each
                                   question its sheets would ask is a flag,
                                   required when it applies: --worktree for a
                                   worktree workspace (remove deletes the
                                   folder), --agents stop for busy agents,
                                   --terminals close for running terminals,
                                   --discard-unsaved for unsaved editors
                                   (named). Missing one: nothing is closed,
                                   and the open ones are listed. Not Scratch,
                                   not the orchestrator's, not your own
                                   workspace. If it was selected,
                                   the window selects the next row, as when a
                                   person closes it; nothing else moves

agents
  profile list                     the agent profiles, as the agent picker
                                   offers them: id, name, kind, the modes it
                                   has (--gui/--tui), the window's default
                                   one, and whether it can start here (and
                                   why not); under it what its plan has left
                                   (each window's share and reset, as 'usage'
                                   last read it) and why it cannot start a
                                   session now, whether a member may run on
                                   it now (and why not: bare, no GUI, at its
                                   limit), then its description (what it is
                                   good and bad at). The orchestrator's side
                                   chooses each member's profile from these
                                   two, at every start
  agent list [--workspace <w>] [--meta KEY=VALUE]...
                                   list agents: id, name, kind, status (and
                                   for how long), unread entries, open
                                   requests, context, activity, metadata;
                                   --json has each one's full 'agent show'
                                   as state. --meta keeps only the agents
                                   carrying every pair given
  agent show <a>                   one agent in detail: kind, profile, model,
                                   workspace, status and since when, turn,
                                   last activity, open questions and
                                   permission prompts, entries you have not
                                   read and the cursor, context use, prompt
                                   cache, why it stopped or broke, whether
                                   it is managed, and how it stands against
                                   the invariant (its task, and the clause
                                   it or its task fails); its whole state:
                                   'status <a>'
  agent new --workspace <w> --profile <p> --gui|--tui
            --managed|--unmanaged
            [--name <n>] [--prompt <text>|-] [--meta KEY=VALUE]... [--task <t>]
            [--model haiku|sonnet|opus|<id>]
            [--branch <b> --worktree-name <folder>]
                                   start an agent (Cmd+Q c) and, with
                                   --prompt, tell it something once it is up
                                   (without: an idle agent). --managed puts
                                   it under the orchestrator's management
                                   (its state is the orchestrator's to keep
                                   settled); --unmanaged leaves it out, as
                                   the window's New Agent does — from the
                                   person's own terminal only: asked from
                                   the orchestrator's side (it, a fork, a
                                   managed agent) the agent is managed and
                                   --unmanaged is refused, and it is GUI
                                   only: --tui, or a profile with no GUI, is
                                   refused there (and for issue assign and
                                   DevHub's queued starts; agent resume goes
                                   on in the GUI). --task binds
                                   it to that task from the start, and
                                   takes --managed: --unmanaged --task is
                                   refused (an agent on a task is the
                                   orchestrator's).
                                   --profile is always named: from the
                                   orchestrator's side (agent new, issue
                                   assign) the starter chooses it each time
                                   by what each profile is good at and what
                                   its plan has left ('profile list'); one
                                   that is bare, has no GUI or is at its
                                   limit now is refused, as is a start
                                   without it, with the profiles a member
                                   may run on now.
                                   From the orchestrator's side: a task
                                   that links an Issue is refused here (use
                                   issue assign <url> --task T --name <n>,
                                   which binds a member and makes its worktree), --name is
                                   required, and a clone's main checkout as
                                   --workspace is replaced by a worktree of
                                   --branch in the folder --worktree-name
                                   beside the clone (both required there,
                                   refused in any other Workspace; DevHub
                                   names nothing itself). The person may
                                   give both for a main checkout too.
                                   <w> may be the path of a folder that is
                                   not open: a clone's main checkout takes
                                   --branch and --worktree-name the same way
                                   (the worktree is made and opened, not the
                                   clone); any other folder is opened as a
                                   workspace, unselected and unfocused, and
                                   the agent starts there. The answer says
                                   what was opened. The person is asked to
                                   trust a folder at the start, as always.
                                   --model runs it on that model in place of
                                   any --model in the profile's arguments
                                   (Claude profiles only; an alias or a full
                                   id, passed through); kept across restarts
                                   and resumes, shown in 'agent list'
  agent manage <a>                 put an agent under the orchestrator's
                                   management (kept across restarts and
                                   resumes; shown in 'agent list', 'agent show'
                                   and the row); a GUI agent only: a terminal
                                   is refused
  agent rename <a> <name>          the row menu's Rename...: the name the
  agent rename <a> --clear         Sidebar, the pane and the resume lists
                                   show (--clear: back to DevHub's label)
  agent meta <a>                   an agent's own KEY=VALUE metadata (yours
  agent meta <a> set <key> <value> or other agents': role=reviewer,
  agent meta <a> unset <key>       parent=<id>, ...); kept across restarts,
                                   shown in the row's tooltip. A key is a
                                   letter then up to 31 of [A-Za-z0-9_.-]; a
                                   value is one line of up to 256 characters
  agent read <a> [--last <n>] [--since <cursor>] [--full]
                                   the transcript of a GUI agent, as text;
                                   prints a cursor to pass as --since. A long
                                   entry is clipped (2,000 characters; a
                                   tool's output left out) and says so, with
                                   its length and the --entry to read it
                                   whole; --full clips nothing (--json: the
                                   whole text; otherwise truncated and length)
  agent read <a> --entry <id>      one entry, whole. Moves no cursor: what
                                   'agent wait --any' owes you is unchanged
  agent send <a> <text>|-          say something to an agent; queued while
                                   it is busy, like the composer does
  agent interrupt <a>              stop the agent's current turn
  agent requests <a>               the questions and permission prompts it
                                   is waiting on, with ids and numbered
                                   choices
  agent answer <a> <request> [--option <n>]... [--text <t>]
                                   answer an AskUserQuestion-style question;
                                   a permission prompt: the leader passes on
                                   the person's answer to the escalation
                                   DevHub raised for it (one --option, and
                                   --text where the choice takes a reason)
  agent answer <a> <request> --q <question> [--option <n>]... [--text <t>]
                           [--q <question> ...]...
                                   answer a request of several questions in
                                   one call: --q names each (its index in
                                   'agent requests', its id or its header),
                                   then its options (numbered within it;
                                   several for a multi-select one) and/or
                                   its own words (--text, where it takes
                                   Other). Every question must be answered
  agent forward <a> <request> [--note <why>]
                                   the leader raises a managed member's
                                   question to the master as an escalation
                                   on its task (only what only the master
                                   can decide); their answer comes back to
                                   the leader, which answers the question
  agent wait <a> [--until idle|waiting|any] [--timeout <seconds>]
                                   return when the agent is idle, waiting on
                                   somebody, or either (default: any)
  agent wait --any [<a>...] [--workspace <w>] [--until ...] [--timeout ...]
                                   return as soon as one GUI agent has news
                                   for you: idle with entries you have not
                                   read, or a request you have not seen;
                                   prints which, why, and the --since to read
                                   from. Without <a>: every GUI agent but you.
                                   What you have not read stays news until
                                   'agent read' (or 'agent requests', for a
                                   request), so nothing between two waits is
                                   missed
  agent wait --all [<a>...] [--workspace <w>] [--until ...] [--timeout ...]
                                   return once every one is in the state
  agent stop <a>                   Stop Agent, as its row does; the window's
                                   question is not asked (this is the
                                   decision): a busy agent's turn stops with
                                   it, and its terminal moves to the editor
  agent restart <a> [--profile <p>]
                                   Restart Session, as the row menu does
                                   (an agent cannot stop or restart itself).
                                   --profile switches it to another profile
                                   of its CLI (profile list): the same
                                   session goes on from <p>, the agent and
                                   its pane kept; a busy agent's turn stops
                                   with it, as agent stop's does. Another
                                   CLI's profile is refused: that is a new
                                   agent. A task's agent that is closed is
                                   resumed under <p> (agent resume).
  session list [--workspace <w> | --all] [--profile <p>]
           [--limit <n>] [--meta KEY=VALUE]...
                                   earlier Claude/Codex sessions to resume, as
                                   the agent picker lists them: id, profile,
                                   when, title or agent name, branch or
                                   worktree, the folder it resumes in and
                                   whether a workspace has it open, the agent
                                   running it now, and the metadata of the
                                   agent that ran it, kept after it is
                                   stopped or closed (default: your
                                   workspace, 20). <w> may also be the path
                                   of a folder that is not open (see <w>
                                   below); --all: every folder's on
                                   this machine, newest first (each CLI's
                                   newest 50 are read). --meta keeps only the
                                   sessions carrying every pair
  session meta <session> [--workspace <w>] [--profile <p>]
               [set <key> <value> | unset <key>]
                                   a stopped session's metadata, as 'agent
                                   meta' (the same keys and values); a
                                   session an agent runs is that agent's.
                                   Kept for the 500 most recently changed
                                   sessions, 180 days each
  agent resume <session> [--workspace <w>] [--profile <p>]
               [--name <n>] [--prompt <text>|-] [--model <m>]
  agent resume %<t>|<agent> [--profile <p>] [--prompt <text>|-] [--model <m>]
               [--workspace <clone>]
                                   bring back the latest agent bound to a
                                   task (%12) or a task's stopped agent
                                   by its id or name, on its latest session,
                                   in its folder (an SSH host's too), with
                                   its name, metadata and management, bound
                                   to the task again; --prompt is its first
                                   message. --profile: it goes on under that
                                   profile, not the one it ran as; refused by
                                   name when unknown, and when it runs another
                                   CLI than the session's (Claude <-> Codex).
                                   Refused, saying so, when no agent worked
                                   on it or the session cannot be resumed
                                   (start a new agent then). One open now
                                   is not resumed: agent restart --profile
                                   switches its profile in place; to change
                                   its model, agent stop it first. One open
                                   but broken (its CLI exited, its Stop
                                   failed) is stopped, and the session
                                   started afresh. Whether the CLI keeps
                                   the session is asked by its id. Its folder
                                   gone, its worktree is made again from
                                   the clone DevHub finds, or the one
                                   --workspace names.
                                   The session form: go on with one in a new
                                   GUI agent, as the picker does. Where it opens is the
                                   session's own: its folder, or its
                                   worktree (opened, or checked out again);
                                   a folder that is not open is opened as a
                                   workspace, unselected and unfocused.
                                   --workspace is where it is looked up: a
                                   workspace, or the path of a folder that
                                   is not open (default: yours, then every
                                   folder's as 'session list --all' lists them;
                                   a fact of where you run, not a setting).
                                   A session not there whose folder is gone
                                   is looked up everywhere, its worktree
                                   made again from that clone.
                                   When more than one folder could take it,
                                   nothing is opened and they are listed:
                                   give --workspace <path>. --profile is required only
                                   when two profiles run the session's CLI.
                                   Always GUI: there is no --tui here. The
                                   new agent gets the session's metadata and
                                   given name back (--name: yours instead).
                                   Either form goes on on the model the
                                   session ran on; --model: that one instead
                                   (a stronger one, when a cheaper one fails)

group chat (docs/group-chat.md: a Workspace's GUI agents and the person in
one conversation; the person adds agents on its グループ tab)
  group ask <handle> [<handle>...]
                                   during your own group turn, hand the
                                   floor to these members: each speaks after
                                   your turn ends, in the order named, while
                                   the round's budget lasts (past it, held
                                   for the person). Answers at once: queued
                                   (and the budget left), already due, or
                                   held. Your turn's final text is what they
                                   read; the command takes no text. Refused
                                   outside your group turn, for yourself and
                                   for a handle that is no member
  group show [<w>]                 a workspace's group (default: yours): its
                                   members and handles, who answers now,
                                   who is due, the held 指名, the budget
                                   left, and the log (--json: all of it)

issues
  issue actions                    the Issue actions Assign Issue offers: id,
                                   label and its wording
  issue assign <url> --branch <name>|--root [--worktree-name <folder>]
               --profile <p> --gui|--tui --action <id>|none
               --managed|--unmanaged [--repo <github-url>] [--workspace <w>]
               [--name <n>] [--prompt <text>|-] [--meta KEY=VALUE]...
               [--task <t>] [--offline] [--model <m>] (all but [] required)
  issue assign <url> --branch <name>|--root --editor-only
               [--repo <github-url>] [--workspace <w>] [--offline]
                                   hand an Issue or pull request to a new
                                   agent (Cmd+Q i): in a clone of the code
                                   repository, in a worktree of --branch
                                   (made if need be; for a pull request, its
                                   own branch), or with --root in the clone
                                   itself (--branch too: switched to it;
                                   alone: as it is). The code repository is
                                   --repo (https://github.com/OWNER/NAME),
                                   else --task's (or your task's) Workspace's
                                   repository, else the Issue's own. Its
                                   clone is the one already open as a
                                   Workspace (this machine or an SSH host
                                   alike); with none open, the one on this
                                   machine, else one on an SSH host.
                                   Several, or none, is refused with each
                                   clone and the Workspace open on it.
                                   --workspace <w>
                                   names the open Workspace whose clone to
                                   use (on any machine); it must be in the
                                   code repository.
                                   --action is required: one of 'issue
                                   actions' (issue_assignment: read the
                                   Issue and implement it), whose wording
                                   is sent as the agent's first message (no
                                   review sheet); none tells it nothing.
                                   --managed / --unmanaged and --model as
                                   'agent new'. --worktree-name puts the
                                   worktree in the folder <folder> beside
                                   the clone, exactly (without it: <repo>_<N>
                                   from the Issue). Managed starts require
                                   --branch, --worktree-name (with a worktree),
                                   --name, and --task. The task given must
                                   be the item's: its Issue (task new
                                   --issue), or one of that Issue's pull
                                   requests. Unmanaged starts can use
                                   DevHub's labels.
                                   The agent's meta issue=<URL> names the item. When the code repository is another
                                   than the Issue's (a tracker's Issue), the
                                   agent is told the PR goes in the code
                                   repository and references owner/repo#n.
                                   --editor-only opens the editor and
                                   starts no agent. --name gives the agent
                                   its name from the start, as 'agent new
                                   --name' (default: DevHub's label).
                                   With --branch, origin is fetched once,
                                   first, before the branch is looked for or
                                   started; a failed fetch stops with git's
                                   reason, unless --offline: then the copy on
                                   this machine is used, and the answer says so

${BROWSER_USAGE}

${PANE_USAGE}

app
  usage                            each CLI's plan limits, as the Sidebar
                                   shows them: per window (5-hour, 7-day, ...)
                                   the percent used and when it resets, or
                                   no plan limits; when DevHub last read them
                                   and why it could not since. Never reads
                                   them itself: the latest known, with its
                                   age (--json: a stable schema, nulls for
                                   what is not known)
  usage --by agent|task|workspace|role|model [--since <when>]
        [--until <when>] [--cache raw|weighted]
                                   who used how many tokens, from the
                                   agents' transcripts (subagents within
                                   their agent; every request once): input,
                                   cache read, cache write, output, total
                                   (raw), or input weighted by price, hit
                                   rate and the cost estimated at API list
                                   price, which a plan is not billed
                                   (weighted). --since: window (Claude's
                                   5-hour window, the default), today, week
                                   (its weekly window), 7d, 90m/12h/3d, or a
                                   date[Thh:mm]. --json: the whole report
  secrets set <name>               keep the secret piped in (an API key) in
                                   DevHub's secret store: the Keychain on
                                   macOS, a 0600 file elsewhere. Read from
                                   stdin only, never the command line, and
                                   never printed: devhub --tell secrets set
                                   anthropic-api-key < key.txt
  secrets list                     the names in the store, never a value
  file-sending [ask|agent] [--workspace <w>]
                                   the person only: whether a file an Agent
                                   names for a page in the workspace's
                                   browser is sent as you approve each time
                                   (ask, 送る前に確かめる: the default at
                                   every start) or as the Agent says, from
                                   inside the workspace's folder only
                                   (agent, 確かめずに送る); no word says it
  terminal-access [full|text|off] [--workspace <w>]
                                   the person only: what Agents may do with
                                   the workspace's terminals — type and run
                                   (full, Full access), type text and ask
                                   you before anything runs (text, Text
                                   only: the default unless [terminal]
                                   agent_access says), or write nothing
                                   (off); for this run. No word says it
  secrets delete <name>            take one out of the store
  extensions list                  the installed extensions: version, state,
                                   enabled, problems
  extensions update                as list, checking each for a newer version
  extensions forget <owner/repo>   the person only: drop an extension's
                                   approval and pinned bytes (the next
                                   install asks again)
  command list                     list the command line's commands
  run <command-id>                 run one of them, exactly as the command line
                                   does - only those that move nothing in
                                   the window (refresh_repositories,
                                   mark_agent_unread); one that would ask or
                                   go somewhere is refused, naming the --tell
                                   command to use instead
  focus <agent|workspace|orchestrator>
                                   select it in DevHub ('orchestrator': the
                                   Orchestrator screen)
  debug keys                       the last keys typed and where each went
                                   (the page, the pty host, the terminal's
                                   replies, main) - run it when keys stop reaching a
                                   terminal; keys are named, text is not kept
  perf                             the slowest recent clicks and keys, input
                                   to the next paint, and where the time
                                   went (waiting, handlers, rendering, long
                                   frames, requests to main, main's lateness)
                                   - run it right after DevHub felt slow
  debug cpu-profile [seconds]      record main's CPU for seconds (10; 1-120)
                                   and print the .cpuprofile's path (in the
                                   log folder; nothing leaves the machine) -
                                   run it while DevHub is slow, and send it
  notify <text>                    show a notification in DevHub
  link agent <a> | workspace <w> | file <path>[:line[:col]] | task <t>
       | escalation <id> | orchestrator | session <session>
                                   print the canonical devhub: link to it
                                   (checked: it must be open), for an
                                   escalation's --link or a Markdown link
                                   [text](devhub:...) in a body or a chat
                                   answer. DevHub draws it as a chip that
                                   goes there

<w> is a workspace id, its folder, its name, "scratch", or "orchestrator"
(the orchestrator's folder, the Orchestrator row's workspace). A folder is a
folder on the machine devhub runs on: on an SSH host, the host's. Spelled
as a path (/x, ./x, ../x, ~/x) it is only ever a folder: the workspace that
has it open, and for 'agent new', 'session list' and 'agent resume' that folder
itself when none has (agent new opens it, unselected and unfocused, or makes
the worktree of --branch from it when it is a clone's main checkout, the
clone itself left unopened). Every other command acts on an open workspace
and says to open the folder first ('workspace open <path>').
<a> is an agent id (or a unique prefix of one) or its name. <session> is a
session id from 'session list' (or a unique prefix of one).

No --tell command puts a picker or a sheet up in the window, and none but
'focus' (and an explicit --focus) changes what the window selects or shows,
moves its keyboard or brings it to the front: what a command makes appears
in the Sidebar, unselected (a closed workspace that was selected is the one
exception: its row is gone, and the window selects the next). Where the
window would ask, the command takes the answer as an argument.

orchestrator (the Orchestrator row: tasks, escalations, events)
  board                            the board as data: the open tasks by status
                                   (回答待ち, 処理中, 待機; a done one leaves
                                   at once),
                                   the plan's gates and run queue, the
                                   mode, the forks, and the states that
                                   hold now (--json needsAction: each
                                   subject and its clause). For the plan
                                   to edit, task plan --json
  status <task|item|agent>         one subject's whole state, as one call: a
                                   task (%12) — its status, links (as
                                   DevHub read them: state, PR, review,
                                   checks), agents and how each stands,
                                   and questions; an item
                                   (its URL, or owner/repo#N) — its state,
                                   whether it is assigned to me and in the
                                   population, its lanes, its pull request,
                                   the tasks that link it; or an agent (id,
                                   prefix or name) — its task and the
                                   clause it fails
  task new --title <t> [--issue <url>]
           [--after <node>,...] [--before <node>,...] [--deadline <datetime>]
           [--estimate S|M|L] [--scope <path>]...
           [--priority <v> | --priority-before <t> | --priority-after <t>]
           [--ephemeral]
                                   a task: one piece of work, a node of the
                                   plan. --issue: its controlling Issue,
                                   given now or never (none: work before
                                   its Issue, with no cards). --after: it waits for these (a task
                                   12, a gate g3); --before: these wait for
                                   it. Its state is derived, never set (task
                                   plan shows it). --deadline: only a real,
                                   explicit deadline (the person's or the
                                   Issue's), never a provisional one; none
                                   by default. The tasks before it get a
                                   latest finish.
                                   --estimate: S, M (default), L — half a
                                   unit, one, two (a unit ~2h of an agent).
                                   --scope: the paths or areas it changes;
                                   two unordered tasks on the same paths
                                   are refused: order them with an edge. A merge conflict's
                                   fix is an ordinary task between the two
                                   (--after A --before B), owned by an
                                   agent. Refused on a cycle. --priority…:
                                   its priority (see task priority); none:
                                   below the lowest open task. --ephemeral: only
                                   while handling a custom timer's
                                   delivery (its fork, or the main leader
                                   in the turn it was sent the timer
                                   itself) — off the board, no
                                   workflow, closed at once by task done. A task a leader turn makes is that
                                   turn's (確認中, never 放置) until its
                                   pass ends: give it its owner (agent
                                   new --task / task bind) in that pass
  task edit <t> [--title <t>] [--estimate S|M|L] [--scope <path>]...
                [--no-scope]
                                   retitle it, set its estimate or its scope
  task deadline <t> <datetime> | --clear
                                   its own deadline: the share of work left
                                   and the share of time left are frozen
                                   now; behind is nudged at the computed
                                   moment, a deadline past is asked of the
                                   person
  task after <t> <node>,... [--remove] | task before <t> <node>,... [--remove]
                                   edges: <t> after each node (after), or
                                   each node after <t> (before). Refused on
                                   a cycle
  task deps set <t>=[<t2>,...]...
                                   replace the listed tasks' dependencies
                                   in one change; their gates stay.
  task priority set <t> <t2> ...   every open task, highest priority first.
                                   Updates the entire order in one change.
                                   The runnable tasks with nobody on them
                                   wait in it; at most max_running run at
                                   once (5; saving and off: 2), a task
                                   waiting for the person's answer taking no
                                   slot. agent new / issue assign / agent
                                   resume --task on a task beyond the free
                                   slots is not refused: the start is kept
                                   and DevHub carries it out, as given,
                                   when a slot frees and it is the task's
                                   turn; the task is 処理中 from then on,
                                   as with a slot free. One per task: a
                                   new start replaces it
  task plan                        the plan as text: 実行枠 n/m · 枠待ちの
                                   起動 k · 配信待ち j and the run queue,
                                   each tree of the DAG with each task's
                                   state (処理中, ${DIRECT_TALK_STATE}, 確認中,
                                   回答待ち, 待機),
                                   gates (◇) with who satisfies them,
                                   deadlines and
                                   their risk, and stalled
                                   gates (--all: done ones too). --json
                                   (before the subcommand): tasks with rev,
                                   place (the state), deadline, risk,
                                   queue, agents and open questions; run
                                   (running, queued, pending, idle); gates
                                   with checks
  task gate new --before <t>,... [--after <node>,...] --until <cond>...
                --by <who> --expect <duration|datetime> [--note <text>]
                                   a gate: what the work after it waits for,
                                   any of: cmd:'<shell>' [every=10m];
                                   time:<datetime>; external:'<what>' (only
                                   its satisfier can say); changed:<owner/
                                   repo#N|URL> (any change to an Issue or
                                   pull request OUTSIDE the task's own
                                   cards: its state, a comment, a review,
                                   a thread, a label, an assignee, a push,
                                   its lane). An item already closed or
                                   merged meets it at once. checks-*: and
                                   lane-left: are gone (refused).
                                   Added only before a task that is
                                   blocked — its Issue's Project workflow
                                   state is work = "waiting" or
                                   "deferred" — or that has no card at
                                   all. A gate on a task no longer
                                   blocked is removed by DevHub, and so is
                                   one with checks-*:/lane-left: or a
                                   --by loop (logged and notified). Do not
                                   wait with changed: on the task's own
                                   Issue or pull request for a change you
                                   or its member will make: that is work,
                                   not a wait, and the gate opens on your
                                   own push or comment; a task
                                   blocked with no gate raises
                                   wait_unrecorded to the leader.
                                   --by is required (a time alone is the
                                   clock's): agent=<a>, %<t>, or a
                                   party outside DevHub ('upstream
                                   maintainer'; never the person: ask them
                                   with an escalation). %<t> is
                                   refused when <t> itself waits on the
                                   task it would free.
                                   --expect is required: past it the gate
                                   is on the ladder (gate_overdue). DevHub
                                   reads every kind itself but external:;
                                   a gate with one is asked about every
                                   30m, on the clock's :00 and :30 —
                                   answer task gate pass, or task gate
                                   wait. Refused before a task with an
                                   open question (it waits on the answer)
  task gate pass <g> [--note <text>]
                                   it is met (an external: one: you checked)
  task gate wait <g> --note <what was checked>
                                   an external: gate checked and not met
                                   yet: records the check and what it
                                   found; the next check is the next slot
  task gate edit <g> [--by …] [--expect …] [--note …]
  task gate remove <g>
  sure <confirm-id>                an agent's gate creation (task gate new,
                                   a gate put before work) writes nothing
                                   at first: it answers a second look and
                                   an id. sure runs it as asked, checked
                                   again now; only the agent given the id,
                                   once, before its turn ends
  task link <t> <pr>               a pull request of the task's work,
                                   attached to the task: this is what makes
                                   it the task's (DevHub also attaches the
                                   ones GitHub relates to its Issue as it
                                   reads it). Nothing else is linked: no
                                   other Issue, no other URL, no label
  task unlink <t> <pr>             a pull request taken off the task
  task bind <t> <a>... | task unbind <t> <a>
                                   the agents working on it (an agent is on
                                   one open task: binding moves it)
  task done <t> --body <text>|- [--title <t>] [--agent <a>]
                [--attach <file>[=<caption>]]... [--link <url>[=<label>]]...
                                   the work is done, nothing left: its
                                   member (or the leader) raises the task's
                                   done escalation, straight to the board;
                                   the master's 完了 closes the task (its
                                   agents stopped, its worktrees removed).
                                   --agent: the task's agent it is from and
                                   the answer is for (default: the caller if
                                   it is the task's, else the agent %T
                                   names). Allowed in a workflow state with
                                   done = "confirm" (with done = "self" or
                                   "auto" there, the task closes at once:
                                   no escalation, as 完了 would), or with no
                                   workflow; elsewhere a decoy (finish the
                                   workflow's steps: DevHub closes the task
                                   in a done = "auto" state). --follow-up is a
                                   decoy (done leaves nothing behind). An
                                   ephemeral or tracking task closes at once
  task drop <t>                    the leader only (the main leader or a
                                   fork): give up a task, cards or not
                                   (not done, nothing said; its agents
                                   stopped, its worktrees removed; refused
                                   while anything runs for it)
  task cleanup <t> [--discard]     the leader or the person: settle a close
                                   or drop whose cleanup stopped at work
                                   left in the task's worktrees (待機:
                                   後片付け待ち, the notice
                                   cleanup_leftovers): run it again
                                   (refused while work is left); --discard
                                   destroys what is left — uncommitted
                                   changes and untracked files, removed
                                   with the worktree — and closes or drops
                                   the task as decided (the branch and its
                                   commits stay)
  task show <t>                    the task, its agents and its open
                                   questions
  task list                        the open tasks (DevHub keeps no other)
  task workflow enter <t> [<state>] [--project <owner/n>]
                                   the leader or the person: put the task's
                                   Issue in its workflow's entry state (or
                                   the named one)
  escalation new --title <t> --body <text>|- [--option <o>]... [--step <s>]
                 [--event <kind> [--pr <url>]] [--attach <file>[=<caption>]]...
                 [--link <url>[=<label>]]...
${helpColumn(`ask the master about your task: ${askHow("en")}. With neither it records nothing, whatever the answer; every answer goes to the leader. Written ready for the master, who reads it as is: what was done and why, evidence (--attach, the PR's URL), what is needed, what follows. It is your task's draft until your turn ends (amend it meanwhile with escalation edit), then a leader turn screens it. One per task: refused while the task has a draft. The work done is task done's; --to-master is a decoy`)}
  bug new <title> [--body <text>|-] [--blocking] [--task <t>]
${helpColumn("DevHub is wrong (a システム通知 that is not true, a command that should work and does not): a bug report, raised at once, no draft and no screening; go on with your work. Separate by default: a task of its own, naming yours. --blocking: you cannot go on until it is fixed — your task waits for the master. --task: the task it came from (the leader's; a member's is its own); needed only with --blocking, the task it holds")}
  bug list [--task <t>]
${helpColumn(BUG_LIST_HELP)}
  bug show <n>                     one open bug report, whole: its task,
                                   its words, the master's buttons
  bug edit <n> [--title <t>] [--body <text>|-]
${helpColumn("revise an open bug report's words into a better one (anyone may: its raiser, another agent, the leader, the person): it stays standing as it was, the same number; the master sees the new words, and the words it had are kept on it with who revised it and when")}
  bug separate <n> [--reason <r>]
${helpColumn("a blocking bug report moved to a task of its own (anyone may): the task it held goes on (a way around it was found; --reason says why). Not a stopped member's: its task cannot go on")}
  escalation new --task <t> --title <t> --body - [--step <s>]
                 [--agent <a>]
                                   the leader's own route to the person,
                                   for what a screening wrongly sent back
                                   or answered (an effect outside, what
                                   only the person has): the member's
                                   report and why it is the person's in
                                   the body; the task's draft until your
                                   turn ends, then on the board. --agent:
                                   the task's agent it is from and the
                                   answer is for, required on a task with
                                   agents
  escalation reraise <id> [--add <text>|-] [--body <text>|-] [--title <t>]
${helpColumn("raise a withdrawn escalation again (the person's re-check, the member running, sent back): everything it carried is kept (kind, step or event, title, body, buttons, recommendation, links, attachments, contact); --add appends to its body, --body and --title replace that field whole (--body is the full new text, not what changed). It is the task's draft, shown as a new one once your turn ends; refused while the task has a draft")}
  escalation show <id> [--body]    the question (--body: Markdown only)
  escalation list [--state draft|screening|open] [--task <t>] [--kind <k>]
                [--cause <kind>]
${helpColumn(`${ESCALATION_LIST_HELP}: every pending one of every kind, its state shown (screening: waiting for the leader's screening turn, on no board yet) unless --state (draft: raised, not shown until its raiser's turn ends); --kind: ${ESCALATION_KINDS.join(", ")}; --cause: raised in that kind of delivery (gate.check, timer.review_plan, router, unknown …); each shows 起票のきっかけ`)}
  decisions search <words> [--task <t>] [--since 3d|2026-11-12]
                [--kind answer|correction|instruction|bug_report] [--last <n>]
                                   the master's decisions, newest first:
                                   what was decided and its scope, from
                                   their answers, corrections and
                                   instructions (DevHub keeps it; search
                                   only)
  decisions show <id>              one decision, whole
  escalation edit <id> [--title <t>] [--body <text>|-] [--add <text>|-] [--agent <a>]
${helpColumn("--title, --body, --add: your draft amended as reraise amends (only its raiser, before it is shown); --agent: another of the task's agents to contact, the answer for it")}
  escalation screen <id> release|send-back --reason "<why>"
  escalation screen <id> answer --text <words> --reason "<why>" [--decision <id>]
                                   the leader's screening turn on a
                                   member's escalation, judged from what it
                                   says (no transcript): release it to the
                                   board as written (checked: it stands
                                   alone; an approval has evidence; DevHub
                                   records the PR's head), send it back
                                   with what is missing (withdrawn; the
                                   member raises it again), or answer it
                                   yourself (--text goes to the member).
                                   What it asks is the member's. release
                                   --incomplete is a decoy: what cannot be
                                   judged is sent back
  escalation withdraw <id> [--note <why>]
                                   the question no longer stands: take it
                                   back
  orchestrator start --root <path> [--gui] [--prompt <text>|-]
                                   open <path> as a workspace, start the
                                   orchestrator agent in it unfocused, and
                                   send it the init event (or --prompt). It
                                   always runs Claude Code as a GUI agent on
                                   [orchestrator] model, effort and env;
                                   --profile and --tui are refused. Refused
                                   while one runs
  orchestrator status              its agent, state, task counts, whether
                                   its events are paused, and each GitHub
                                   board's items and assigned to me
  orchestrator stop | restart      Stop Agent / Restart Session on it
  orchestrator mode [full|saving|off]
                                   the mode, or choose one: full delivers
                                   each event at once, each on its own;
                                   saving is full with lower concurrency
                                   (2 forks, 2 running tasks), nothing
                                   else differs; off holds everything but the
                                   person's answers, and drops timers (every
                                   launch starts off). Full switches to saving
                                   by itself at saving_threshold (80%) of a
                                   plan window, and back when it resets
                                   and goes off by itself at every hour on
                                   the hour in [orchestrator.auto_off]
                                   (20:00-05:00; never on by itself)
  orchestrator pause | resume      mode off / mode full: off sends only the
                                   person's words and keeps nothing for
                                   later; turning on says what still stands
  orchestrator recheck             back to work: withdraw every escalation
                                   an agent raised in its own words and
                                   tell its raiser to look again (raise it
                                   again only if still needed), and send
                                   the plan review now; the board's
                                   一括再確認 does the same
  orchestrator forks [--json]      the forks of its session for each delivery:
                                   waiting, running, the last few that
                                   ended (failed ones say why)
  orchestrator forks stop <fork-N> stop a running fork
  orchestrator forks drop <fork-N> [--words] | --all-waiting
                                   drop a waiting delivery, or a failed one
                                   held, logged as dropped (person);
                                   the person's own words only by key, with
                                   --words
  orchestrator events [--last <n>] the recent events, one line each, and what
                                   came of them: delivered, filtered,
                                   dropped-stale, dropped
                                   (default 20; --json: data)
  orchestrator emit --type custom.<name> --text <text>|-
                                   send a script's event: at once, or kept
                                   while off (or none runs) and said once
                                   on; a type [orchestrator] events filters
                                   out is refused (non-zero exit)
  orchestrator timer list          the person's [[orchestrator.timers]]
                                   (timer.elapsed); the orchestrator sets no
                                   timers of its own: a wait is a gate

The few defaults left are fixed, never read from settings: agent read
--last 20, agent wait --until any --timeout 300, session list --limit 20,
and your own workspace where session list and agent resume look sessions up
(agent resume then every folder's, as session list --all) - which is where
you run, not a setting.`;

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
		: `--as takes a name: a letter or digit, then up to 63 letters, digits, '_', '.', '@' or '-'; not ${JSON.stringify(label)}.`;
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
}

class Refusal extends Error {}

/** A secret's name, checked here so a bad one is a usage error. */
function secretName(name: string): string {
	if (!isSecretName(name))
		throw new Refusal(
			`${JSON.stringify(name)} is not a secret name: lower case letters, digits, . _ -; at most 64.`,
		);
	return name;
}

/** Where `--tier` and `--purpose` went: the starter names the profile. */
function profileChosen(flag: string): string {
	return `${flag} is gone: name the profile with --profile, chosen by what each is good at and what its plan has left (devhub --tell profile list).`;
}

/** Flags DevHub no longer takes, each refused with where its job went. */
export const RETIRED_FLAGS: Readonly<Record<string, () => string>> = {
	"--tier": () => profileChosen("--tier"),
	"--purpose": () => profileChosen("--purpose"),
	"--memo": () =>
		"--memo is gone: tasks have no memo. Tell the member in the prompt.",
	"--clear-memo": () => "--clear-memo is gone: tasks have no memo.",
};

function readFlags(args: readonly string[], spec: FlagSpec): Flags {
	const positional: string[] = [];
	const values = new Map<string, string[]>();
	const switches = new Set<string>();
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
				if (value === undefined) throw new Refusal(`${name} needs a value.`);
				values.set(name, [...(values.get(name) ?? []), value]);
				continue;
			}
			if (spec.switches.includes(name) && equals < 0) {
				switches.add(name);
				continue;
			}
			throw new Refusal(
				RETIRED_FLAGS[name]?.() ?? `${arg} is not an option here.`,
			);
		}
		positional.push(arg);
	}
	return { positional, values, switches };
}

function one(flags: Flags, name: string): string | undefined {
	const all = flags.values.get(name);
	if (all === undefined) return undefined;
	if (all.length > 1) throw new Refusal(`${name} is given more than once.`);
	return all[0];
}

function positionals(flags: Flags, names: readonly string[]): string[] {
	if (flags.positional.length < names.length)
		throw new Refusal(
			`missing ${names.slice(flags.positional.length).join(" ")}.`,
		);
	if (flags.positional.length > names.length)
		throw new Refusal(
			`unexpected ${JSON.stringify(flags.positional[names.length])}.`,
		);
	return [...flags.positional];
}

function count(value: string, name: string, min: number, max: number): number {
	if (!/^\d+$/.test(value)) throw new Refusal(`${name} takes a whole number.`);
	const number = Number(value);
	if (number < min || number > max)
		throw new Refusal(`${name} takes a number from ${min} to ${max}.`);
	return number;
}

function presentation(flags: Flags): "gui" | "tui" | undefined {
	const gui = flags.switches.has("--gui");
	const tui = flags.switches.has("--tui");
	if (gui && tui)
		throw new Refusal("--gui and --tui ask for different things.");
	return gui ? "gui" : tui ? "tui" : undefined;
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
			"--unmanaged with --task: to put it on a task, use --managed; to keep it the person's, drop --task.",
		);
	return managed;
}

/** `--managed` / `--unmanaged`: true, false, or undefined when neither is given. */
function managedFlag(flags: Flags): boolean | undefined {
	const managed = flags.switches.has("--managed");
	const unmanaged = flags.switches.has("--unmanaged");
	if (managed && unmanaged)
		throw new Refusal("--managed and --unmanaged ask for different things.");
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
			throw new Refusal(`--meta ${pair.key} is given more than once.`);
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
		throw new Refusal("--workspace and --all name different places: give one.");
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
	if (key === undefined) throw new Refusal("missing KEY.");
	const keyProblem = metaKeyProblem(key);
	if (keyProblem !== undefined) throw new Refusal(keyProblem);
	if (op === "unset") {
		if (words.length > 0)
			throw new Refusal(`unexpected ${JSON.stringify(words[0])}.`);
		return { verb: "session-meta", session: session!, op, key, ...where };
	}
	if (words.length === 0) throw new Refusal("missing VALUE.");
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
				if (value === undefined) throw new Refusal("--as needs a value.");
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
		case "sure": {
			const [id] = positionals(readFlags(args.slice(1), NO_FLAGS), [
				"<confirm-id>",
			]);
			return { verb: "sure", id: id! };
		}
		case "skill": {
			const flags = readFlags(args.slice(1), {
				values: [],
				switches: SKILL_SWITCHES,
			});
			positionals(flags, []);
			const given = SKILL_SWITCHES.filter((one) => flags.switches.has(one));
			if (given.length > 1)
				throw new Refusal(`give one of ${SKILL_SWITCHES.join(", ")}.`);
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
					"usage: settings check [--file PATH [--as NAME] | --workspace W].",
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
					"settings check --as says which file --file is; give --file too.",
				);
			if (file !== undefined && workspace !== undefined)
				throw new Refusal(
					"settings check takes --file or --workspace, not both: --file reads that one file.",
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
				throw new Refusal("workspace takes: list, show, open, close, manage.");
			const flags = readFlags(rest, {
				values: ["--worktree", "--worktree-name"],
				switches: [],
			});
			const [path] = positionals(flags, ["<path>"]);
			const worktree = one(flags, "--worktree");
			const worktreeName = one(flags, "--worktree-name");
			if (worktreeName !== undefined && worktree === undefined)
				throw new Refusal(
					"--worktree-name names the folder of --worktree <branch>: give the branch too.",
				);
			return {
				verb: "workspace-open",
				path: path!,
				...(worktree === undefined ? {} : { worktree }),
				...(worktreeName === undefined ? {} : { worktreeName }),
			};
		}
		case "profile":
			if (sub !== "list") throw new Refusal("profile takes: list.");
			positionals(readFlags(rest, NO_FLAGS), []);
			return { verb: "profile-list" };
		case "agent":
			return parseAgent(sub, rest);
		case "group": {
			if (sub === "ask") {
				const flags = readFlags(rest, NO_FLAGS);
				if (flags.positional.length === 0)
					throw new Refusal(
						"missing <handle>: group ask <handle> [<handle>...].",
					);
				return { verb: "group-ask", handles: flags.positional };
			}
			if (sub === "show") {
				const flags = readFlags(rest, NO_FLAGS);
				if (flags.positional.length > 1)
					throw new Refusal(
						`unexpected ${JSON.stringify(flags.positional[1])}.`,
					);
				const [workspace] = flags.positional;
				return {
					verb: "group-show",
					...(workspace === undefined ? {} : { workspace }),
				};
			}
			throw new Refusal("group takes: ask, show.");
		}
		case "session": {
			if (sub === "meta") return parseSessionMeta(rest);
			if (sub !== "list") throw new Refusal("session takes: list, meta.");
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
			if (sub !== "assign") throw new Refusal("issue takes: assign, actions.");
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
					"--gui",
					"--tui",
					"--offline",
					"--managed",
					"--unmanaged",
				],
			});
			const [url] = positionals(flags, ["<url>"]);
			if (flags.switches.has("--root") && flags.switches.has("--worktree"))
				throw new Refusal("--root and --worktree ask for different things.");
			const prompt = one(flags, "--prompt") ?? one(flags, "--prompt-extra");
			const optional = {
				repo: one(flags, "--repo"),
				workspace: one(flags, "--workspace"),
				branch: one(flags, "--branch"),
				worktreeName: one(flags, "--worktree-name"),
				profile: one(flags, "--profile"),
				action: one(flags, "--action"),
				prompt,
				presentation: presentation(flags),
				meta: metaPairs(flags),
				name: one(flags, "--name"),
				managed: managedOnTask(flags),
				task: taskFlag(flags),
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
			if (sub !== "list") throw new Refusal("command takes: list.");
			positionals(readFlags(rest, NO_FLAGS), []);
			return { verb: "command-list" };
		case "secrets": {
			const what = args[1];
			switch (what) {
				case "set": {
					const [name] = positionals(readFlags(args.slice(2), NO_FLAGS), [
						"<name>",
					]);
					return { verb: "secrets-set", name: secretName(name!) };
				}
				case "delete": {
					const [name] = positionals(readFlags(args.slice(2), NO_FLAGS), [
						"<name>",
					]);
					return { verb: "secrets-delete", name: secretName(name!) };
				}
				case "list":
					positionals(readFlags(args.slice(2), NO_FLAGS), []);
					return { verb: "secrets-list" };
				default:
					throw new Refusal(
						`secrets takes set <name>, list or delete <name>; not ${String(what)}.`,
					);
			}
		}
		case "file-sending": {
			const flags = readFlags(args.slice(1), {
				values: ["--workspace"],
				switches: [],
			});
			if (flags.positional.length > 1)
				throw new Refusal(`unexpected ${JSON.stringify(flags.positional[1])}.`);
			const sending = flags.positional[0];
			if (sending !== undefined && sending !== "ask" && sending !== "agent")
				throw new Refusal(
					`file-sending takes ask (送る前に確かめる) or agent (確かめずに送る); not ${sending}.`,
				);
			const workspace = one(flags, "--workspace");
			return {
				verb: "file-sending",
				...(sending === undefined ? {} : { sending }),
				...(workspace === undefined ? {} : { workspace }),
			};
		}
		case "terminal-access": {
			const flags = readFlags(args.slice(1), {
				values: ["--workspace"],
				switches: [],
			});
			if (flags.positional.length > 1)
				throw new Refusal(`unexpected ${JSON.stringify(flags.positional[1])}.`);
			const access = flags.positional[0];
			if (
				access !== undefined &&
				!(TERMINAL_ACCESSES as readonly string[]).includes(access)
			)
				throw new Refusal(
					`terminal-access takes ${TERMINAL_ACCESS.map((one) => `${one.access} (${one.label})`).join(", ")}; not ${access}.`,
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
						throw new Refusal(`${repository!} is not an owner/repo.`);
					return { verb: "extensions-forget", repository: repository! };
				}
				default:
					throw new Refusal(
						`extensions takes list, update or forget <owner/repo>; not ${String(what)}.`,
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
					throw new Refusal(`unexpected ${JSON.stringify(rest[1])}.`);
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
					`debug takes keys or cpu-profile; not ${String(keys)}.`,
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
					`--by takes ${TOKEN_GROUPINGS.join(", ")}; not ${by}.`,
				);
			const cache = one(flags, "--cache") ?? "raw";
			if (cache !== "raw" && cache !== "weighted")
				throw new Refusal(`--cache takes raw or weighted; not ${cache}.`);
			const sinceText = one(flags, "--since");
			const since =
				sinceText === undefined
					? { range: "window5h" as const }
					: parseSince(sinceText);
			if (since === undefined)
				throw new Refusal(
					`--since takes window, today, week, 7d, a duration (90m, 12h, 3d) or a date (2026-11-12, 2026-11-12T09:00); not ${sinceText ?? ""}.`,
				);
			const untilText = one(flags, "--until");
			const until = untilText === undefined ? undefined : parseUntil(untilText);
			if (untilText !== undefined && until === undefined)
				throw new Refusal(
					`--until takes a date and time (2026-11-12T18:00); not ${untilText}.`,
				);
			if (until !== undefined && "range" in since)
				throw new Refusal(
					"--until goes with a --since that is a duration or a date.",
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
		case "bug":
			return parseBug(sub, rest);
		case "decisions":
			return parseDecisions(sub, rest);
		case "attachment":
			throw new Refusal(
				"attachment is gone: attach a picture to the escalation that shows it, escalation new --attach FILE[=CAPTION].",
			);
		case "orchestrator":
			return parseOrchestrator(sub, rest);
		case "task":
			return parseTask(sub, rest);
		case "memo":
			throw new Refusal("memo is gone: tasks have no memo.");
		case "notify": {
			const words = readFlags(args.slice(1), NO_FLAGS).positional;
			if (words.length === 0) throw new Refusal("missing <text>.");
			return { verb: "notify", text: words.join(" ") };
		}
		default:
			throw new Refusal(
				`${JSON.stringify(head)} is not a --tell subcommand. Run 'devhub --tell help'.`,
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
			`link takes what to link to: ${LINK_TARGET_KINDS.join(", ")} (e.g. 'link agent a1b2c3d4', 'link file src/app.ts:12').`,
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
		throw new Refusal("a line and a column start at 1.");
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
		throw new Refusal(`${name} takes ${allowed.join(" or ")}.`);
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
			`${name} takes an ISO date and time, like 2026-11-10T09:00 or 2026-11-10, not ${JSON.stringify(text)}.`,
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
			`${name} names nodes of the plan: a task (12, %12) or a gate (g3, gate=3), not ${JSON.stringify(text)}.`,
		);
	return ref;
}

/** A priority as typed: a finite number. */
function priorityValue(text: string): number {
	const value = Number(text);
	if (text.trim() === "" || !Number.isFinite(value))
		throw new Refusal(
			`a priority is a number (higher goes first), not ${JSON.stringify(text)}.`,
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
			`${[valueFlag, names.before, names.after].filter((one) => one !== undefined).join(", ")}: one of them, not several.`,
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
	return { expectAt: isoTime(value, "--expect") };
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
			`${JSON.stringify(text ?? "")} is not an escalation id (like 12 or #12).`,
		);
	return id;
}

/** `#12`, `12`, `T12` or `%12`. */
/** `decisions search|show`: the master's decisions. */
function parseDecisions(
	sub: string | undefined,
	rest: readonly string[],
): TellCommand {
	switch (sub) {
		case "search": {
			const flags = readFlags(rest, {
				values: ["--task", "--since", "--kind", "--last"],
				switches: [],
			});
			const sinceText = one(flags, "--since");
			let since: { agoMs: number } | { at: number } | undefined;
			if (sinceText !== undefined) {
				const ago = /^(\d+(?:\.\d+)?)(m|h|d)$/u.exec(sinceText);
				const at = /^\d{4}-\d{2}-\d{2}/u.test(sinceText)
					? Date.parse(sinceText)
					: Number.NaN;
				if (ago !== null)
					since = {
						agoMs:
							Number(ago[1]) *
							{ m: 60_000, h: 3_600_000, d: 86_400_000 }[ago[2] as "m"],
					};
				else if (!Number.isNaN(at)) since = { at };
				else
					throw new Refusal(
						`--since takes a duration (90m, 12h, 3d) or a date (2026-11-12); not ${sinceText}.`,
					);
			}
			const kindText = one(flags, "--kind");
			if (
				kindText !== undefined &&
				!(DECISION_KINDS as readonly string[]).includes(kindText)
			)
				throw new Refusal(
					`--kind takes ${DECISION_KINDS.join(", ")}; not ${kindText}. The log keeps the master's decisions only.`,
				);
			const kind = kindText as DecisionKind | undefined;
			const task = one(flags, "--task");
			const last = one(flags, "--last");
			const limit = last === undefined ? undefined : Number(last);
			if (limit !== undefined && !(Number.isInteger(limit) && limit > 0))
				throw new Refusal(`--last takes a count; not ${last ?? ""}.`);
			return {
				verb: "decisions-search",
				words: flags.positional,
				...(task === undefined ? {} : { task: taskId(task) }),
				...(since === undefined ? {} : { since }),
				...(kind === undefined ? {} : { kind }),
				...(limit === undefined ? {} : { limit }),
			};
		}
		case "show": {
			const [id] = positionals(readFlags(rest, NO_FLAGS), ["<id>"]);
			return { verb: "decisions-show", id: decisionId(id) };
		}
		case "add":
		case "ng":
		case "revert":
			throw new Refusal(
				`decisions ${sub} is gone: the decision log holds the master's decisions only, which DevHub records from their answers, corrections and instructions. Search it (decisions search); carry your own state in the task (task show, task plan).`,
			);
		default:
			throw new Refusal(
				"decisions takes: search <words> [--task T] [--since 3d|2026-11-12] [--kind answer|correction|instruction|bug_report] [--last N], show <id>.",
			);
	}
}

function decisionId(text: string | undefined): number {
	const number = Number((text ?? "").replace(/^#/u, ""));
	if (!(Number.isInteger(number) && number > 0))
		throw new Refusal(
			`${JSON.stringify(text ?? "")} is not a decision id (like 12 or #12).`,
		);
	return number;
}

function taskId(text: string | undefined): number {
	const match = /^(?:%|#|t|T|task=)?(\d{1,9})$/u.exec((text ?? "").trim());
	const id = match === null ? 0 : Number(match[1]);
	if (id < 1)
		throw new Refusal(
			`${JSON.stringify(text ?? "")} is not a task id (like 12, #12 or %12).`,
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
	"task new --link is gone: a task is made for one Issue, its controlling Issue — task new --title … --issue <Issue URL> — or for none (work before its Issue). Its pull requests are attached with task link (DevHub also attaches the ones GitHub relates to that Issue); nothing else is linked (no other URLs, no labels). Nothing was made.";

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
		throw new Refusal("--attach needs a file: --attach shot.png[=caption].");
	const extra = caption === undefined || caption === "" ? {} : { caption };
	if (/^att-[0-9a-f]{8}$/u.test(target))
		throw new Refusal(
			`${target}: attachment ids are gone. Attach the file itself: --attach FILE[=CAPTION].`,
		);
	return { kind: "path", path: target, ...extra };
}

function attachFlags(flags: Flags): {
	readonly attachments?: readonly TellAttachment[];
} {
	const all = (flags.values.get("--attach") ?? []).map(attachmentOf);
	return all.length === 0 ? {} : { attachments: all };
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
		`${given.join(", ")}: gone from escalation new. An escalation is a title, a body, its buttons (--option), attachments and links; nothing names its kind: ${askHow("en")}${given.includes("--branch") ? "; DevHub reads the pull request's head itself" : ""}. Say what you need in the body, ready for the master to read as is, and raise it again without ${given.length === 1 ? "it" : "them"}.`,
	);
}

/** The verbs of `bug`, as every record noun has them: `new`, `list`, `show`, and its own. */
const BUG_VERBS = "new|list|show|edit|separate";

/** A bug report's number, as `bug show|edit|separate` take it. */
function bugId(verb: string, id: string | undefined): number {
	const n = Number(id);
	if (!Number.isInteger(n) || n < 1)
		throw new Refusal(
			`bug ${verb} takes a report's number, not ${JSON.stringify(id)} (bug list shows them).`,
		);
	return n;
}

/** `bug new|list|show|edit|separate` (`docs/orchestrator.md`, "Bug reports"). */
function parseBug(
	sub: string | undefined,
	rest: readonly string[],
): TellCommand {
	if (sub === "list") {
		const flags = readFlags(rest, { values: ["--task"], switches: [] });
		positionals(flags, []);
		return { verb: "bug-list", ...defined({ task: taskFlag(flags) }) };
	}
	if (sub === "show") {
		const flags = readFlags(rest, { values: [], switches: [] });
		const [id] = positionals(flags, ["<n>"]);
		return { verb: "bug-show", id: bugId("show", id) };
	}
	if (sub === "edit") {
		const flags = readFlags(rest, {
			values: ["--title", "--body"],
			switches: [],
		});
		const [id] = positionals(flags, ["<n>"]);
		const n = bugId("edit", id);
		const title = one(flags, "--title");
		const body = one(flags, "--body");
		if (title === undefined && body === undefined)
			throw new Refusal(
				"bug edit takes --title <t> and/or --body <text>|-: the report's words revised (its number and place kept, the words it had kept with who and when).",
			);
		return { verb: "bug-edit", id: n, ...defined({ title, body }) };
	}
	if (sub === "separate") {
		const flags = readFlags(rest, { values: ["--reason"], switches: [] });
		const [id] = positionals(flags, ["<n>"]);
		const n = bugId("separate", id);
		return {
			verb: "bug-separate",
			id: n,
			...defined({ reason: one(flags, "--reason") }),
		};
	}
	// Every record is made with `new`, as a task and an escalation are: a
	// bare `bug "<title>"` is gone, said to whoever wrote one with what to
	// write. `bug` alone names no retired form: it wants its verb.
	if (sub !== "new")
		throw new Refusal(
			`bug takes a verb (${BUG_VERBS})${sub === undefined ? "" : `, not ${JSON.stringify(sub)}`}: raise a report with devhub --tell bug new "<what DevHub got wrong>" [--body -] [--blocking]${sub === undefined ? "" : ' (bug "<title>" without new is gone)'}; see the open ones with bug list. ${BUG_REPORT_IS}; ${ESCALATION_IS} (escalation new, escalation list).`,
		);
	// The title is a word like any other (`readFlags`): an option's shape is
	// never one.
	const flags = readFlags(rest, {
		values: ["--body", "--task"],
		switches: ["--blocking"],
	});
	const [title] = flags.positional;
	if (title === undefined || title.trim() === "")
		throw new Refusal(
			'bug new takes the report\'s title: devhub --tell bug new "<what DevHub got wrong>" [--body -] [--blocking].',
		);
	positionals(flags, ["<title>"]);
	return {
		verb: "bug-new",
		title: title.trim(),
		blocking: flags.switches.has("--blocking"),
		...defined({ body: one(flags, "--body"), task: taskFlag(flags) }),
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
				switches: [...RETIRED_RAISE_SWITCHES, "--to-master"],
			});
			positionals(flags, []);
			if (flags.switches.has("--to-master"))
				return { verb: "decoy", name: "to_master" };
			refuseRetiredRaise(flags);
			const task = taskFlag(flags);
			const title = one(flags, "--title");
			const body = one(flags, "--body");
			const step = one(flags, "--step");
			if (title === undefined) throw new Refusal("--title is required.");
			if (task === undefined)
				throw new Refusal(
					"--task is required: an escalation is about a task (a member's is its own task). That DevHub is wrong is no escalation: devhub --tell bug new <title>.",
				);
			const event = one(flags, "--event");
			const pr = one(flags, "--pr");
			if (pr !== undefined && event === undefined)
				throw new Refusal(
					"--pr names the pull request an --event is muted about: give --event <its kind> with it.",
				);
			const options = flags.values.get("--option") ?? [];
			// What it carries names it: --step an approval, --event a mute.
			if (step !== undefined && event !== undefined)
				throw new Refusal(STEP_OR_EVENT);
			const kind = askedKind({
				...defined({ step }),
				...(event === undefined ? {} : { suppress: event }),
			});
			if (event !== undefined) {
				const why = suppressRefusal(event);
				if (why !== undefined) throw new Refusal(why);
			}
			// A kind with buttons of its own takes no others.
			const own = KIND_CARDS[kind].options;
			if (options.length > 0 && own !== undefined)
				throw new Refusal(
					`--option gives a plain question its buttons: this one's are ${own.map((one) => `「${one}」`).join("/")}, the first of them acting by rule.`,
				);
			if (body === undefined)
				throw new Refusal("--body is required (Markdown, or - for stdin).");
			if (flags.values.has("--replaces"))
				throw new Refusal(
					"--replaces is gone: what you raise is your task's draft until your turn ends (one per task), so there is nothing to replace. Amend the draft with escalation edit <id> --title <t> --body -; a withdrawn one is raised again with escalation reraise <id>.",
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
			};
		}
		case "edit": {
			const flags = readFlags(rest, {
				values: ["--agent", "--title", "--body", "--add"],
				switches: [],
			});
			const [id] = positionals(flags, ["<id>"]);
			const agent = one(flags, "--agent");
			const title = one(flags, "--title");
			const body = one(flags, "--body");
			const addition = one(flags, "--add");
			if (
				agent === undefined &&
				title === undefined &&
				body === undefined &&
				addition === undefined
			)
				throw new Refusal(
					"escalation edit takes --title <t> and/or --body <text>|- (your draft, before it is shown: only its raiser amends it; --body is the whole new body) and/or --add <text>|- (appended to the body), or --agent <id> (the task's agent the question is from and the answer is for). Once shown, its words are fixed: a different question is raised again (escalation reraise) once it is closed.",
				);
			return {
				verb: "escalation-edit",
				id: escalationId(id),
				...defined({ agent, title, body, addition }),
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
				"escalation revise is gone: a sent-back or withdrawn escalation is raised again with escalation reraise ID [--add -] [--body -] [--title T] (everything it carried kept; --add appends to its body).",
			);
		case "reraise": {
			const flags = readFlags(rest, {
				values: ["--body", "--title", "--add"],
				switches: [],
			});
			const [id] = positionals(flags, ["<id>"]);
			return {
				verb: "escalation-reraise",
				id: escalationId(id),
				...defined({
					body: one(flags, "--body"),
					title: one(flags, "--title"),
					addition: one(flags, "--add"),
				}),
			};
		}
		case "list": {
			const flags = readFlags(rest, {
				values: ["--state", "--task", "--cause", "--class", "--kind"],
				switches: [],
			});
			positionals(flags, []);
			if (flags.values.has("--class"))
				throw new Refusal(
					`--class is gone: an escalation is its kind (--kind ${ESCALATION_KINDS.join("|")}).`,
				);
			const closedState = one(flags, "--state");

			if (closedState === "answered" || closedState === "withdrawn")
				throw new Refusal(
					`--state ${closedState} is gone: DevHub keeps only pending escalations (and the last withdrawn one of a task, to raise again). The master's answers are in decisions search.`,
				);
			if (closedState === "waiting" || closedState === "returned")
				throw new Refusal(
					`--state ${closedState} is gone: an escalation is pending (screening, open) or closed; one sent back is withdrawn, raised again with escalation reraise.`,
				);
			const kind = one(flags, "--kind");
			if (kind === "permission" || kind === "member_question")
				throw new Refusal(
					`--kind ${kind} is gone: a CLI's ${kind === "permission" ? "permission prompt" : "question"} DevHub raises to the person is --kind question.`,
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
				"escalation recheck is gone: DevHub withdraws an escalation when its member runs, when its task closes, or when the person re-checks them all (orchestrator recheck), and tells whoever raised it to look again. Withdrawn and still stuck: raise it again (escalation reraise ID) with what has changed.",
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
				`escalation ${sub} is gone: the screening leader turn gives its verdict with escalation screen ID ${sub === "return" ? 'send-back --reason "<what is missing>"' : 'release --reason "<why>"'}.`,
			);
		case "screen":
			return parseScreen(rest);
		case "answer":
			throw new Refusal(
				'escalation answer is gone: the screening leader turn settles a member\'s escalation itself with escalation screen ID answer --text "<words for the member>" --reason "<why>"; what is on the board only the master answers. A notice needs no answer: act on it.',
			);
		case "resolve":
			throw new Refusal(
				"escalation resolve is gone: an open question ends by an answer or `escalation withdraw`. A question that still needs the person is a new escalation (escalation new --task T).",
			);
		case "ask":
		case "close":
		case "hold":
		case "wait":
		case "resume":
		case "link":
			throw new Refusal(
				`escalation ${sub} is gone: an escalation is one question and its answer. A follow-up is a new one on the same task (escalation new --task T); one that no longer stands is withdrawn (escalation withdraw ID); waiting is the plan's (task after / task gate new) and links are the task's (task link).`,
			);
		default:
			throw new Refusal(
				"escalation takes: new, reraise, show, list, edit, withdraw; screen (the leader's screening turn).",
			);
	}
}

/** The verdicts `escalation screen ID <verdict>` takes. */
export const SCREEN_VERDICTS = ["release", "send-back", "answer"] as const;

/**
 * `escalation screen ID release|send-back --reason WHY`, or `ID answer
 * --text T --reason WHY [--decision ID]`. `release --incomplete` is a
 * decoy; the kind is never the leader's to choose.
 */
function parseScreen(rest: readonly string[]): TellCommand {
	const flags = readFlags(rest, {
		values: ["--reason", "--text", "--decision", "--as"],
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
	if (verdict === "leader" || verdict === "return" || verdict === "withdraw")
		throw new Refusal(
			verdict === "return"
				? 'escalation screen … return is now send-back: escalation screen ID send-back --reason "<what is missing>".'
				: verdict === "leader"
					? 'escalation screen … leader is gone: you are the leader now — settle it yourself with escalation screen ID answer --text "<words for the member>" --reason "<why>".'
					: 'escalation screen … withdraw is gone: escalation withdraw ID --note "<why>".',
		);
	if (!(SCREEN_VERDICTS as readonly string[]).includes(verdict ?? ""))
		throw new Refusal(
			"escalation screen ID takes a verdict: release, send-back, or answer --text T (--reason WHY with each).",
		);
	if (flags.values.has("--as"))
		throw new Refusal(
			"--as is gone: the member chose its kind, and the leader never changes it. escalation screen ID release --reason WHY.",
		);
	const reason = one(flags, "--reason");
	if (reason === undefined || reason.trim() === "")
		throw new Refusal(
			verdict === "send-back"
				? '--reason "<what is missing>" is required: it goes to the member, who completes the escalation.'
				: '--reason "<why>" is required: why this verdict, from what the escalation says.',
		);
	const text = one(flags, "--text");
	if (verdict === "answer") {
		if (text === undefined || text.trim() === "")
			throw new Refusal(
				'answer takes --text "<words for the member>": what the member is to do, sent as your instruction.',
			);
		return {
			verb: "escalation-screen",
			id: escalation,
			verdict: "answer",
			reason,
			text,
			...defined({ decision: one(flags, "--decision") }),
		};
	}
	if (text !== undefined || flags.values.has("--decision"))
		throw new Refusal(
			`--text and --decision go with answer only: ${verdict ?? ""} takes --reason.`,
		);
	return {
		verb: "escalation-screen",
		id: escalation,
		verdict: verdict as "release" | "send-back",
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
			if (title === undefined) throw new Refusal("--title is required.");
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
				throw new Refusal("--scope or --no-scope, not both.");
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
					"task edit takes --title, --estimate S|M|L, or --scope <path>... (or --no-scope).",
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
					"task deadline takes <task> <datetime>, or <task> --clear.",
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
					"task deps takes set <task>=[<task>,...]...: each task's whole set of tasks it comes after, as one change.",
				);
			const flags = readFlags(words, NO_FLAGS);
			if (flags.positional.length === 0)
				throw new Refusal(
					"task deps set names at least one <task>=[<task>,...] (12=7,9 or %12=7; 12= takes every task off before 12).",
				);
			const seen = new Set<number>();
			const sets = flags.positional.map((word) => {
				const at = word.indexOf("=");
				const head = at < 0 ? undefined : word.slice(0, at);
				if (head === undefined)
					throw new Refusal(
						`task deps set takes <task>=[<task>,...], not ${JSON.stringify(word)}.`,
					);
				const id = taskId(head);
				if (seen.has(id))
					throw new Refusal(
						`task deps set names %${String(id)} twice: give its whole set once.`,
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
						? "task after takes <task> <node>[,<node>]... [--remove]: the task comes after each (a task 12, a gate g3)."
						: "task before takes <task> <node>[,<node>]... [--remove]: each comes after the task.",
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
					"task plan --all is gone: DevHub keeps only open tasks (a done one leaves at once). Run task plan.",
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
					"task priority takes set <task> <task>...: every open task once, highest priority first.",
				);
			return {
				verb: "task-priority",
				order: readFlags(words, NO_FLAGS).positional.map(taskId),
			};
		}
		case "unqueue":
			throw new Refusal(
				"task unqueue is gone: a start you give is accepted at once and DevHub runs it when its limit allows (run_background) — nothing waits in a queue to drop. A start you no longer want: stop its agent once it is up (agent stop), or task drop the task.",
			);
		case "status":
			throw new Refusal(
				"task status is gone: a task's status is derived from the plan. It waits when something before it is not done (task after T <task>) or a gate before it is not met (task gate new --before T …); otherwise it is runnable.",
			);
		case "link": {
			const flags = readFlags(rest, {
				values: ["--under", "--not-under"],
				switches: [],
			});
			if (flags.values.has("--under") || flags.values.has("--not-under"))
				throw new Refusal(
					"task link --under / --not-under are gone: a task's pull requests are its one Issue's, and there is nothing to place. A pull request under another Issue belongs to that Issue's task. Nothing was linked.",
				);
			const [id, ...urls] = flags.positional;
			if (urls.length !== 1)
				throw new Refusal(
					"task link takes <task> <pull request>: one pull request of the task's work.",
				);
			const { url, label } = splitLink(urls[0]!);
			if (label !== undefined)
				throw new Refusal(
					"a task's links have no labels any more: task link takes <task> <pull request>, the URL alone. Nothing was linked.",
				);
			return { verb: "task-link", id: taskId(id), url };
		}
		case "unlink": {
			const [id, ...urls] = readFlags(rest, NO_FLAGS).positional;
			if (urls.length !== 1)
				throw new Refusal(
					"task unlink takes <task> <pull request>: one pull request of the task's, taken off it.",
				);
			return { verb: "task-unlink", id: taskId(id), url: urls[0]! };
		}
		case "bind": {
			const [id, ...agents] = readFlags(rest, NO_FLAGS).positional;
			if (agents.length === 0)
				throw new Refusal("task bind takes <task> <agent>...");
			return { verb: "task-bind", id: taskId(id), agents };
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
				switches: [],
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
					"task done --note is gone: task done T --body - is the report the master reads (what was done, its evidence, that nothing is left), raised as the task's done escalation.",
				);
			const body = one(flags, "--body");
			if (body === undefined)
				throw new Refusal(
					"task done needs --body <Markdown>|-: the report the master reads as is — what was done, its evidence (--attach, the pull request's URL), and that nothing is left.",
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
					"task workflow takes: enter <task> [state] [--project OWNER/NUMBER].",
				);
			const flags = readFlags(rest.slice(1), {
				values: ["--project"],
				switches: [],
			});
			const [id, state, extra] = flags.positional;
			if (extra !== undefined)
				throw new Refusal("task workflow enter takes <task> [state].");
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
					"task list --all is gone: DevHub keeps only open tasks (a done one leaves at once). Run task list.",
				);
			positionals(readFlags(rest, NO_FLAGS), []);
			return { verb: "task-list" };
		}
		default:
			throw new Refusal(
				"task takes: new, edit, deadline, after, before, priority, plan, gate, link, bind, unbind, done, show, list, workflow.",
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
					"task gate new needs --until <condition> (cmd:, time:, external:, changed:).",
				);
			if (before.length === 0)
				throw new Refusal(
					"task gate new needs --before <task>: the work that waits for it.",
				);
			if (one(flags, "--expect") === undefined)
				throw new Refusal(
					"task gate new needs --expect <duration|datetime> (2h, 3d, 2026-11-30T10:00): when it is expected. Past it, the gate is on the ladder (gate_overdue): nothing waits for ever unseen.",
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
					'task gate wait needs --note "<what was checked>": what you checked, and found not met yet.',
				);
			return { verb: "task-gate-wait", id: gateId(id), note };
		}
		case "edit": {
			const flags = readFlags(rest, {
				values: ["--by", "--note", "--expect"],
				switches: [],
			});
			const [id] = positionals(flags, ["<gate>"]);
			const edit = {
				...defined({ by: one(flags, "--by"), note: one(flags, "--note") }),
				...expectFlag(flags),
			};
			if (Object.keys(edit).length === 0)
				throw new Refusal("task gate edit takes --by, --expect or --note.");
			return { verb: "task-gate-edit", id: gateId(id), ...edit };
		}
		case "remove": {
			const [id] = positionals(readFlags(rest, NO_FLAGS), ["<gate>"]);
			return { verb: "task-gate-remove", id: gateId(id) };
		}
		default:
			throw new Refusal("task gate takes: new, pass, wait, edit, remove.");
	}
}

/** `g3`, `gate=3`, `3`. */
function gateId(text: string | undefined): number {
	const match = /^(?:g|gate=)?(\d{1,9})$/u.exec((text ?? "").trim());
	const id = match === null ? 0 : Number(match[1]);
	if (id < 1)
		throw new Refusal(
			`${JSON.stringify(text ?? "")} is not a gate (g3, gate=3).`,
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
				switches: ["--gui", "--tui"],
			});
			positionals(flags, []);
			if (flags.values.has("--profile"))
				throw new Refusal(
					"orchestrator start --profile is gone: the orchestrator always runs Claude Code. Its model, effort and environment are [orchestrator] model, effort and env in the settings.",
				);
			return {
				verb: "orchestrator-start",
				...defined({
					root: one(flags, "--root"),
					presentation: presentation(flags),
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
				"orchestrator request is gone: the board's + makes a task (task list).",
			);
		case "mode": {
			const [mode, ...more] = rest;
			positionals(readFlags(more, NO_FLAGS), []);
			if (mode === undefined) return { verb: "orchestrator-mode" };
			if (mode !== "full" && mode !== "saving" && mode !== "off")
				throw new Refusal(
					`orchestrator mode takes full, saving or off, not ${JSON.stringify(mode)}.`,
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
						"orchestrator forks drop takes <fork-N> [--words], or --all-waiting (never the person's own words).",
					);
				if (all && flags.switches.has("--words"))
					throw new Refusal(
						"--all-waiting never drops the person's own words: drop each by its key with --words.",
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
					"--type custom.NAME and --text <text>|- are required.",
				);
			if (!/^custom\.[a-z0-9][a-z0-9_-]{0,39}$/u.test(type))
				throw new Refusal(
					`--type is custom.NAME (lower-case letters, digits, - and _), not ${JSON.stringify(type)}.`,
				);
			if (text.trim().length === 0) throw new Refusal("--text is empty.");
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
						`orchestrator timer ${action} is gone: the orchestrator sets no timers of its own. A wait is a gate (task gate new --until …), a recurring job is the person's [[orchestrator.timers]].`,
					);
				default:
					throw new Refusal("orchestrator timer takes: list.");
			}
		}
		default:
			throw new Refusal(
				"orchestrator takes: start, status, stop, restart, mode, request, pause, resume, events, emit, timer.",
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
				switches: ["--gui", "--tui", "--managed", "--unmanaged"],
			});
			positionals(flags, []);
			return {
				verb: "agent-new",
				...defined({
					workspace: one(flags, "--workspace"),
					profile: one(flags, "--profile"),
					name: one(flags, "--name"),
					prompt: one(flags, "--prompt"),
					presentation: presentation(flags),
					meta: metaPairs(flags),
					managed: managedOnTask(flags),
					task: taskFlag(flags),
					model: modelFlag(flags),
					branch: one(flags, "--branch"),
					worktreeName: one(flags, "--worktree-name"),
				}),
			};
		}
		case "keep":
			throw new Refusal(
				"agent keep is gone: bind the agent to a task (task bind T A) and park the task (task status T waiting --note <what it waits for>).",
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
			if (agent === undefined) throw new Refusal("missing <agent>.");
			const name = words.join(" ").trim();
			if (name.length === 0)
				throw new Refusal(
					"missing <name> (or --clear for the name DevHub gives it).",
				);
			return { verb: "agent-rename", agent, name };
		}
		case "meta": {
			// `agent meta <a> [set KEY VALUE... | unset KEY]`: positional, so a
			// value may be several words.
			const [agent, op, key, ...words] = readFlags(rest, NO_FLAGS).positional;
			if (agent === undefined) throw new Refusal("missing <agent>.");
			if (op === undefined) return { verb: "agent-meta", agent, op: "list" };
			if (op !== "set" && op !== "unset")
				throw new Refusal(
					"agent meta takes: <agent>, <agent> set KEY VALUE, <agent> unset KEY.",
				);
			if (key === undefined) throw new Refusal("missing KEY.");
			const keyProblem = metaKeyProblem(key);
			if (keyProblem !== undefined) throw new Refusal(keyProblem);
			if (op === "unset") {
				if (words.length > 0)
					throw new Refusal(`unexpected ${JSON.stringify(words[0])}.`);
				return { verb: "agent-meta", agent, op, key };
			}
			if (words.length === 0) throw new Refusal("missing VALUE.");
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
					"--entry reads one entry, whole: it takes no --last, --since or --full.",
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
			// The words are the message; one shaped as an option goes after
			// `--` (`../words.ts`).
			const [agent, ...words] = readFlags(rest, NO_FLAGS).positional;
			if (agent === undefined) throw new Refusal("missing <agent>.");
			if (words.length === 0)
				throw new Refusal("missing <text> (or - for stdin).");
			return { verb: "agent-send", agent, text: words.join(" ") };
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
					"--allow and --deny are not options: a permission prompt is answered by its choice's number (--option <n>, as agent requests numbers them), and only by the leader passing on the person's answer.",
				);
			if (agent === undefined || request === undefined)
				throw new Refusal(
					`missing ${agent === undefined ? "<agent> <request>" : "<request>"}.`,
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
					throw new Refusal(`${word} is not an option here.`);
				const value =
					equals > 2 && word.startsWith("--")
						? word.slice(equals + 1)
						: words[++index];
				if (value === undefined) throw new Refusal(`${name} needs a value.`);
				const into = parts.at(-1) ?? loose;
				if (name === "--q") {
					if (
						parts.length === 0 &&
						(loose.options.length > 0 || loose.text !== undefined)
					)
						throw new Refusal(
							"with --q, every --option and --text goes after the --q of its question.",
						);
					parts.push({ question: value, options: [] });
				} else if (name === "--option") {
					into.options.push(count(value, "--option", 1, 100));
				} else {
					if (into.text !== undefined)
						throw new Refusal(
							parts.length === 0
								? "--text is given more than once."
								: `--text is given more than once for --q ${parts.at(-1)!.question}.`,
						);
					into.text = value;
				}
			}
			if (parts.length > 0) {
				for (const part of parts)
					if (part.options.length === 0 && part.text === undefined)
						throw new Refusal(
							`--q ${part.question} needs --option <n> or --text <t> after it.`,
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
					"agent answer needs --option <n> or --text <t> (or --q <question> before each question's).",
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
				throw new Refusal("--until takes idle, waiting or any.");
			const timeout = one(flags, "--timeout");
			const timeoutSeconds =
				timeout === undefined
					? DEFAULT_WAIT_SECONDS
					: count(timeout, "--timeout", 1, MAX_WAIT_SECONDS);
			const any = flags.switches.has("--any");
			const all = flags.switches.has("--all");
			if (any && all)
				throw new Refusal("--any and --all ask for different things.");
			const workspace = one(flags, "--workspace");
			if (!any && !all) {
				if (workspace !== undefined)
					throw new Refusal("--workspace goes with --any or --all.");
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
				"agent takes: list, show, new, read, send, interrupt, requests, answer, wait, stop, restart, resume, rename, meta, manage, keep; wait-background (a decoy: never wait on background work).",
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
