/**
 * One `devhub --tell` command being answered: who asks, and what the names
 * its words use mean to them. Each command has its own, so commands under way
 * at once (`agent wait` is answered minutes later) share nothing.
 */

import { isOfDevhub } from "./caller.js";
import { severalNamed } from "../../../model/severalNamed.js";
import { workspaceHolding } from "../../../model/workspaceHolding.js";
import { openAgent, openAgents } from "./agents.js";
import {
	taskMark,
	parseMarkedTaskId,
	type EscalationId,
	type TaskId,
} from "../../../model/orchestrationIds.js";
import type {
	WorkspaceId,
	AgentId,
	AgentProfileId,
} from "../../../model/ids.js";
import { joined } from "../../../model/japaneseSpacing.js";
import {
	namesOfMachine,
	THIS_MACHINE,
	type MachineId,
} from "../../../model/machineId.js";
import { machineCalled } from "../../../model/machineName.js";
import type { BoardRef } from "../../../model/archive.js";
import { raised, raisedRef } from "../../../model/raised.js";
import type { Agent } from "../../../model/agent.js";
import type { RaisedBy } from "../../../model/screening.js";
import { noMemberText, memberAgentOf } from "../../../model/taskAgents.js";
import type { StartAsker, Task } from "../../../model/tasks.js";
import { leaderTo } from "../../orchestrator/memberMessages.js";
import type { Closed } from "../../../model/archive.js";
import {
	closedRefusal,
	unknownRefusal,
} from "../../../model/archiveForAgents.js";
import {
	MEMBER_ROLE,
	memberContext,
	type ActedOn,
	type SessionContext,
} from "../../orchestrator/sessionContext.js";
import type { Escalation } from "../../../model/escalations.js";
import type { TellVerb, TellCommand } from "./command.js";
import {
	findWorkspace,
	noDefaultWorkspace,
} from "../../../model/workspaceNames.js";
import type { TellCaller } from "./caller.js";
import type { TellAnswer, TellPorts, TellWorkspace } from "./ports.js";
import { type PreparedIssue } from "../../shell/issueAssignments.js";
import { noProfile } from "./words/profile.js";
import type { WorkspacePlace } from "./words/workspace.js";
import { stripSlashes, isAbsolutePath } from "../../../model/pathNames.js";
import { isAt } from "../../../model/location.js";
import { Refusal } from "../../../model/refusal.js";
import type { StartSide } from "../../../model/startRules.js";
import type { VerbCaller } from "../../../model/verbCards.js";
import { named } from "../../../model/idNames.js";

/** The command of verb `V`. */
export type CommandOf<V extends TellVerb, C = TellCommand> = C extends {
	readonly verb: infer Its;
}
	? V extends Its
		? C
		: never
	: never;

/**
 * A start of an Agent for a task (`agent new --task`, `issue assign --task`,
 * `agent resume` with a prompt), accepted and carried out by `run_background`
 * when its limit allows (`TellService.runStart`): the command whole, and what
 * was settled of it when it was typed. Never kept: a restart forgets it, and
 * the loop asks again.
 */
export interface StartCommand {
	readonly command: CommandOf<"agent-new" | "issue-assign" | "agent-resume">;
	/**
	 * Where it goes, so that only the launch waits: an Issue's folder, the
	 * Workspace of a new agent. The Workspace is held open until then
	 * (`MemberRuns.startsIn`).
	 */
	readonly prepared?: PreparedIssue | { readonly workspaceId: WorkspaceId };
	/** Who asked, without the asking command, which has its answer: the start runs as theirs. */
	readonly caller?: TellCaller;
	/** Who asked and in what context, in words, for the agent it starts (`starts.ts`, `tag`). */
	readonly startedBy?: string;
	/**
	 * Who asked, as DevHub read it when it was typed (`TellCall.asker`), never
	 * from what the command says: what they may choose is theirs until it is
	 * carried out.
	 */
	readonly asker: StartAsker;
}

/** What answers each of the verbs `V`. */
export type VerbTable<V extends TellVerb> = {
	readonly [Each in V]: (
		command: CommandOf<Each>,
		call: TellCall,
	) => TellAnswer | Promise<TellAnswer>;
};

export class TellCall {
	/**
	 * What the caller's session is for and what the command names, when it
	 * changes something: written on what it starts (`starts.ts`, `tag`).
	 */
	acting: ({ readonly context: SessionContext } & ActedOn) | undefined;

	constructor(
		private readonly ports: TellPorts,
		readonly caller: TellCaller | undefined,
		/** The start being carried out, one `run_background` accepted: it is not accepted again. */
		private readonly start?: StartCommand,
	) {}

	/** Carrying out a start `run_background` accepted. */
	get background(): boolean {
		return this.start !== undefined;
	}

	/** What the start settled when it was typed. */
	get prepared(): StartCommand["prepared"] {
		return this.start?.prepared;
	}

	/** Who typed the start carried out now, and in what context (`StartCommand.startedBy`). */
	get startedBy(): string | undefined {
		return this.start?.startedBy;
	}

	/**
	 * What the caller's session is for, as DevHub has it now: the router;
	 * a running leader turn, from its delivery; an agent bound to an open task,
	 * that task's member; else none (a person's terminal, an outside caller),
	 * which the rule table does not limit. Never what the caller says of
	 * itself: its environment is its own to write.
	 */
	sessionContext(): SessionContext | undefined {
		const id = this.caller?.agentId;
		if (id === undefined) return undefined;
		const o = this.ports.orchestrator;
		if (id === o.orchestratorAgentId) return o.leaderTurns.routerContext();
		const fork = o.leaderTurns.forkContext(id);
		if (fork !== undefined) return fork;
		const bound = o.members.taskOf(id);
		return bound === undefined ? undefined : memberContext(bound);
	}

	/**
	 * Who asks: read off the caller's id and what DevHub knows of that agent
	 * now, never what the caller says of itself. A start carried out later has
	 * who asked it when it was typed: the leader's turn may be over since, or
	 * the agent no longer managed.
	 */
	asker(): StartAsker {
		if (this.start !== undefined) return this.start.asker;
		if (this.callerIsOrchestrator() || this.callerIsFork()) return "leader";
		const id = this.caller?.agentId;
		if (id === undefined) return "person";
		return openAgent(this.ports, id)?.managed === true ? "managed" : "person";
	}

	/** The caller's part, as a refusal is counted by it. */
	role(): string {
		return this.sessionContext()?.role ?? "unknown";
	}

	/** Who runs this, as the verbs' cards name them (`VerbCard.by`). */
	who(): VerbCaller {
		const asker = this.asker();
		if (asker === "leader") return "leader";
		if (this.sessionContext()?.role === MEMBER_ROLE) return "member";
		return this.caller?.agentId === undefined ? "person" : "agent";
	}

	/** Who raises what the caller raises: a task's member, or anyone else as the leader's side, an outside caller among them. */
	origin(): Exclude<RaisedBy, "devhub"> {
		return this.who() === "member" ? "member" : "leader";
	}

	/**
	 * Whether the caller is the orchestrator's side: the orchestrator agent,
	 * or an agent it manages (a helper it started, `--managed`). A folder it
	 * opens for its work is managed (`Workspace.managed`), and a start from it
	 * is GUI only (`leaderStarts`); any other caller's is not.
	 */
	callerIsOrchestratorSide(): boolean {
		return this.asker() !== "person";
	}

	/** Whose what it starts is (`model/startRules.ts`). */
	startSide(): StartSide {
		return this.callerIsOrchestratorSide() ? "leader" : "person";
	}

	/** Whether an agent it starts is managed: asked to be (`--managed`), or started from the orchestrator's side. */
	startsManaged({ managed }: { readonly managed?: boolean }): boolean {
		return managed === true || this.callerIsOrchestratorSide();
	}

	/** `name`'s agent id, or undefined when it names none running. */
	agentIdOf(name: string): AgentId | undefined {
		try {
			return this.agent(name).id;
		} catch {
			return undefined;
		}
	}

	/** Whether the caller is a fork of the orchestrator's session, acting for it. */
	callerIsFork(): boolean {
		const id = this.caller?.agentId;
		return id !== undefined && this.ports.forks.isFork(id);
	}

	/**
	 * `text` as the orchestrator side's sessions send it to agent `agentId`:
	 * said by the leader (the router and every fork of it), to a member of the
	 * task it is on (`leaderTo`). Anyone else's goes as written.
	 */
	bySpeaker(text: string, agentId: AgentId): string {
		if (this.asker() !== "leader") return text;
		return leaderTo(
			{
				ephemeral:
					this.ports.orchestrator.members.taskOf(agentId)?.ephemeral === true,
				kind: openAgent(this.ports, agentId)?.profile.kind,
			},
			text,
		);
	}

	/**
	 * Whether the caller is the orchestrator agent itself: the main leader,
	 * and the subagents of its CLI (they run in its process, so their
	 * commands carry the `DEVHUB_ORIGIN` DevHub gave it at its start). Read
	 * against the live orchestrator's id, never a role the caller states. A fork is an agent of its own.
	 */
	callerIsOrchestrator(): boolean {
		const id = this.caller?.agentId;
		return (
			id !== undefined && id === this.ports.orchestrator.orchestratorAgentId
		);
	}

	/**
	 * Escalation `id` as DevHub holds it; one closed and no longer held is
	 * refused with what it was (`closedRefusal`: the archive is read only).
	 */
	escalation(id: EscalationId): Escalation {
		const found = this.ports.orchestrator.escalations
			.all()
			.find((one) => one.id === id);
		if (found !== undefined) return found;
		const closed = this.ports.orchestrator.closed({ kind: "escalation", id });
		throw new Refusal(
			closed !== undefined
				? closedRefusal(closed)
				: `${unknownRefusal({ kind: "escalation", id })}困りごと ${raisedRef(raised("trouble", id))} は別の記録です (trouble show ${String(id)}、trouble list)。`,
		);
	}

	/**
	 * Task `id`, open; one closed is refused with what it was
	 * (`closedRefusal`: the archive is read only).
	 */
	task(id: TaskId): Task {
		const found = this.ports.taskStore.task(id);
		if (found !== undefined) return found;
		const closed = this.ports.orchestrator.closed({ kind: "task", id });
		throw new Refusal(
			closed !== undefined
				? closedRefusal(closed)
				: unknownRefusal({ kind: "task", id }),
		);
	}

	/** The closed one `ref` names, when it is not open: shown from the archive. */
	closedShown(ref: BoardRef): Closed | undefined {
		const open =
			ref.kind === "task"
				? this.ports.taskStore.task(ref.id) !== undefined
				: this.ports.orchestrator.escalations
						.all()
						.some((one) => one.id === ref.id);
		return open ? undefined : this.ports.orchestrator.closed(ref);
	}

	/**
	 * The Agent `command` is about: the asker itself, and no other. There
	 * is no `--agent` for these on purpose: what they reach (the browser
	 * beside its pane, its secrets, its Workspace's group) is the asking
	 * Agent's own. `verb`: the command's words, by which the refusal names
	 * it. `instead`: what the same command takes from outside an
	 * Agent, said with the refusal.
	 */
	callerAgent(verb: readonly string[], instead = ""): Agent {
		const caller = this.caller;
		// The command by its name in a sentence, which is not a line to run.
		const command = `devhub --tell ${verb.join(" ")}`;
		if (!isOfDevhub(caller))
			throw new Refusal(
				`${command} は DevHub のエージェントの中からだけ使えます（尋ねるエージェント自身についてのコマンドです）。この devhub はエージェントの中で動いていません。${instead}`,
			);
		if (caller.agentId === undefined)
			throw new Refusal(
				`${command} はエージェントのものです。エージェント自身のペーンから実行してください（ここはターミナルで、エージェントではありません）。${instead}`,
			);
		const agent = openAgent(this.ports, caller.agentId);
		if (agent !== undefined) return agent;
		throw new Refusal(
			`尋ねているエージェント (${caller.agentId}) は、もう DevHub で開いていません。`,
		);
	}

	/** `<w>` as given, or the asker's own Workspace when it is left out. */
	workspaceOrCallers(name: string | undefined): string {
		if (name !== undefined) return name;
		if (this.caller?.workspaceId !== undefined) return this.caller.workspaceId;
		throw noDefaultWorkspace(
			this.caller?.agentId === undefined ? "outside" : "unknown",
		);
	}

	workspace(name: string): TellWorkspace {
		return findWorkspace(this.ports.workspaces(), name, this.caller?.machine);
	}

	/**
	 * What `--workspace <w>` names, for every command that can act on a
	 * folder no Workspace has open (`agent new`, `session list`, `agent
	 * resume`): the one reading. An id, a name, `scratch` or `orchestrator`
	 * is an open Workspace (`findWorkspace`). A path (absolute by now:
	 * `./x`, `../x` and `~/x` were made so where they were typed) is the
	 * Workspace that has that folder open, and else that folder itself, on
	 * the machine the asking `devhub` runs on: an SSH Workspace's terminal
	 * names folders of its host, anything else this computer's. A path
	 * that is no folder there is refused here. The commands that act only
	 * on an open Workspace read the same names with `workspace`, which
	 * says how to open the folder.
	 */
	async place(name: string): Promise<WorkspacePlace> {
		if (!isAbsolutePath(name))
			return { kind: "workspace", workspace: this.workspace(name) };
		const root = stripSlashes(name);
		// Open somewhere this caller can mean (`findWorkspace`'s reading of a
		// folder: its machine's, or any machine's when it cannot say which,
		// where two is a refusal): that Workspace.
		const open = this.ports
			.workspaces()
			.some((one) => isAt(one, this.caller?.machine, root));
		if (open) return { kind: "workspace", workspace: this.workspace(name) };
		const machine = this.callerMachine();
		const kind = await this.ports.pathKind(root, machine);
		if (kind !== "directory")
			throw new Refusal(
				`${root} ${kind === "absent" ? joined("は", machineCalled(namesOfMachine(machine), "にありません")) : "はフォルダではなくファイルです"}。--workspace には開いているワークスペースの id か名前、またはこの devhub が動くマシンのフォルダのパスを渡してください。`,
			);
		return { kind: "folder", root, machine };
	}

	agent(name: string): Agent {
		const all = openAgents(this.ports);
		// `%T`: the task's member (`memberAgentOf`), open now.
		const id = parseMarkedTaskId(name);
		if (id !== undefined) {
			const task = this.task(id);
			const pick = this.ports.orchestrator.tasks.pickAgent(id, true);
			const found =
				pick === undefined
					? undefined
					: all.find((agent) => agent.id === pick.agent.agentId);
			if (found === undefined)
				throw new Refusal(
					memberAgentOf(task) === undefined
						? noMemberText(task)
						: `${taskMark(id)} の担当はいま開いていません。devhub --tell agent resume ${taskMark(id)} で戻してください。`,
				);
			return found;
		}
		const found = named(
			all,
			name,
			(agent) => agent.id,
			(agent) => agent.name === name,
		);
		if (found.length === 1) return found[0]!;
		if (found.length > 1)
			throw new Refusal(
				severalNamed(
					JSON.stringify(name),
					`${String(found.length)} 人のエージェント`,
					found.map((agent) => agent.id).join(", "),
				),
			);
		// An id it had before a resume names the Agent still.
		const now = this.ports.orchestrator.tasks.agentNow(name);
		const again = all.find((agent) => agent.id === now);
		if (again !== undefined) return again;
		throw new Refusal(
			`${JSON.stringify(name)} というエージェントはいません。devhub --tell agent list で確かめてください。`,
		);
	}

	/** A profile that has to be one of `profile list`. */
	profile(id: string): AgentProfileId {
		const profiles = this.ports.profiles();
		const found = profiles.find((profile) => profile.id === id);
		if (found === undefined) throw new Refusal(noProfile(id, profiles));
		return found.id;
	}

	workspaceOf(agent: Agent): TellWorkspace {
		const workspace = workspaceHolding(this.ports.workspaces(), agent.id);
		if (workspace === undefined)
			throw new Refusal(
				`エージェント ${agent.id} は開いているワークスペースのどれにもいません。`,
			);
		return workspace;
	}

	/** What an Agent may do to others and not to itself: refused, as `said`, where the caller is `agent`. */
	notSelf(agent: Agent, said: string): void {
		if (this.caller?.agentId === agent.id) throw new Refusal(said);
	}

	/** The machine the asking `devhub` is on: whose a path it names, its files and its programs are. */
	callerMachine(): MachineId {
		return this.caller?.machine ?? THIS_MACHINE;
	}
}
