/**
 * One `devhub --tell` command being answered: who asks, and what the names its
 * words use mean to them. Each command has its own, so commands under way at
 * once (`agent wait` is answered minutes later) share nothing.
 */

import type { TypedNode } from "../../../model/tellArguments.js";
import {
	type Gate,
	gateRef,
	type NodeRef,
	taskRef,
} from "../../../model/plan.js";
import type { Trouble } from "../../../model/troubles.js";
import { CALLERS_MACHINE, type VerbCaller } from "../../../model/verbCards.js";
import { FROM_ITS_OWN_PANE } from "../../../model/agentCallers.js";
import { isOfDevhub, type TellCaller } from "./caller.js";
import { severalNamed } from "../../../model/severalNamed.js";
import { workspaceHolding } from "../../../model/workspaceHolding.js";
import { openAgent, openAgents } from "./agents.js";
import type {
	AgentId,
	AgentProfileId,
	WorkspaceId,
} from "../../../model/ids.js";
import {
	type EscalationNumber,
	type GateNumber,
	parseMarkedTaskNumber,
	taskMark,
	type TaskNumber,
	type TroubleNumber,
} from "../../../model/orchestrationNumbers.js";
import { joined } from "../../../model/japaneseSpacing.js";
import {
	namesOfMachine,
	THIS_MACHINE,
	type MachineId,
} from "../../../model/machineId.js";
import { machineCalled } from "../../../model/machineName.js";
import type { Closed, KeptLabel } from "../../../model/archive.js";
import type { Agent } from "../../../model/agent.js";
import type { RaisedBy } from "../../../model/screening.js";
import { noMemberText, memberAgentOf } from "../../../model/taskAgents.js";
import type { StartAsker, Task } from "../../../model/tasks.js";
import { leaderTo } from "../../orchestrator/memberMessages.js";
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
import type { TellAnswer, TellPorts, TellWorkspace } from "./ports.js";
import { type PreparedIssue } from "../../shell/issueAssignments.js";
import { noProfile } from "./words/profile.js";
import type { WorkspacePlace } from "./words/workspace.js";
import { stripSlashes, isAbsolutePath } from "../../../model/pathNames.js";
import { isAt } from "../../../model/location.js";
import { Refusal } from "../../../model/refusal.js";
import type { StartSide } from "../../../model/startRules.js";
import { named } from "../../../model/idNames.js";

export type CommandOf<V extends TellVerb, C = TellCommand> = C extends {
	readonly verb: infer Its;
}
	? V extends Its
		? C
		: never
	: never;

/**
 * A start of an Agent for a task (`agent new --task`, `issue assign --task`,
 * `agent resume` with a prompt) that `run_background` accepted, to be carried
 * out when its limit allows: the command whole, and what was settled of it when
 * it was typed. Never kept: a restart forgets it, and the loop asks again.
 */
export interface StartCommand {
	readonly command: CommandOf<"agent-new" | "issue-assign" | "agent-resume">;
	/**
	 * Where it goes, so that only the launch waits. The Workspace is held open
	 * until then (`MemberRuns.startsIn`).
	 */
	readonly prepared?: PreparedIssue | { readonly workspaceId: WorkspaceId };
	/** Without the asking command, which has its answer. */
	readonly caller?: TellCaller;
	/**
	 * Who asked and in what context, in words, for the agent it starts
	 * (`starts.ts`, `tag`).
	 */
	readonly startedBy?: string;
	/** As it was when it was typed (`TellCall.asker`). */
	readonly asker: StartAsker;
}

export type VerbTable<V extends TellVerb> = {
	readonly [Each in V]: (
		command: CommandOf<Each>,
		call: TellCall,
	) => TellAnswer | Promise<TellAnswer>;
};

export class TellCall {
	/**
	 * Set when the command changes something: written on what it starts
	 * (`starts.ts`, `tag`).
	 */
	acting: ({ readonly context: SessionContext } & ActedOn) | undefined;

	constructor(
		private readonly ports: TellPorts,
		readonly caller: TellCaller | undefined,
		/** The start being carried out: it is not accepted again. */
		private readonly start?: StartCommand,
	) {}

	get background(): boolean {
		return this.start !== undefined;
	}

	get prepared(): StartCommand["prepared"] {
		return this.start?.prepared;
	}

	get startedBy(): string | undefined {
		return this.start?.startedBy;
	}

	/**
	 * As DevHub has it now, and never what the caller says of itself: its
	 * environment is its own to write. None for a person's terminal and an outside
	 * caller, which the rule table does not limit.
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

	/** Read off the caller's id and what DevHub knows of that agent now. */
	asker(): StartAsker {
		if (this.start !== undefined) return this.start.asker;
		if (this.callerIsOrchestrator() || this.callerIsFork()) return "leader";
		const id = this.caller?.agentId;
		if (id === undefined) return "person";
		return openAgent(this.ports, id)?.managed === true ? "managed" : "person";
	}

	role(): string {
		return this.sessionContext()?.role ?? "unknown";
	}

	who(): VerbCaller {
		const asker = this.asker();
		if (asker === "leader") return "leader";
		if (this.sessionContext()?.role === MEMBER_ROLE) return "member";
		return this.caller?.agentId === undefined ? "person" : "agent";
	}

	/** An outside caller raises as the leader's side. */
	origin(): Exclude<RaisedBy, "devhub"> {
		return this.who() === "member" ? "member" : "leader";
	}

	/** The leader, or an agent it manages (a helper it started, `--managed`). */
	callerIsOrchestratorSide(): boolean {
		return this.asker() !== "person";
	}

	startSide(): StartSide {
		return this.callerIsOrchestratorSide() ? "leader" : "person";
	}

	/** `managed`: asked to be (`--managed`). */
	startsManaged({ managed }: { readonly managed?: boolean }): boolean {
		return managed === true || this.callerIsOrchestratorSide();
	}

	/** Undefined when it names none running. */
	agentIdOf(name: string): AgentId | undefined {
		try {
			return this.agent(name).id;
		} catch {
			return undefined;
		}
	}

	callerIsFork(): boolean {
		const id = this.caller?.agentId;
		return id !== undefined && this.ports.forks.isFork(id);
	}

	/**
	 * `text` as the caller sends it to agent `agentId`: the leader's is said to be
	 * the leader's (`leaderTo`).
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
	 * The main leader, and the subagents of its CLI: they run in its process, so
	 * their commands carry the `DEVHUB_ORIGIN` DevHub gave it at its start. A fork
	 * is an agent of its own.
	 */
	callerIsOrchestrator(): boolean {
		const id = this.caller?.agentId;
		return (
			id !== undefined && id === this.ports.orchestrator.orchestratorAgentId
		);
	}

	/** What each typed number means; one that stands no more, or never did, is refused. */
	task(number: TaskNumber): Task {
		return this.ports.taskStore.taskCalled(number);
	}

	escalation(number: EscalationNumber): Escalation {
		return this.ports.taskStore.escalationCalled(number);
	}

	trouble(number: TroubleNumber): Trouble {
		return this.ports.taskStore.troubleCalled(number);
	}

	gate(number: GateNumber): Gate {
		return this.ports.taskStore.gateCalled(number);
	}

	node(typed: TypedNode): NodeRef {
		return typed.kind === "task"
			? taskRef(this.task(typed.number).id)
			: gateRef(this.gate(typed.number).id);
	}

	/** The archive is read only: one that stands is not looked for there. */
	closedShown(label: KeptLabel): Closed | undefined {
		const open =
			label.kind === "task"
				? this.ports.taskStore.tasks()
				: this.ports.orchestrator.escalations.all();
		return open.some((one) => one.number === label.number)
			? undefined
			: this.ports.orchestrator.closedCalled(label);
	}

	/**
	 * The Agent `command` is about: the asker itself. There is no `--agent` for
	 * these on purpose: what they reach (the browser beside its pane, its secrets,
	 * its Workspace's group) is the asking Agent's own. `instead`: what the same
	 * command takes from outside an Agent, said with the refusal.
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
				`${command} はエージェントのものです。${FROM_ITS_OWN_PANE}（ここはターミナルで、エージェントではありません）。${instead}`,
			);
		const agent = openAgent(this.ports, caller.agentId);
		if (agent !== undefined) return agent;
		throw new Refusal(
			`尋ねているエージェント (${caller.agentId}) は、もう DevHub で開いていません。`,
		);
	}

	/** Undefined where no Agent is said to ask: a terminal's. */
	agentAsking(verb: readonly string[]): Agent | undefined {
		return this.caller?.agentId === undefined
			? undefined
			: this.callerAgent(verb);
	}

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
	 * What `--workspace <w>` names, for a command that can act on a folder no
	 * Workspace has open. An id, a name, `scratch` or `orchestrator` is an open
	 * Workspace (`findWorkspace`). A path (absolute by now) is the Workspace that
	 * has that folder open, and else that folder itself, on the machine the asking
	 * `devhub` runs on. A path that is no folder there is refused here.
	 */
	async place(name: string): Promise<WorkspacePlace> {
		if (!isAbsolutePath(name))
			return { kind: "workspace", workspace: this.workspace(name) };
		const root = stripSlashes(name);
		// Open somewhere this caller can mean, as `findWorkspace` reads a folder: on
		// its machine, or on any when it cannot say which, where two is a refusal.
		const open = this.ports
			.workspaces()
			.some((one) => isAt(one, this.caller?.machine, root));
		if (open) return { kind: "workspace", workspace: this.workspace(name) };
		const machine = this.callerMachine();
		const kind = await this.ports.pathKind(root, machine);
		if (kind !== "directory")
			throw new Refusal(
				`${root} ${kind === "absent" ? joined("は", machineCalled(namesOfMachine(machine), "にありません")) : "はフォルダではなくファイルです"}。--workspace には開いているワークスペースの id か名前、または${CALLERS_MACHINE}のフォルダのパスを渡してください。`,
			);
		return { kind: "folder", root, machine };
	}

	agent(name: string): Agent {
		const all = openAgents(this.ports);
		// `%T`: the task's member, open now.
		const number = parseMarkedTaskNumber(name);
		if (number !== undefined) {
			const task = this.task(number);
			const pick = this.ports.orchestrator.tasks.pickAgent(task.id, true);
			const found =
				pick === undefined
					? undefined
					: all.find((agent) => agent.id === pick.agent.agentId);
			if (found === undefined)
				throw new Refusal(
					memberAgentOf(task) === undefined
						? noMemberText(task)
						: `${taskMark(number)} の担当はいま開いていません。devhub --tell agent resume ${taskMark(number)} で戻してください。`,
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
		// An id it had before a resume or a reopen names the Agent still.
		const now = this.ports.agentNow(name);
		const again = all.find((agent) => agent.id === now);
		if (again !== undefined) return again;
		throw new Refusal(
			`${JSON.stringify(name)} というエージェントはいません。devhub --tell agent list で確かめてください。`,
		);
	}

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

	/** Refuses, as `said`, what an Agent may do to others and not to itself. */
	notSelf(agent: Agent, said: string): void {
		if (this.caller?.agentId === agent.id) throw new Refusal(said);
	}

	/** Whose a path it names, its files and its programs are. */
	callerMachine(): MachineId {
		return this.caller?.machine ?? THIS_MACHINE;
	}
}
