/**
 * The one way in for every `devhub --tell` command (`docs/devhub-cli.md`,
 * "Verbs").
 */

import { sendLine } from "./words/agent.js";
import { shortId, nameAndId } from "../../../model/idNames.js";
import type { AgentId } from "../../../model/ids.js";
import { noTaskAgent } from "../../orchestrator/taskPlan.js";
import { SYSTEM_CLOCK } from "../../../model/clock.js";
import { handedOut } from "../../secrets/handedOut.js";
import { CardStateRefusal } from "../../../model/plan.js";
import { nounOf, onlyReads } from "../../../model/verbCards.js";
import type { TellVerb, TellCommand } from "./command.js";
import { workspaceNameAsRead } from "../../../model/workspaceNames.js";
import { type StartCommand, TellCall, type VerbTable } from "./call.js";
import type { TellCaller } from "./caller.js";
import { judged, refuseWhileQuitting } from "./mayRun.js";
import { subjectsOf, typedSubjects } from "./subjects.js";
import { TellMemory } from "./memory.js";
import { type TellAnswer, type TellClock, type TellPorts } from "./ports.js";
import { browserVerbs } from "./verbs/browser.js";
import { debugVerbs } from "./verbs/debug.js";
import { extensionsVerbs } from "./verbs/extensions.js";
import { groupVerbs } from "./verbs/group.js";
import { helpVerbs } from "./verbs/help.js";
import { linkVerbs } from "./verbs/link.js";
import { paneVerbs } from "./verbs/pane.js";
import { profileVerbs } from "./verbs/profile.js";
import { secretsVerbs } from "./verbs/secrets.js";
import { settingsVerbs } from "./verbs/settings.js";
import { usageVerbs } from "./verbs/usage.js";
import { windowVerbs } from "./verbs/window.js";
import {
	parseMarkedTaskNumber,
	type TaskNumber,
} from "../../../model/orchestrationNumbers.js";
import { Refusal } from "../../../model/refusal.js";
import { sessionVerbs } from "./verbs/session.js";
import { issueVerbs } from "./verbs/issue.js";
import { observe } from "./agents.js";
import { agentVerbs } from "./verbs/agent.js";
import { agentChildVerbs } from "./verbs/agentChild.js";
import { agentResumeVerbs } from "./verbs/agentResume.js";
import {
	goOnWithTaskAgent,
	taskAgentToResume,
	type Resumed,
	type ResumedBy,
} from "./resume.js";
import type { MemberResume } from "../../orchestrator/memberWords.js";
import { agentStartVerbs } from "./verbs/agentStart.js";
import { agentTalkVerbs } from "./verbs/agentTalk.js";
import { agentWaitVerbs } from "./verbs/agentWait.js";
import { workspaceVerbs } from "./verbs/workspace.js";
import { toldLeader, askLeader, leaderTurnActed } from "./leader.js";
import { cardNeeds, taskVerbs, withGateLook } from "./verbs/task.js";
import { escalationVerbs } from "./verbs/escalation.js";
import { troubleVerbs } from "./verbs/trouble.js";
import { memoryVerbs } from "./verbs/memory.js";
import { orchestratorVerbs } from "./verbs/orchestrator.js";
import { boardVerbs } from "./verbs/board.js";

function nounVerbs(
	ports: TellPorts,
	clock: TellClock,
	memory: TellMemory,
): VerbTable<TellVerb> {
	const agents = agentVerbs(ports, clock, memory);
	return {
		...browserVerbs(ports),
		...debugVerbs(ports),
		...extensionsVerbs(ports),
		...groupVerbs(ports),
		...helpVerbs(ports),
		...linkVerbs(ports),
		...paneVerbs(ports),
		...profileVerbs(ports, clock),
		...secretsVerbs(ports),
		...settingsVerbs(ports),
		...usageVerbs(ports, clock),
		...sessionVerbs(ports, clock),
		...issueVerbs(ports, clock),
		...agents,
		...agentChildVerbs(ports, clock),
		...agentResumeVerbs(ports),
		...agentStartVerbs(ports, clock),
		...agentTalkVerbs(ports, clock, memory),
		...agentWaitVerbs(ports, clock, memory),
		...workspaceVerbs(ports),
		...taskVerbs(ports, clock),
		...escalationVerbs(ports, clock),
		...troubleVerbs(ports, clock),
		...memoryVerbs(ports),
		...orchestratorVerbs(ports, clock, agents),
		...boardVerbs(ports, clock),
		...windowVerbs(ports),
	};
}

const BOARD_NOUNS: ReadonlySet<string> = new Set([
	"board",
	"task",
	"escalation",
	"trouble",
]);

function ofBoard(command: TellCommand): boolean {
	return (
		BOARD_NOUNS.has(nounOf(command.verb) ?? "") ||
		typedSubjects(command).tasks.length > 0 ||
		(command.verb === "status" &&
			parseMarkedTaskNumber(command.ref) !== undefined)
	);
}

export class TellService {
	constructor(
		private readonly ports: TellPorts,
		private readonly clock: TellClock = SYSTEM_CLOCK,
		private readonly memory: TellMemory = new TellMemory(),
	) {
		this.#verbs = nounVerbs(ports, clock, memory);
	}

	run(
		command: TellCommand,
		caller: TellCaller | undefined,
	): Promise<TellAnswer> {
		return this.carryOut(command, new TellCall(this.ports, caller));
	}

	taskOf(caller: TellCaller): TaskNumber | undefined {
		const id = new TellCall(this.ports, caller).sessionContext()?.taskId;
		return id && this.ports.orchestrator.marks.taskNumber(id);
	}

	runStart(start: StartCommand): Promise<TellAnswer> {
		return this.carryOut(
			start.command,
			new TellCall(this.ports, start.caller, start),
		);
	}

	/**
	 * The person goes on with a task's stopped Agent, from the board: who runs its
	 * conversation now, a new one or the one that was on it already.
	 */
	async resumeTaskAgent(agentId: AgentId): Promise<AgentId> {
		const resumed = await this.#goOn(agentId, { guiOnly: false });
		return resumed.kind === "running" ? resumed.agent.id : resumed.agentId;
	}

	/** The loop goes on with a member that stopped: who it is now. */
	async resumeMember({ agentId, ...words }: MemberResume): Promise<AgentId> {
		// DevHub's own start, as any of its side.
		const resumed = await this.#goOn(agentId, { guiOnly: true });
		if (resumed.kind === "running")
			throw new Refusal(
				`${agentId} の会話は開いているエージェント ${nameAndId(resumed.agent.name, resumed.agent.id)} が続けているので、再開も伝達もしていません。伝えるには ${sendLine(shortId(resumed.agent.id))} を使ってください。`,
			);
		this.ports.queueText({ ...words, agentId: resumed.agentId });
		return resumed.agentId;
	}

	/** For the person or for DevHub itself: no Agent asks. */
	async #goOn(
		agentId: AgentId,
		{ guiOnly }: Pick<ResumedBy, "guiOnly">,
	): Promise<Resumed> {
		try {
			// As the command is judged: before anything is read or changed.
			refuseWhileQuitting();
			const target = this.ports.orchestrator.tasks.resumeTarget(agentId);
			if (target === undefined) throw noTaskAgent(agentId);
			observe(this.ports, this.clock, this.memory);
			const found = taskAgentToResume(this.ports, target);
			return found.kind === "running"
				? found
				: await goOnWithTaskAgent(
						this.ports,
						found,
						{},
						{
							guiOnly,
							// It stays whose it was.
							manages: false,
							record: {},
							mayEnd: () => Promise.resolve(),
						},
					);
		} catch (failure: unknown) {
			throw handedOut.masked(failure);
		}
	}

	private async carryOut(
		command: TellCommand,
		call: TellCall,
	): Promise<TellAnswer> {
		// Every answer and refusal is masked here, the one place each leaves
		// (`docs/secrets.md`, "Masking").
		try {
			const answer = await this.runChecked(command, call);
			// The value itself (`docs/secrets.md`, "SSH").
			return command.verb === "secrets-askpass"
				? answer
				: handedOut.masked(answer);
		} catch (failure: unknown) {
			throw handedOut.masked(failure);
		}
	}

	private async runChecked(
		command: TellCommand,
		call: TellCall,
	): Promise<TellAnswer> {
		const { caller } = call;
		const { off } = this.ports.taskStore;
		if (off !== undefined && ofBoard(command)) throw off;
		command = await this.withWorkspaceAsRead(call, command);
		const judgement = judged(this.ports, call, command);
		if (judgement.kind === "refused") throw new Refusal(judgement.reason);
		if (judgement.kind === "asked-of-leader")
			return askLeader(this.ports, call, command);
		if (judgement.beyond !== undefined)
			await this.ports.askBeyondHost(judgement.beyond);
		const context = call.background ? undefined : call.sessionContext();
		const reads = onlyReads(command.verb);
		// Before it runs: it may close what it names.
		const subjects = subjectsOf(this.ports, command);
		call.acting =
			context === undefined || reads
				? undefined
				: {
						context,
						also: judgement.also,
						taskIds: subjects.tasks,
					};
		const needs = cardNeeds(this.ports, command);
		if (needs !== undefined)
			await this.ports.orchestrator.cardReads.readCards({
				operation: needs.operation,
				...(needs.tasks === undefined ? {} : { tasks: needs.tasks }),
				...(needs.links === undefined ? {} : { links: needs.links }),
			});
		const executed = await this.executeJudged(command, call, needs);
		const looked = withGateLook(this.ports, command, caller, executed);
		const answer = judgement.told
			? toldLeader(this.ports, call, command, looked)
			: looked;
		if (!reads && (call.callerIsFork() || context?.role === "handler"))
			leaderTurnActed(this.ports, command, subjects);
		return answer;
	}

	private async executeJudged(
		command: TellCommand,
		call: TellCall,
		needs: ReturnType<typeof cardNeeds>,
	): Promise<TellAnswer> {
		try {
			try {
				return await this.execute(command, call);
			} catch (error: unknown) {
				if (!(error instanceof CardStateRefusal) || needs?.fresh !== true)
					throw error;
				await this.ports.orchestrator.cardReads.readCards(needs);
				return await this.execute(command, call);
			}
		} catch (error: unknown) {
			if (error instanceof CardStateRefusal && error.decoy !== undefined)
				this.ports.orchestrator.decoys.chosen(error.decoy, call.role(), {});
			throw error;
		}
	}

	/**
	 * Judged as it runs, for what was waited for since it was typed (the person's
	 * leave, GitHub) took a while: DevHub may be quitting, or the person talking
	 * with the Agent.
	 */
	private async execute(
		command: TellCommand,
		call: TellCall,
	): Promise<TellAnswer> {
		const judgement = judged(this.ports, call, command);
		if (judgement.kind === "refused") throw new Refusal(judgement.reason);
		observe(this.ports, this.clock, this.memory);
		const answer = this.#verbs[command.verb] as (
			command: TellCommand,
			call: TellCall,
		) => TellAnswer | Promise<TellAnswer>;
		return answer(command, call);
	}

	readonly #verbs: VerbTable<TellVerb>;

	private async withWorkspaceAsRead(
		call: TellCall,
		command: TellCommand,
	): Promise<TellCommand> {
		if (!("workspace" in command) || typeof command.workspace !== "string")
			return command;
		const machine = call.callerMachine();
		const read = await workspaceNameAsRead(
			this.ports.workspaces(),
			command.workspace,
			(path) => this.ports.canonicalPath(path, machine),
		);
		return read === command.workspace
			? command
			: ({ ...command, workspace: read } as TellCommand);
	}
}
