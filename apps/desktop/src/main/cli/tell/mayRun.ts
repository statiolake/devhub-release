/**
 * Whether a command runs for who asks, and what else it leads to: the one
 * judgement of every `devhub --tell`. Who may run a verb is said on its card
 * (`model/verbCards.ts`) and is judged here only; a verb's function is not
 * reached by who may not run it, and asks nothing of who that is.
 *
 * Two things are asked further on, since they rest on what the command turns
 * out to reach: an Agent's grants and a terminal's rights (`VerbCard.held`),
 * by what carries it out, and another's Agent (`othersAgents.ts`), by the
 * verb that acts on it, of the person.
 *
 * An Agent is never left stuck by a rule: outside a member's lane its act
 * runs and the leader is told; what discards a task's work is asked of the
 * leader; what is refused says who may run it and what to do instead.
 */

import { AGENT_CALLERS } from "../../../model/agentCallers.js";
import { PROXY_ANSWER } from "../../../model/ruleCards.js";
import { RUNG_WORDS } from "../../../model/row.js";
import { openAgent } from "./agents.js";
import type { AgentId } from "../../../model/ids.js";
import { escalationRef } from "../../../model/raised.js";
import type { TaskId } from "../../../model/orchestrationIds.js";
import type { SessionContext } from "../../orchestrator/sessionContext.js";
import { notThePersonsRefusal } from "../../../model/personGives.js";
import {
	cardOf,
	onlyReads,
	type VerbCaller,
	type VerbCard,
	readsConversation,
} from "../../../model/verbCards.js";
import { Refusal } from "../../../model/refusal.js";
import { isQuitting } from "../../shell/lifecycle.js";
import { beyondHost, type BeyondHost } from "./beyondHost.js";
import type { TellCall } from "./call.js";
import { openedTerminalNote } from "./caller.js";
import type { TellCommand } from "./command.js";
import type { TellPorts } from "./ports.js";
import { commandSubjects } from "./subjects.js";
import { isDeliverySession } from "../../../model/ownSessions.js";

const IN_DIRECT_TALK = "マスターと直接会話中です。";

export type RunVerdict =
	/** Not run: the words say why and what to do instead. */
	| { readonly kind: "refused"; readonly reason: string }
	/** Not run: the member's leader is asked to. */
	| { readonly kind: "asked-of-leader" }
	| {
			readonly kind: "runs";
			/** What of it lies past the ssh host it came from: asked of the person first. */
			readonly beyond: BeyondHost | undefined;
			/** Its caller is told, and its leader: a member's, outside its own lane. */
			readonly told: boolean;
			/** It is about another subject as well as its caller's own. */
			readonly also: boolean;
	  };

/** What `command` of `call` leads to. */
export function judged(
	ports: Pick<TellPorts, "workspaces" | "orchestrator" | "taskStore">,
	call: TellCall,
	command: TellCommand,
): RunVerdict {
	const who = call.who();
	const card = cardOf(command.verb);
	// A start carried out later was judged when it was typed: what its caller
	// is now, and whether it still is, changes nothing of it.
	const typed = call.background
		? undefined
		: { context: call.sessionContext() };
	const shut = quitting(command) ?? (typed && turnOver(ports, call, command));
	if (shut !== undefined) return { kind: "refused", reason: shut };
	if (who === "member" && card?.class === "discard" && !card.by.includes(who))
		return { kind: "asked-of-leader" };
	const why =
		(card && notTheirs(card, who, call)) ??
		(card && notProven(card, call)) ??
		(typed && screeningReads(typed.context, command)) ??
		(typed && inDirectTalk(ports, call, command));
	if (why !== undefined) return { kind: "refused", reason: why };
	return {
		kind: "runs",
		beyond:
			typed === undefined || card?.held === true
				? undefined
				: beyondHost(ports, call, command),
		...actStanding(typed?.context, command),
	};
}

/**
 * Whether what `command` may do is decided by who asks: a verb that is
 * the person's alone, one that gives something in the person's name, one
 * held to grants, or a start. Who that is is then read from the process that
 * connected as well (`whoConnected.ts`), not from what its environment says
 * alone. What a member leaves to its leader is conduct, and goes by the
 * environment (`docs/decisions/secrets.md`, record 17).
 */
export function callerDecides(command: TellCommand): boolean {
	const card = cardOf(command.verb);
	return (
		card !== undefined &&
		(card.by.every((who) => who === "person") ||
			card.gives !== undefined ||
			card.held === true ||
			card.starts === true)
	);
}

const NAMES: Readonly<Record<VerbCaller, string>> = {
	person: RUNG_WORDS.master,
	leader: RUNG_WORDS.leader,
	member: `タスクの${RUNG_WORDS.member}`,
	agent: "タスクに付いていないエージェント",
};

/** Who may, as a refusal names them. */
function namesOf(by: readonly VerbCaller[]): string {
	const every = AGENT_CALLERS.every((one) => by.includes(one));
	return [
		...by.filter((one) => !every || one === "person").map((one) => NAMES[one]),
		...(every ? ["エージェント"] : []),
	].join("と");
}

/** The line a member's every refusal ends with: the way to say it is wrong. */
function troubleLine(task: TaskId | undefined): string {
	return `断られたのがおかしいと思うなら devhub --tell trouble new --title "<題>" --body - --task ${task === undefined ? "<タスク>" : String(task)} で困りごととして知らせてください。`;
}

/**
 * DevHub quitting (`shell/lifecycle.ts`): a request already on a connection
 * the control socket's close left open still arrives. What it would change
 * could not be carried through the shutdown (an Agent started as the runtimes
 * go, a task changed after the Orchestrator stopped); reading is still
 * answered.
 */
function quitting(command: TellCommand): string | undefined {
	return isQuitting() && !onlyReads(command.verb) ? QUITTING : undefined;
}

const QUITTING =
	"DevHub は終了中なので、何も変えていません。起動してからもう一度実行してください。";

/** The same for an act that no command asks for. */
export function refuseWhileQuitting(): void {
	if (isQuitting()) throw new Refusal(QUITTING);
}

/**
 * A leader's turn that is no longer DevHub's: its Agent was started for a
 * delivery (`ownSessionMeta`, kept with the Agent), and no running turn is
 * its: a restart of DevHub forgot that turn (its Agent outlived it) and says
 * its rows again to a new one, or the turn was closed. What it would do, that
 * turn does: it may read, and nothing else.
 */
function turnOver(
	ports: Pick<TellPorts, "workspaces">,
	call: TellCall,
	command: TellCommand,
): string | undefined {
	const id = call.caller?.agentId;
	if (id === undefined || onlyReads(command.verb)) return undefined;
	const agent = openAgent(ports, id);
	if (!isDeliverySession(agent?.meta) || call.sessionContext() !== undefined)
		return undefined;
	return "このリーダーの番は終わっています (DevHub が再起動したか閉じました)。扱っていたことは、いまの状態で新しい番に届きます。ここではもう何もせず、番を終えてください。";
}

/** The verb's card does not let `who` run it: who may, and what to do instead. */
function notTheirs(
	card: VerbCard,
	who: VerbCaller,
	call: TellCall,
): string | undefined {
	if (card.by.includes(who)) return undefined;
	const task = call.sessionContext()?.task;
	const instead =
		card.instead ??
		(card.by.includes("leader") && !card.by.includes("agent")
			? "要るならリーダーに頼んでください。"
			: who === "member"
				? `必要なら escalation new --task ${String(task ?? "<タスク>")} … でマスターに頼んでください。`
				: `要るなら、マスターに「devhub --tell ${card.spelled} … を実行してください」と頼んでください (マスターと話しているならその会話で、リーダーの番なら escalation new で)。`);
	return [
		`${card.spelled} を実行できるのは${namesOf(card.by)}だけです。何もしていません。`,
		instead,
		who === "member" ? troubleLine(task) : "",
		call.caller === undefined ? "" : openedTerminalNote(call.caller),
	].join("");
}

/**
 * It gives a permission or answers for the person, and its caller, no Agent,
 * is not known to be them. No caller at all is DevHub's own window.
 */
function notProven(card: VerbCard, call: TellCall): string | undefined {
	const { caller } = call;
	return card.gives !== undefined &&
		caller !== undefined &&
		caller.agentId === undefined &&
		caller.proof?.kind !== "terminal"
		? notThePersonsRefusal(card.gives, caller.proof)
		: undefined;
}

/**
 * A leader's turn that screens an escalation judges a report from what it
 * says: never from an Agent's conversation, read-only or not.
 */
function screeningReads(
	context: SessionContext | undefined,
	command: TellCommand,
): string | undefined {
	const own = context?.screening ?? [];
	if (own.length === 0 || !readsConversation(command.verb)) return undefined;
	return `代理判断中のリーダーの番 (${own.map(escalationRef).join(", ")}) は会話を読みません (${command.verb})。報告の本文・添付・リンク、タスクの Issue と PR、会話にある「■ リーダーの記憶」だけで代理回答してください (escalation screen ${own.join(",")} ${PROXY_ANSWER})。確かめてほしいことは、その言葉でメンバーに頼めます。${troubleLine(context?.task)}`;
}

/**
 * Direct talk (`DirectTalk.setDirectTalk`): the person talks to an Agent the
 * Orchestrator manages, and asked not to be cut in on. The leader's side may
 * not act on that Agent (it may still read it); the Agent itself may not
 * escalate, nor write to the leader: the person is in front of it. Anyone
 * else is as ever.
 */
function inDirectTalk(
	ports: Pick<TellPorts, "orchestrator">,
	call: TellCall,
	command: TellCommand,
): string | undefined {
	const inDirect = (id: AgentId | undefined) =>
		id !== undefined && ports.orchestrator.directTalk.isDirectTalk(id);
	const self = call.caller?.agentId;
	const card = cardOf(command.verb);
	const fields = command as {
		readonly agent?: string;
		readonly session?: string;
	};
	if (inDirect(self)) {
		if (card?.inDirectTalk === "person")
			return `${IN_DIRECT_TALK}エスカレーションせず、返答の中でここで聞いてください。直接会話が終わるとエスカレーションが使えるようになります。`;
		if (
			card?.inDirectTalk === "leader" &&
			fields.agent !== undefined &&
			call.agentIdOf(fields.agent) === ports.orchestrator.orchestratorAgentId
		)
			return `${IN_DIRECT_TALK}リーダーではなく、返答の中でマスターに伝えてください。`;
	}
	if (card?.cutsIn !== true || !call.callerIsOrchestratorSide())
		return undefined;
	const named = fields.agent ?? fields.session;
	if (named === undefined || !inDirect(call.agentIdOf(named))) return undefined;
	return `エージェント ${named} は${IN_DIRECT_TALK}割り込まないでください。必要なら読む (agent read) のはかまいませんが、送信・回答・中断・停止・再起動・再開はしないでください。会話が終わると direct_talk が届くので、そこで追いついてください。`;
}

/**
 * Where an act that runs stands to its caller's own subject. A leader's turn
 * and a gate check have a focus, not a limit: an act on another subject is
 * recorded as such. A member's upkeep of the plan, and its act on another
 * task, are told to the leader.
 */
export function actStanding(
	context: SessionContext | undefined,
	command: TellCommand,
): { readonly told: boolean; readonly also: boolean } {
	if (
		context === undefined ||
		context.role === "router" ||
		onlyReads(command.verb)
	)
		return { told: false, also: false };
	const { tasks, escalations, gates } = commandSubjects(command);
	const otherTask = tasks.some((one) => one !== context.task);
	const kind = cardOf(command.verb)?.class;
	return {
		told:
			context.role === "worker" &&
			(kind === "upkeep" || kind === "gate" || otherTask),
		also:
			otherTask ||
			escalations.some((one) => one !== context.escalation) ||
			gates.some(
				(one) => one !== context.gate && context.gates?.includes(one) !== true,
			),
	};
}
