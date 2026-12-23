/**
 * One `devhub --tell` command being answered: who asks, and what the names
 * its words use mean to them. Each command has its own, so commands under way
 * at once (`agent wait` is answered minutes later) share nothing.
 */

import { joined } from "../../../model/japaneseSpacing.js";
import {
	namesOfMachine,
	THIS_MACHINE,
	type MachineId,
} from "../../../model/machineId.js";
import { machineCalled } from "../../../model/machineName.js";
import { type Numbered } from "../../../model/archive.js";
import { escalationTold } from "../../orchestrator/boardWire.js";
import type { EscalationId, TaskId } from "../../../model/orchestrationIds.js";
import { escalationRef } from "../../../model/raised.js";
import type { Agent } from "../../../model/agent.js";
import type { AgentId } from "../../../model/ids.js";
import type { RaisedBy } from "../../../model/screening.js";
import type { StartAsker } from "../../../model/tasks.js";
import { leaderTo } from "../../orchestrator/memberMessages.js";
import type { Closed } from "../../../model/archive.js";
import { closedRefusal } from "../../../model/archiveForAgents.js";
import {
	memberContext,
	type SessionContext,
} from "../../orchestrator/sessionContext.js";
import type {
	EscalationTold,
	TaskTold,
} from "../../../ipc/orchestratorBoard.js";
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
import { stripSlashes } from "../../../model/pathNames.js";
import { Refusal } from "../../../model/refusal.js";
import type { VerbCaller } from "../../../model/verbCards.js";
import { parseMarkedTaskId } from "../../../model/plan.js";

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
	readonly prepared?: PreparedIssue | { readonly workspaceId: string };
	/** Who asked: the command runs as theirs. */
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
	acting:
		| {
				readonly context: SessionContext;
				readonly also: boolean;
				readonly tasks: readonly TaskId[];
		  }
		| undefined;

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
	 * What the caller's session is for, the live state first: the router;
	 * a running leader turn, from its delivery; an agent bound to an open task,
	 * that task's member (whatever its environment said at its start); else
	 * its `DEVHUB_CONTEXT` hint; else none (a person's terminal, an outside
	 * caller), which the rule table does not limit.
	 */
	sessionContext(): SessionContext | undefined {
		const caller = this.caller;
		const id = caller?.agentId;
		if (id === undefined) return undefined;
		const o = this.ports.orchestrator;
		if (id === o.orchestratorAgentId) return o.leaderTurns.routerContext();
		const fork = o.leaderTurns.forkContext(id);
		if (fork !== undefined) return fork;
		const bound = o.members.taskOf(id);
		return bound === undefined ? caller?.context : memberContext(bound);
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
		const agent = this.ports
			.workspaces()
			.flatMap((workspace) => workspace.agents)
			.find((one) => one.id === id);
		return agent?.managed === true ? "managed" : "person";
	}

	/** Who runs this, as the verbs' cards name them (`VerbCard.by`). */
	who(): VerbCaller {
		const asker = this.asker();
		if (asker === "leader") return "leader";
		if (this.sessionContext()?.role === "worker") return "member";
		return this.caller?.agentId === undefined ? "person" : "agent";
	}

	/** Who raises what the caller raises: a task's member, or anyone else as the leader's side, an outside caller among them. */
	origin(): Exclude<RaisedBy, "devhub"> {
		return this.who() === "member" ? "member" : "leader";
	}

	/**
	 * Whether the caller is the orchestrator's side: the orchestrator agent,
	 * or an agent it manages (a helper it started, `--managed`). A folder it
	 * opens for its work is managed (`Workspace.managed`); any other caller's
	 * is not.
	 */
	callerIsOrchestratorSide(): boolean {
		const asker = this.asker();
		return asker === "leader" || asker === "managed";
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
				kind: this.ports
					.workspaces()
					.flatMap((workspace) => workspace.agents)
					.find((one) => one.id === agentId)?.profile.kind,
			},
			text,
		);
	}

	/**
	 * Whether the caller is the orchestrator agent itself: the main leader,
	 * and the subagents of its CLI (they run in its process, so their
	 * commands carry the `DEVHUB_ORIGIN` DevHub gave it at its start). Read
	 * against the live orchestrator's id, never a role the caller states
	 * (`DEVHUB_CONTEXT`, an argument). A fork is an agent of its own.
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
	escalation(id: EscalationId): EscalationTold {
		const found = this.ports.orchestrator.escalations
			.all()
			.map(escalationTold)
			.find((one) => one.id === id);
		if (found !== undefined) return found;
		const closed = this.ports.orchestrator.closed({ kind: "escalation", id });
		throw new Refusal(
			closed !== undefined
				? closedRefusal(closed)
				: `${escalationRef(id)} はありません。devhub --tell escalation list で番号を確かめてください (困りごと trouble ${String(id)} は別の記録です: trouble show ${String(id)}、trouble list)。`,
		);
	}

	/**
	 * Task `id`, open; one closed is refused with what it was
	 * (`closedRefusal`: the archive is read only).
	 */
	task(id: TaskId): TaskTold {
		const found = this.ports.orchestrator.board
			.taskWires()
			.find((one) => one.id === id);
		if (found !== undefined) return found;
		const closed = this.ports.orchestrator.closed({ kind: "task", id });
		throw new Refusal(
			closed !== undefined
				? closedRefusal(closed)
				: `%${String(id)} はありません。devhub --tell task list で番号を確かめてください。`,
		);
	}

	/** The closed one `ref` names, when it is not open: shown from the archive. */
	closedShown(
		ref: Extract<Numbered, { kind: "task" | "escalation" }>,
	): Closed | undefined {
		const open =
			ref.kind === "task"
				? this.ports.orchestrator.board
						.taskWires()
						.some((one) => one.id === ref.id)
				: this.ports.orchestrator.escalations
						.all()
						.map(escalationTold)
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
		if (caller === undefined || caller.paneless === true)
			throw new Refusal(
				`${command} は DevHub のエージェントの中からだけ使えます（尋ねるエージェント自身についてのコマンドです）。この devhub はエージェントの中で動いていません。${instead}`,
			);
		if (caller.agentId === undefined)
			throw new Refusal(
				`${command} はエージェントのものです。エージェント自身のペーンから実行してください（ここはターミナルで、エージェントではありません）。${instead}`,
			);
		for (const workspace of this.ports.workspaces()) {
			const agent = workspace.agents.find((one) => one.id === caller.agentId);
			if (agent) return agent;
		}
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
		if (!name.startsWith("/"))
			return { kind: "workspace", workspace: this.workspace(name) };
		const root = stripSlashes(name);
		// Open somewhere this caller can mean (`findWorkspace`'s reading of a
		// folder: its machine's, or any machine's when it cannot say which,
		// where two is a refusal): that Workspace.
		const open = this.ports
			.workspaces()
			.some(
				(one) =>
					stripSlashes(one.root) === root &&
					(this.caller?.machine === undefined ||
						one.machine === this.caller.machine),
			);
		if (open) return { kind: "workspace", workspace: this.workspace(name) };
		const machine = this.callerMachine();
		const kind = await this.ports.pathKind(root, machine);
		if (kind !== "directory")
			throw new Refusal(
				kind === "absent"
					? `${root} ${joined("は", machineCalled(namesOfMachine(machine), "にありません"))}。--workspace には開いているワークスペースの id か名前、またはこの devhub が動くマシンのフォルダのパスを渡してください。`
					: `${root} はフォルダではなくファイルです。--workspace には開いているワークスペースの id か名前、またはフォルダのパスを渡してください。`,
			);
		return { kind: "folder", root, machine };
	}

	agent(name: string): Agent {
		const all = this.ports
			.workspaces()
			.flatMap((workspace) => workspace.agents);
		// `%T`: the task's primary member (`primaryOf`), open now.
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
					task.agents.length === 0
						? `%${String(id)} にはエージェントがいません。主担当を始めてください (agent new --task ${String(id)} --primary …)。`
						: task.primaryAgentId === undefined
							? `%${String(id)} には主担当がいません。エージェントから選ぶ (task primary ${String(id)} <agent>) か、始めてください (agent new --task ${String(id)} --primary …)。`
							: `%${String(id)} の主担当はいま開いていません。devhub --tell agent resume %${String(id)} で戻してください。`,
				);
			return found;
		}
		const exact = all.filter(
			(agent) => agent.id === name || agent.name === name,
		);
		if (exact.length === 1) return exact[0]!;
		if (exact.length > 1)
			throw new Refusal(
				`${JSON.stringify(name)} は ${String(exact.length)} 人のエージェントに当たります。id で指定してください: ${exact.map((agent) => agent.id).join(", ")}。`,
			);
		const prefixed = all.filter(
			(agent) => name.length >= 4 && agent.id.startsWith(name),
		);
		if (prefixed.length === 1) return prefixed[0]!;
		if (prefixed.length > 1)
			throw new Refusal(
				`${JSON.stringify(name)} は複数のエージェントの id の先頭に当たります。もっと長く指定してください。`,
			);
		throw new Refusal(
			`${JSON.stringify(name)} というエージェントはいません。devhub --tell agent list で確かめてください。`,
		);
	}

	/** A profile that has to be one of `profile list`. */
	profile(id: string): string {
		const profiles = this.ports.profiles();
		if (!profiles.some((profile) => profile.id === id))
			throw new Refusal(noProfile(id, profiles));
		return id;
	}

	workspaceOf(agent: Agent): TellWorkspace {
		const workspace = this.ports
			.workspaces()
			.find((each) => each.agents.some((one) => one.id === agent.id));
		if (workspace === undefined)
			throw new Refusal(
				`エージェント ${agent.id} は開いているワークスペースのどれにもいません。`,
			);
		return workspace;
	}

	/** What an Agent may do to others and not to itself. */
	notSelf(agent: Agent, act: string): void {
		if (this.caller?.agentId !== undefined && this.caller.agentId === agent.id)
			throw new Refusal(
				`エージェントは自分自身を ${act} できません。マスターかほかのエージェントに頼んでください。`,
			);
	}

	/** The machine a folder named by path (or `--all`) is on: the asking `devhub`'s. */
	callerMachine(): MachineId {
		return this.caller?.machine ?? THIS_MACHINE;
	}
}
