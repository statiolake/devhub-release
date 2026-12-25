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
 * (see `tell/ports.ts`). The one thing deliberately left out is a
 * permission prompt: whether a tool call may run is the person's decision, in
 * DevHub, and no command line can make it for them.
 */

import type { Estimate } from "../../../model/plan.js";
import type { DevhubSkillName } from "../../agent/devhubSkill.js";
import { type PendingState } from "../../../model/escalations.js";
import type { OrchestratorMode } from "../../../model/orchestratorModes.js";
import type { DevhubLinkKind } from "../../../model/devhubLink.js";
import type { ScreenJudgement } from "../../../model/screening.js";
import type {
	TaskId,
	EscalationId,
	TroubleId,
	GateId,
} from "../../../model/orchestrationIds.js";
import type { LoopRequest } from "../../../model/agentLoop.js";
import type { AgentGrant } from "../../../model/grants.js";
import type { GoalRequest } from "../../../model/goal.js";
import type { GateTerm } from "../../../model/gateTerms.js";
import type {
	AskedKind,
	EscalationKind,
} from "../../../model/escalationKinds.js";
import {
	RAISE_NEW,
	helpEntry,
	type DecoyName,
} from "../../../model/ruleCards.js";
import type { NodeRef } from "../../../model/plan.js";
import type { PriorityPlace } from "../../../model/priority.js";
import type {
	TokenGrouping,
	TokenView,
} from "../../../model/tokenGroupings.js";
import type { TokenSince } from "./tokens.js";
import { TellLine, type ByName } from "./line.js";
import { LINES, type DeclaredVerb } from "./lines.js";
import { Refusal } from "../../../model/refusal.js";
import { TEXT_RULE } from "../../../model/tellArguments.js";
import {
	DEFAULT_READ_LAST,
	DEFAULT_SESSIONS_LIMIT,
	DEFAULT_AGENT_WAIT_SECONDS,
	formOf,
	synopsisOfVerb,
	formsOf,
	helpOf,
	helpUnder,
	VERB_CARDS,
	type CardedVerb,
	type DeclaredCard,
	type AgentWaitUntil,
} from "../../../model/verbCards.js";
import { asksForHelp } from "../../../model/argumentWords.js";
import { signatureText } from "../../../model/commandLine.js";
import { PANE_DECLARATIONS } from "../../../model/paneCommands.js";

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

/**
 * The commands that are more than their verb's arguments by name: those
 * its line makes together (`lines.ts`), and those DevHub adds to one once it
 * is read.
 */
type MadeCommand =
	| {
			readonly verb: "help";
			/** The words `--help` was typed with: the command it is asked of. */
			readonly of?: readonly string[];
	  }
	/**
	 * The /devhub skill's text, for an agent DevHub did not start; with
	 * `orchestrator`, the /devhub-orchestrator skill's instead.
	 */
	| {
			readonly verb: "skill";
			readonly orchestrator?: true;
			readonly config?: true;
			/** `--member`, `--terminal`, `--browser`: that on-demand skill beside /devhub. */
			readonly name?: Exclude<DevhubSkillName, "devhub">;
	  }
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
			/** The window's Rename…: a name, or `clear` back to DevHub's label. */
			readonly verb: "agent-rename";
			readonly agent: string;
			/** Absent: `--clear`. */
			readonly name?: string;
	  }
	| {
			/** An agent's own key/value pairs, said. */
			readonly verb: "agent-meta-show";
			readonly agent: string;
	  }
	| ({
			/** One of them set, or unset. */
			readonly verb: "agent-meta";
			readonly agent: string;
	  } & (
			| { readonly op: "set"; readonly key: string; readonly value: string }
			| { readonly op: "unset"; readonly key: string }
	  ))
	| {
			/** `secrets approve`: what waits for the person's word. */
			readonly verb: "secrets-approve-waiting";
	  }
	| {
			readonly verb: "secrets-approve";
			readonly request: string;
			readonly user?: string;
	  }
	| {
			/** `agent-access A`: its grants, said. */
			readonly verb: "agent-access-show";
			readonly agent: string;
	  }
	| {
			/** `agent-access A <grant>=off…`: some taken away, none given. */
			readonly verb: "agent-access-take";
			readonly agent: string;
			readonly set: readonly {
				readonly grant: AgentGrant;
				readonly on: boolean;
			}[];
	  }
	| {
			readonly verb: "agent-child";
			readonly text: string;
			/** Absent: what it is asked, in short. */
			readonly name?: string;
			/** Absent: the asking Agent's own, and with it its model. */
			readonly profile?: string;
			readonly model?: string;
			/** The session of an earlier child, gone on with. */
			readonly resume?: string;
			readonly background?: boolean;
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
			readonly task?: TaskId;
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
			readonly verb: "issue-assign";
			readonly url: string;
			/**
			 * `--repo`: the code repository's GitHub URL. Absent: `--task`'s
			 * repository, else the Issue's own (`tell/verbs/issue.ts`).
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
			readonly task?: TaskId;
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
	/**
	 * Set, pause, resume, stop or put off a GUI Agent's loop
	 * (`model/agentLoop.ts`); no `agent`: the asking Agent's own. `set` with
	 * the instruction as `text` (which may be `-`), `every` in ms (absent:
	 * the Agent chooses); `next` with `every`.
	 */
	| {
			readonly verb: "agent-loop";
			readonly agent?: string;
			readonly action: LoopRequest["action"];
			readonly text?: string;
			readonly every?: number;
			readonly times?: number;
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
			 * (`model/taskAgents.ts`), on its latest session.
			 */
			readonly verb: "agent-resume";
			readonly session: string;
			/** Sent as its first message once it is back (`-`: stdin). */
			readonly prompt?: string;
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
	 * (ssh's pipe) or refused.
	 */
	| {
			readonly verb: "secrets-askpass";
			readonly prompt: string;
	  }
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
	/**
	 * The canonical `devhub:` link to a place (`model/devhubLink.ts`), checked
	 * against what is open. `target` is the agent, workspace, task id, escalation id or
	 * session; for `file`, the absolute path (made so on the CLI's side).
	 */
	| {
			readonly verb: "link";
			readonly kind: DevhubLinkKind;
			readonly target?: string;
			readonly line?: number;
			readonly column?: number;
	  }
	// --- the Orchestrator row (`docs/orchestrator.md`) ----------------------
	| {
			/** `escalation edit ID --agent A`: another of the task's agents to contact. */
			readonly verb: "escalation-edit";
			readonly id: EscalationId;
			/** `--agent`: the task's agent to contact. */
			readonly agent?: string;
			/** `--title`, `--body`: the raiser's draft amended (`WordsChanges`). */
			readonly title?: string;
			readonly body?: string;
			/** `--attach` (with `--body`): pictures, each placed in the new body by its file name. */
			readonly attachments?: readonly TellAttachment[];
			/**
			 * `--no-visual-appropriate`: words are enough for it, no figure
			 * needed (`model/escalationVisuals.ts`); recorded.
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
			readonly task?: TaskId;
	  }
	| ({
			/**
			 * `trouble screen N answer --text W --reason R` / `trouble screen N
			 * release --reason R`: the leader's check of an agent's report —
			 * settled without the master (closed, the task told the words), or
			 * raised to the master.
			 */
			readonly verb: "trouble-screen";
			readonly id: TroubleId;
	  } & ScreenJudgement)
	| {
			/** `memory edit N --text T`: line N of the leader's memory rewritten. */
			readonly verb: "memory-edit";
			readonly line: number;
			readonly text: string;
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
			/** `--returned N --reply TEXT`: the escalation the screener sent back that this one follows, and what its raiser says to that. */
			readonly returned?: { readonly id: EscalationId; readonly reply: string };
			/** `--event E [--pr URL]`: what a suppress_event mutes. */
			readonly suppress?: { readonly event: string; readonly pr?: string };
			readonly task: TaskId;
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
			 * `--no-visual-appropriate`: words are enough for it, no figure
			 * needed (`model/escalationVisuals.ts`); recorded.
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
	| ({
			/**
			 * The leader's proxy turn's verdict on a member's escalation
			 * (`docs/orchestrator.md`, "Screening: the screener, then the leader"):
			 * answered by the leader for the master (`--text`: its words for the
			 * member), or released as written.
			 */
			readonly verb: "escalation-screen";
			readonly id: EscalationId;
	  } & ScreenJudgement)
	| {
			/** A withdrawn escalation raised again as it was (`escalation reraise`). */
			readonly verb: "escalation-reraise";
			readonly id: EscalationId;
			/** `--reply`: what its raiser says to the screener's return of it. */
			readonly reply?: string;
	  }
	| {
			readonly verb: "escalation-list";
			readonly state?: PendingState;
			readonly task?: TaskId;
			/** `--kind approval`: of that kind. */
			readonly kind?: EscalationKind;
			/** `--cause gate.check`: raised in that kind of delivery (every state). */
			readonly cause?: string;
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
			readonly estimate?: Estimate;
			readonly scope?: readonly string[];
			/** `--priority V` / `--priority-before T` / `--priority-after T`: its priority. */
			readonly priority?: PriorityPlace;
			/** `--ephemeral`: a custom timer's scratch task (`Task.ephemeral`). */
			readonly ephemeral?: true;
	  }
	| {
			readonly verb: "task-edit";
			readonly id: TaskId;
			readonly title?: string;
			readonly estimate?: Estimate;
			/** Replaces the scope (`--no-scope`: `[]`). */
			readonly scope?: readonly string[];
	  }
	| {
			/** Its own deadline (`--clear`: taken away). */
			readonly verb: "task-deadline";
			readonly id: TaskId;
			readonly at?: number;
	  }
	| {
			/** `task after T A,B`: T after them; `before`: they after T. */
			readonly verb: "task-after" | "task-before";
			readonly id: TaskId;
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
				readonly id: TaskId;
				readonly after: readonly TaskId[];
			}[];
	  }
	| {
			readonly verb: "task-gate-new";
			readonly before: readonly NodeRef[];
			readonly after?: readonly NodeRef[];
			readonly until: readonly GateTerm[];
			/** `--by`, as given (`agent=` is resolved by the service). */
			readonly by?: string;
			readonly note?: string;
			readonly expectMs?: number;
			readonly expectAt?: number;
	  }
	| {
			/** Every open task, in descending priority. */
			readonly verb: "task-priority";
			readonly order: readonly TaskId[];
	  }
	| {
			/** Checked, and not met yet: what was checked. */
			readonly verb: "task-gate-wait";
			readonly id: GateId;
			readonly note: string;
	  }
	| {
			readonly verb: "task-gate-edit";
			readonly id: GateId;
			/** `--until`, given whole: the gate's new conditions (any of). */
			readonly until?: readonly GateTerm[];
			readonly by?: string;
			readonly note?: string;
			readonly expectMs?: number;
			readonly expectAt?: number;
	  }
	| {
			/** `task link T <url>`: a pull request of T's work, on its record. */
			readonly verb: "task-link";
			readonly id: TaskId;
			readonly url: string;
	  }
	| {
			readonly verb: "task-bind";
			readonly id: TaskId;
			readonly agent: string;
	  }
	| {
			/**
			 * The work is declared done (`docs/orchestrator.md`, "Completion"):
			 * the task's `done` escalation, its report the body.
			 */
			readonly verb: "task-done";
			readonly id: TaskId;
			/** `--agent`: the task's agent it is from and the answer is for. */
			readonly agent?: string;
			readonly title?: string;
			readonly body: string;
			readonly links: readonly string[];
			readonly linkLabels?: Readonly<Record<string, string>>;
			readonly attachments?: readonly TellAttachment[];
			/**
			 * `--no-visual-appropriate`: words are enough for it, no figure
			 * needed (`model/escalationVisuals.ts`); recorded.
			 */
			readonly noVisualAppropriate?: true;
	  }
	| {
			readonly verb: "task-workflow-enter";
			readonly id: TaskId;
			readonly state?: string;
			readonly project?: string;
	  }
	| {
			readonly verb: "orchestrator-start";
			/** Required: the folder it runs in (the window reads orchestrator.root). */
			readonly root?: string;
			/** Sent in place of the init event's message. */
			readonly prompt?: string;
	  }
	/** The mode (full, saving, off), said. */
	| { readonly verb: "orchestrator-mode-show" }
	/** One chosen. */
	| {
			readonly verb: "orchestrator-mode";
			readonly mode: OrchestratorMode;
	  }
	/** Drop waiting deliveries (or a failed one held): `forks drop`. */
	| {
			readonly verb: "orchestrator-forks-drop";
			/** One by its key; absent with `allWaiting`. */
			readonly key?: string;
			/** The person's own words too, for this one. */
			readonly words?: true;
			readonly allWaiting?: true;
	  }
	/** A `custom.NAME` event: at once, or kept until on; filtered: refused. */
	| {
			readonly verb: "orchestrator-emit";
			readonly type: string;
			readonly text: string;
	  };

/** The verbs of the Workspace's browser (`model/browserVerbCards.ts`). */
export type BrowserVerb = Extract<DeclaredVerb, `browser-${string}`>;

/** Where a `browser` command ran: its relative paths, and its script's. */
type RanIn = { readonly cwd?: string };

/** The verbs whose command is what their card says they take. */
type TakenVerb = Exclude<
	DeclaredVerb,
	MadeCommand["verb"] | BrowserVerb | "settings-check"
>;

/**
 * A verb and what it is asked with. What a card says its verb takes
 * (`model/verbCards.ts`) is not said here again.
 */
export type TellCommand =
	| MadeCommand
	| {
			readonly [V in TakenVerb]: { readonly verb: V } & ByName<
				DeclaredCard<V>["takes"]
			>;
	  }[TakenVerb]
	| {
			readonly [V in Exclude<BrowserVerb, "browser-run">]: {
				readonly verb: V;
			} & ByName<DeclaredCard<V>["takes"]> &
				RanIn;
	  }[Exclude<BrowserVerb, "browser-run">]
	| ({
			readonly verb: "settings-check";
			/** The text of `file`, read where the command ran. */
			readonly source?: string;
	  } & ByName<DeclaredCard<"settings-check">["takes"]>)
	| ({
			readonly verb: "browser-run";
			/** The script's text, read where the command ran, or piped in (`filename` `stdin`). */
			readonly source?: string;
	  } & ByName<DeclaredCard<"browser-run">["takes"]> &
			RanIn);

/** A verb of `devhub --tell`. */
export type TellVerb = TellCommand["verb"];

/** `browser` in `--help`: what its verbs' own entries stand between. */
const BROWSER_USAGE = `browser (ワークスペースのブラウザ。横のブラウザのペーンにあり、Playwright MCP のツールで操作する)
  Web ページやローカルの開発サーバーを見る・撮るときは、このブラウザを使う。
  Playwright や puppeteer を入れたり、ブラウザのスクリプトを書いたりしない。
    browser navigate http://localhost:5173/
    browser wait-for --load
    browser take-screenshot --full-page        # PNG に保存される: そのファイルを読む
${helpOf("browser")}
  --tab N はタブの番号 (tabs list の、0 から)。なければ自分の今のタブ。
  マスターがこのエージェントに DevHub のブラウザ (Full Session かプライベート) を
  許可していない間は断る (許可はエージェントごとで、[browser] agent_access がなければ
  何もない)。そのときはマスターに一度許可を頼み、繰り返さず、
  自分のブラウザを代わりに使わない。マスターが操作を引き取っている間も断る。`;

/**
 * `pane` and `term` in `--help`: from their declarations, the same the `:`
 * line's `:pane --help` shows, without the `--workspace` every line takes.
 */
const PANE_USAGE = [
	"pane / term (自分のワークスペースのターミナル: そのペーンとタブ、その中で動くもの。どの行も",
	"             --workspace <w> を取る。ペーンは id (r…、pane list の)、focused、self、または",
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

export const TELL_USAGE = `devhub --tell — 動いている DevHub に、ウインドウでできることを頼む。

usage: devhub --tell [--json] [--as <name>] <subcommand> [arguments]

${helpEntry("  --json", "答えをテキストではなく JSON で出す (スクリプトとエージェント向け)")}
${helpEntry("  --as <name>", 'DevHub が起動していない呼び出し元 (Claude Desktop、スクリプト) の名前。agent wait --any で何を読んだかをこの名前で記録し、マスターに聞くときもこの名前で呼ぶ。付けなければそうした呼び出し元はすべて 1 つの "external"。DevHub の中では断る (呼び出し元はそのエージェント)')}
${helpEntry("  --help, -h", "この説明。コマンドに付ければそのコマンドの、名詞だけ (task、escalation、…) に付ければその名詞のコマンドの説明だけ (-- より前ならどこに置いてもよい)")}
${helpEntry("  --<flag> <文>|-", TEXT_RULE)}
${helpEntry("  --", "これより後の語はすべて位置引数として読む (- で始まる語など)。これより前で、どのコマンドも取らないオプションは位置引数として読まずに断る")}

${helpOf("skill", "settings")}

何かを始めたり作ったりするコマンドは、選ぶことをすべて引数で受け取る。必須のフラグには
既定がないので、結果はマスターの設定や一覧の先頭に左右されない。値は profile list と
issue actions で見る。足りない呼び出しは何も変えず、足りないフラグとその値を言う。

workspaces
${helpOf("workspace")}

agents
${helpOf("profile", "agent", "session")}

group chat (docs/group-chat.md: ワークスペースの GUI エージェントとマスターの 1 つの会話。
エージェントはマスターがグループのタブで加える)
${helpOf("group")}

issues
${helpOf("issue")}

${BROWSER_USAGE}

${PANE_USAGE}

app
${helpOf("usage", "secrets", "agent-access", "extensions", "command", "run", "focus", "debug", "perf", "notify", "link")}

<w> はワークスペースの id、フォルダ、名前、"scratch"、"orchestrator" (リーダーのフォルダ、
Orchestrator 行のワークスペース)。フォルダは devhub が動くマシンのもの (SSH ホストなら
ホストのもの)。パス (/x、./x、../x、~/x) で書けばいつもフォルダで、それを開いている
ワークスペース。agent new、session list、agent resume では、開いているものがなければ
そのフォルダそのもの (agent new は選択もフォーカスもせずに開くか、クローンのメインの
チェックアウトなら --branch の worktree を作り、クローンは開かない)。ほかのコマンドは
開いているワークスペースに対して働き、先にフォルダを開くよう言う (workspace open <path>)。
<a> はエージェントの id (か、一意に決まるその先頭) か名前。<session> は session list の
セッションの id (か、一意に決まるその先頭)。

--tell のコマンドはウインドウに選択やシートを出さない。focus (と明示した --focus) のほか
は、ウインドウの選択や表示を変えず、キーボードを移さず、前面にも出さない: コマンドが作るも
のは Sidebar に選択せずに出る (例外は、選択中のワークスペースを閉じたとき: 行がなくなり、
次の行を選ぶ)。ウインドウなら聞くところは、コマンドが答えを引数で受け取る。

orchestrator (Orchestrator 行: タスク、エスカレーション、イベント)
${helpOf("board", "status", "task", "escalation", "trouble", "memory", "orchestrator")}

残っている既定は決まっていて、設定からは読まない: agent read … --last ${String(DEFAULT_READ_LAST)}、agent wait … --until any
--timeout ${String(DEFAULT_AGENT_WAIT_SECONDS)}、session list --limit ${String(DEFAULT_SESSIONS_LIMIT)}、session list と agent resume がセッションを探す自分の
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

// --- the verbs, by their cards ------------------------------------------------

/** The verbs that are gone, by the words they were typed as: where each went. */
const GONE: Readonly<Record<string, string>> = {
	sure: "sure はなくなりました。ゲートはすぐ作られます (確認待ちはありません)。要らないゲートなら devhub --tell task gate remove <g> で外してください。",
	"agent keep":
		"agent keep はなくなりました。エージェントをタスクに付け (task bind T A)、待つものを計画に書いてタスクを待たせてください: ほかのタスクなら task after T <task>、ほかのことなら task gate new --before T --until <条件> --expect <いつごろ>。",
	"escalation revise": `escalation revise はなくなりました。取り下げたエスカレーションを同じ文面のまま上げ直すなら escalation reraise ID、文面を変えるなら (差し戻されたものは --returned ID --reply "<返事>" も付けて) ${RAISE_NEW}。`,
	"escalation recheck":
		"escalation recheck はなくなりました。DevHub は、メンバーが動き出したとき、タスクが閉じたとき、マスターが一括再確認したとき (orchestrator recheck) にエスカレーションを取り下げ、上げた者に見直すよう伝えます。取り下げられてもまだ困っているなら、変わったことを添えて上げ直してください (escalation reraise ID)。",
	...goneFrom(
		"escalation",
		["return", "release"],
		(verb) =>
			`${verb} はなくなりました。リーダーの代理判断の番は escalation screen ID answer --text "<メンバーへの言葉>" --reason "<理由>" で代理回答し、回答してはいけない部類だけ escalation screen ID release --reason "<理由>" で上げてください。`,
	),
	"escalation answer":
		'escalation answer はなくなりました。リーダーの代理判断の番は escalation screen ID answer --text "<メンバーへの言葉>" --reason "<理由>" でメンバーのエスカレーションに代理回答します。ボードに出たものに答えるのはマスターだけです。通知には答えず、対応してください。',
	"escalation resolve":
		"escalation resolve はなくなりました。開いている問いは答えか escalation withdraw で終わります。まだマスターが要る問いは新しいエスカレーションにしてください (escalation new --task T …)。",
	...goneFrom(
		"escalation",
		["ask", "close", "hold", "wait", "resume", "link"],
		(verb) =>
			`${verb} はなくなりました。エスカレーションは 1 つの問いとその答えです。続きは同じタスクの新しいもの (escalation new --task T …)、もう成り立たないものは取り下げ (escalation withdraw ID)、待ちは計画 (task after / task gate new)、リンクはタスク (task link) でしてください。`,
	),
	"trouble resolve":
		'trouble resolve はなくなりました。確かめて閉じるなら trouble screen N answer --text "<メンバーへの言葉>" --reason "<何がどうだったか>" を使ってください (メンバーへの言葉も一緒に届くので、agent send は要りません)。',
	"trouble pass":
		'trouble pass はなくなりました。マスターに上げるなら trouble screen N release --reason "<確かめたこと>" を使ってください。',
	bug: `bug はなくなり、trouble (困りごと) になりました。${formOf("trouble-new")} で上げ、開いているものは trouble list で見てください。`,
	"browser resize":
		"browser resize はなくなりました。ブラウザの大きさはマスターのペーンの大きさで、DevHub はエージェントのためには変えません。別の幅で見るには、その幅を前提に browser evaluate するか、マスターに頼んでください。",
	attachment:
		"attachment はなくなりました。画像は見せるエスカレーションに添付してください: escalation new … --attach FILE[=CAPTION]。",
	memo: "memo はなくなりました (タスクにメモはありません)。",
	"task unqueue":
		"task unqueue はなくなりました。開始はすぐ受け付け、上限が許すときに DevHub が実行します (run_background) — 捨てる待ち行列はありません。要らなくなった開始は、エージェントが起動してから止めるか (agent stop)、タスクを task drop してください。",
	"task status":
		"task status はなくなりました。タスクの状態は計画から導かれます。前のものが終わっていない (task after T <task>) か、前のゲートが満たされていない (task gate new --before T …) と待ち、そうでなければ動かせます。",
	"orchestrator request":
		"orchestrator request はなくなりました。タスクはボードの + で作ります (task list)。",
	...goneFrom(
		"orchestrator timer",
		["set", "clear"],
		(verb) =>
			`${verb} はなくなりました。リーダーは自分のタイマーを作りません。待ちはゲート (task gate new --until …)、繰り返しの仕事はマスターの [[orchestrator.timers]] です。`,
	),
};

/** The verbs of a noun that went the same way, each by its name. */
function goneFrom(
	noun: string,
	verbs: readonly string[],
	words: (verb: string) => string,
): Readonly<Record<string, string>> {
	return Object.fromEntries(
		verbs.map((verb) => [`${noun} ${verb}`, words(`${noun} ${verb}`)]),
	);
}

/** `table` by the words of its keys, the longest first. */
function byWords<T>(
	table: readonly (readonly [string, T])[],
): readonly { readonly words: readonly string[]; readonly of: T }[] {
	return table
		.map(([words, of]) => ({ words: words.split(" "), of }))
		.sort((a, b) => b.words.length - a.words.length);
}

/** Each verb by the words it is typed as; one that is a line of another's has none of its own. */
const SPELLED = (Object.keys(VERB_CARDS) as CardedVerb[])
	.filter((verb): verb is DeclaredVerb => "takes" in VERB_CARDS[verb])
	.map((verb) => [VERB_CARDS[verb].spelled, verb] as const);
const TYPED = byWords(SPELLED);
const GONE_AS = byWords(Object.entries(GONE));

/**
 * The nouns: words a verb begins with that are none themselves, each with
 * the words that go on from it, in the cards' order.
 */
const NOUNS = byWords(nounsOf(SPELLED.map(([spelled]) => spelled)));

function nounsOf(
	spelled: readonly string[],
): readonly (readonly [string, readonly string[]])[] {
	const nouns = new Map<string, Set<string>>();
	for (const words of spelled.map((one) => one.split(" ")))
		for (let at = 1; at < words.length; at += 1) {
			const noun = words.slice(0, at).join(" ");
			nouns.set(noun, (nouns.get(noun) ?? new Set()).add(words[at]!));
		}
	return [...nouns]
		.filter(([noun]) => !spelled.includes(noun))
		.map(([noun, following]) => [noun, [...following]]);
}

/** A line that stops at a noun, or goes on from it to no verb of it. */
function unfinished(
	noun: string,
	following: readonly string[],
	next: string | undefined,
): string {
	const named =
		following.length > 2
			? `${following.join("、")} のどれか`
			: `${following.join(" か ")} `;
	const not = next === undefined ? "" : ` (${JSON.stringify(next)} ではなく)`;
	return `${noun} のあとには ${named}を付けてください${not}。形は次のとおりです:\n${formsOf(noun)}`;
}

/** What of `table` a line begins with. */
function begunWith<T extends { readonly words: readonly string[] }>(
	table: readonly T[],
	args: readonly string[],
): T | undefined {
	return table.find(({ words }) =>
		words.every((word, index) => args[index] === word),
	);
}

/** `words`, what stands after the words `verb` is typed as, made its command. */
function readVerb(verb: DeclaredVerb, words: readonly string[]): TellCommand {
	const line = new TellLine(VERB_CARDS[verb].takes, words, () =>
		synopsisOfVerb(verb),
	);
	const read = LINES[verb] as ((read: typeof line) => TellCommand) | undefined;
	return read?.(line) ?? ({ verb, ...line.byName() } as unknown as TellCommand);
}

/**
 * What `--help` answers: the command `of` begins with, or a noun's commands,
 * alone — the whole of it is longer than an Agent is shown of one answer —;
 * asked of none, all of it.
 */
export function tellHelp(of: readonly string[] = []): string {
	const words = (begunWith(TYPED, of) ?? begunWith(NOUNS, of))?.words ?? [];
	const said =
		words.join(" ") === "browser"
			? BROWSER_USAGE
			: words[0] === "pane" || words[0] === "term"
				? PANE_USAGE
				: helpUnder(words.join(" "));
	return said === undefined
		? TELL_USAGE
		: `${said}\n\nほかのコマンドと、どのコマンドも取る語 (--json、--as、文の渡し方、--): devhub --tell help`;
}

/** The words `--help` is asked of: from the command's first on, past `--tell`'s own. */
function helpAskedOf(argv: readonly string[]): readonly string[] {
	const words = argv.filter((word) => word !== "--help" && word !== "-h");
	const first = words.findIndex(
		(word, at) => !word.startsWith("-") && words[at - 1] !== "--as",
	);
	return first < 0 ? [] : words.slice(first);
}

/** The nouns that are their own `list`, typed alone. */
const LISTED_BARE: Readonly<Record<string, DeclaredVerb>> = {
	task: "task-list",
	"browser tabs": "browser-tabs-list",
};

function readWords(args: readonly string[]): TellCommand {
	const verb = begunWith(TYPED, args);
	if (verb !== undefined)
		return readVerb(verb.of, args.slice(verb.words.length));
	const [head, next] = args;
	if (head === undefined) return { verb: "help" };
	const bare = LISTED_BARE[args.join(" ")];
	if (bare !== undefined) return readVerb(bare, []);
	if (head === "agent" && next === "wait-background")
		return { verb: "decoy", name: "wait_background" };
	const gone = begunWith(GONE_AS, args);
	if (gone !== undefined) throw new Refusal(gone.of);
	const noun = begunWith(NOUNS, args);
	if (noun === undefined)
		throw new Refusal(
			`${JSON.stringify(head)} は --tell のサブコマンドではありません。devhub --tell help で確かめてください。`,
		);
	throw new Refusal(
		unfinished(noun.words.join(" "), noun.of, args[noun.words.length]),
	);
}

/**
 * `devhub --tell …`, everything after `--tell`.
 *
 * Paths are left as typed, and text given as `-` is left as `-`:
 * `request.ts` expands the paths against the cwd the command sent, and asks
 * the command for what is piped in when a `-` stands for text.
 */
export function parseTellArguments(argv: readonly string[]): TellParse {
	// Help wherever it stands, for every verb (`model/argumentWords.ts`).
	if (asksForHelp(argv))
		return {
			kind: "tell",
			command: { verb: "help", of: helpAskedOf(argv) },
			json: false,
		};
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
		const command = readWords(args);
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
