/**
 * The app's answer to `devhub --tell`.
 *
 * The one way in for every command: it asks whether it runs (`mayRun.ts`),
 * hands it to its verb's function (`verbs/`), and
 * masks what comes back. What a verb does is there, phrased against `TellPorts`
 * (`ports.ts`) and shown by `words/`; each answer is given twice, as a sentence
 * for a person and as data for `--json`.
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
import { commandSubjects } from "./subjects.js";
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
	parseMarkedTaskId,
	type TaskId,
} from "../../../model/orchestrationIds.js";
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

/** What answers each verb, a file for each noun (`verbs/`). */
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

/** The words the verbs of the board are typed under. */
const BOARD_NOUNS: ReadonlySet<string> = new Set([
	"board",
	"task",
	"escalation",
	"trouble",
]);

/** Whether `command` is about what the board keeps, or names a task of it. */
function ofBoard(command: TellCommand): boolean {
	return (
		BOARD_NOUNS.has(nounOf(command.verb) ?? "") ||
		commandSubjects(command).tasks.length > 0 ||
		(command.verb === "status" && parseMarkedTaskId(command.ref) !== undefined)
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

	/** `command`, answered for `caller`. */
	run(
		command: TellCommand,
		caller: TellCaller | undefined,
	): Promise<TellAnswer> {
		return this.carryOut(command, new TellCall(this.ports, caller));
	}

	/** The task `caller`'s session is for, as DevHub has it now. */
	taskOf(caller: TellCaller): TaskId | undefined {
		return new TellCall(this.ports, caller).sessionContext()?.task;
	}

	/**
	 * A start `run_background` accepted, carried out now its limit allows:
	 * the same command, with the caller it was asked by.
	 */
	runStart(start: StartCommand): Promise<TellAnswer> {
		return this.carryOut(
			start.command,
			new TellCall(this.ports, start.caller, start),
		);
	}

	/**
	 * The person goes on with a task's stopped Agent, from the board: who runs
	 * its conversation now, a new one or the one that was on it already.
	 */
	async resumeTaskAgent(agentId: AgentId): Promise<AgentId> {
		const resumed = await this.#goOn(agentId, { guiOnly: false });
		return resumed.kind === "running" ? resumed.agent.id : resumed.agentId;
	}

	/**
	 * The loop goes on with a member that stopped, to tell it something: who it
	 * is now. Refused where another Agent has its conversation, which was then
	 * told nothing.
	 */
	async resumeMember({ agentId, ...words }: MemberResume): Promise<AgentId> {
		// DevHub's own start, as any of its side: in the GUI alone.
		const resumed = await this.#goOn(agentId, { guiOnly: true });
		if (resumed.kind === "running")
			throw new Refusal(
				`${agentId} の会話は開いているエージェント ${nameAndId(resumed.agent.name, resumed.agent.id)} が続けているので、再開も伝達もしていません。伝えるには ${sendLine(shortId(resumed.agent.id))} を使ってください。`,
			);
		this.ports.queueText({ ...words, agentId: resumed.agentId });
		return resumed.agentId;
	}

	/** Go on with a task's Agent `agentId` for the person or for DevHub itself: no Agent asks. */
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
							// It stays whose it was, and there is no Agent to hold to its own.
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
			// `secrets askpass`'s answer is the one not masked: it is the value,
			// printed to ssh's pipe and nowhere else (`docs/secrets.md`, "SSH").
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
		call.acting =
			context === undefined || reads
				? undefined
				: {
						context,
						also: judgement.also,
						tasks: commandSubjects(command).tasks,
					};
		const needs = cardNeeds(command);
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
			leaderTurnActed(this.ports, command);
		return answer;
	}

	/**
	 * `execute`, with the one rule for refusals that rest on a card's cached
	 * state (`CardStateRefusal`): refused on what DevHub last read, the
	 * cards of the tasks the command names are read again from GitHub
	 * (`fresh`) and the command is judged again, once; that second word
	 * stands. A refusal of anything else is final at once. Nothing is read
	 * for a command that is not refused; a card that cannot be read fails
	 * the command with GitHub's reason (`readCards`).
	 */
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
			// A named wrong turn, final: logged and counted by who chose it.
			if (error instanceof CardStateRefusal && error.decoy !== undefined)
				this.ports.orchestrator.decoys.chosen(error.decoy, call.role(), {});
			throw error;
		}
	}

	/**
	 * `command`, answered by its verb's entry of the table; judged as it runs, for
	 * what was waited for since it was typed (the person's leave, GitHub) took a
	 * while: DevHub may be quitting, or the person talking with the Agent.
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

	/** What answers each verb: its noun's file (`verbs/`). */
	readonly #verbs: VerbTable<TellVerb>;

	/**
	 * `command` with its `--workspace <w>` as `findWorkspace` is to read it
	 * (`workspaceNameAsRead`): a folder spelled by a symlink on the way,
	 * canonical on the machine the asking `devhub` runs on.
	 */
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
