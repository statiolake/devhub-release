/**
 * What is said to an Agent and by it: `agent read`, `send`, `interrupt`, `ask`, `goal`,
 * and what it asks (`requests`, `answer`, `forward`).
 */

import { escalationTold } from "../../../orchestrator/boardWire.js";
import { escalationState } from "../../../../model/escalations.js";
import { escalationRef } from "../../../../model/raised.js";
import type { Agent } from "../../../../model/agent.js";
import { permissionMarks } from "../../../../model/condition.js";
import {
	loopFacts,
	loopStatusWords,
	type LoopRequest,
} from "../../../../model/agentLoop.js";
import type { TellPorts, TellAnswer } from "../ports.js";
import { type TellConversation } from "../conversation.js";
import type { TellMemory } from "../memory.js";
import type { VerbTable, TellCall } from "../call.js";
import { Refusal } from "../../../../model/refusal.js";
import { entryView, failureKey } from "../words/conversation.js";
import { unfollowedTold } from "../words/agent.js";
import { callerKey, openedTerminalNote } from "../caller.js";
import type { TellCommand } from "../command.js";
import { DEFAULT_READ_LAST } from "../../../../model/verbCards.js";
import { turnReadable } from "../../../../model/turns.js";
import { type GoalRequest, goalRefused } from "../../../../model/goal.js";
import {
	requestView,
	answeredBy,
	tellerName,
	questionAnswer,
	partsOfLoose,
	requestKind,
} from "../words/request.js";
import type { PendingRequest } from "../../../../model/conversation.js";
import { grantToggleName } from "../../../../model/commands.js";
import { askAgentsRefusal } from "../../../../model/grants.js";
import { permitOver } from "../othersAgents.js";

type Ports = Pick<
	TellPorts,
	| "browser"
	| "conversation"
	| "drawn"
	| "group"
	| "orchestrator"
	| "panes"
	| "workspaces"
>;

export function agentTalkVerbs(
	ports: Ports,
	memory: TellMemory,
): VerbTable<
	| "agent-read"
	| "agent-send"
	| "agent-interrupt"
	| "agent-ask"
	| "agent-goal"
	| "agent-loop"
	| "agent-requests"
	| "agent-answer"
	| "agent-forward"
> {
	return {
		"agent-read": (command, call) =>
			command.entry !== undefined
				? readEntry(ports, call, command.agent, command.entry)
				: read(
						ports,
						memory,
						call,
						command.agent,
						command.last,
						command.since,
						command.full === true,
					),
		"agent-send": (command, call) =>
			send(ports, call, command.agent, command.text, command),
		"agent-interrupt": (command, call) => interrupt(ports, call, command.agent),
		"agent-ask": (command, call) =>
			ask(ports, call, command.agent, command.text),
		"agent-goal": (command, call) => goal(ports, call, command),
		"agent-loop": (command, call) => loop(ports, call, command),
		"agent-requests": (command, call) =>
			requests(ports, memory, call, command.agent),
		"agent-answer": (command, call) => answer(ports, call, command),
		"agent-forward": (command, call) => {
			const agent = call.agent(command.agent);
			const forwarded = ports.orchestrator.cliAsks.forwardQuestion(
				agent.id,
				command.request,
				command.note,
			);
			return {
				message: `${agent.name} の問いは ${escalationRef(forwarded.id)}「${forwarded.title}」としてマスターのボードに出ています。答えはその問いに返ります。`,
				data: escalationTold(forwarded),
			};
		},
	};
}

async function guiConversation(
	ports: Ports,
	agent: Agent,
): Promise<TellConversation> {
	const conversation =
		agent.presentation === "gui"
			? await ports.conversation(agent.id)
			: undefined;
	if (!conversation)
		throw new Refusal(
			`${agent.name} はターミナルのエージェントです。ここから会話を読んだり答えたりできるのは GUI エージェントだけです。`,
		);
	return conversation;
}

async function read(
	ports: Ports,
	memory: TellMemory,
	call: TellCall,
	name: string,
	last: number | undefined,
	since: string | undefined,
	full = false,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	const conversation = await guiConversation(ports, agent);
	const entries = conversation.entries();
	let from = Math.max(0, entries.length - (last ?? DEFAULT_READ_LAST));
	if (since !== undefined) {
		const at = entries.findIndex((entry) => entry.id === since);
		// A cursor that is gone (a rewind, a compaction) reads from the tail.
		if (at >= 0) from = at + 1;
		if (last !== undefined) from = Math.max(from, entries.length - last);
	}
	const shown = entries.slice(from);
	const cursor = entries.at(-1)?.id ?? since ?? "";
	const views = shown.map((entry) => ({
		entry,
		view: entryView(entry, full, agent.id),
	}));
	const lines = views
		.map(({ view }) => view?.text)
		.filter((line) => line !== undefined);
	const requests = conversation.requests().length;
	const { status } = ports.drawn(agent);
	// Read to the end: what `wait --any` owes this caller is what came after.
	memory.mark(callerKey(call.caller), agent.id, {
		cursor: entries.at(-1)?.id ?? since,
		requests: new Set(conversation.requests().map((request) => request.id)),
		failure: failureKey(agent, conversation),
	});
	return {
		message: [
			...lines,
			`-- ${agent.name}: ${status}, turn ${conversation.turn()}${requests > 0 ? `、開いている依頼 ${String(requests)} 件` : ""}; cursor ${cursor}`,
		].join("\n"),
		data: {
			agentId: agent.id,
			status,
			turn: conversation.turn(),
			requests,
			cursor,
			entries: views.map(({ entry, view }) => ({
				id: entry.id,
				kind: entry.kind,
				text: view?.json,
				truncated: view?.truncated ?? false,
				length: view?.length ?? 0,
			})),
		},
	};
}

/**
 * `agent read <a> --entry <id>`: one entry, in full. What the caller has
 * read (`TellMemory`) is left as it was: this is a look back, and moves
 * no cursor.
 */
async function readEntry(
	ports: Ports,
	call: TellCall,
	name: string,
	id: string,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	const conversation = await guiConversation(ports, agent);
	const entry = conversation.entries().find((one) => one.id === id);
	if (entry === undefined)
		throw new Refusal(
			`${agent.name} に項目 ${JSON.stringify(id)} はありません (巻き戻しか圧縮で消えたかもしれません)。devhub --tell agent read ${agent.id} で確かめてください。`,
		);
	const view = entryView(entry, true, agent.id);
	return {
		message: view?.text ?? `(項目 ${entry.id} に文はありません)`,
		data: {
			agentId: agent.id,
			entry: {
				id: entry.id,
				kind: entry.kind,
				text: view?.json,
				truncated: false,
				length: view?.length ?? 0,
			},
		},
	};
}

async function send(
	ports: Ports,
	call: TellCall,
	name: string,
	text: string,
	command?: Extract<TellCommand, { verb: "agent-send" }>,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	// Between two members of one group the floor goes by `group ask`.
	const grouped = ports.group.sendRefusal(call.caller?.agentId, agent.id);
	if (grouped !== undefined) throw new Refusal(grouped);
	// The leader's words to a task's member are the task's instruction
	// (`Task.instruction`): the loop sends them into its conversation,
	// even while it works — one way for every word to the member.
	// Only the member the task names (`%T`): words for another agent of
	// it (a reviewer, a second member) go to that agent directly.
	// A terminal a task holds takes nothing from the orchestrator's side:
	// the same door refuses it, saying why (`instructMember`).
	const held = ports.orchestrator.members.taskHeldBy(agent.id);
	const task =
		command === undefined || !call.callerIsOrchestratorSide()
			? undefined
			: held === undefined
				? undefined
				: { id: held.task };
	if (task !== undefined) {
		// Whether it goes now is the loop's to say (its reach of the
		// member): the wire shows no stop of an agent listed open.
		const reach = ports.orchestrator.memberWords.instructMember(task.id, text);
		const kept = `%${String(task.id)} への指示として取っておきました (まだ何も送っていません)。`;
		return {
			message:
				reach === "live"
					? `%${String(task.id)} のメンバー ${agent.name} に渡しました。DevHub が次の入力の区切りで (作業中でも) 会話に送ります。`
					: reach === "resumable"
						? `${kept}メンバーが開いていないので、DevHub がこの言葉でセッションを再開します。`
						: reach === "unfollowed"
							? `${kept}DevHub は ${agent.name} を追っていません (管理下でないか、追えない種類です)。追えるようになるまで言葉はタスクで待ちます。`
							: reach === "sessionsNotRead"
								? `${kept}DevHub は起動したばかりで、開いているエージェントのセッションをまだ読んでいません。読み終えるまで言葉はタスクで待ちます。`
								: `${kept}タスクには DevHub が届けられる動いているエージェントがいません。いるようになるまで言葉はタスクで待ちます。`,
			data: {
				agentId: agent.id,
				task: task.id,
				instruction: true,
				// The wire's word (`--json`), kept.
				reach: reach === "sessionsNotRead" ? "unread" : reach,
			},
		};
	}
	if (!turnReadable(agent))
		throw new Refusal(
			`${unfollowedTold(`${agent.name} には送れません`)}何も送っていません。`,
		);
	const conversation = await guiConversation(ports, agent);
	// The leader's instruction to an Agent it leads is nobody's to edit and
	// does not wait behind the turn it is about: it interrupts.
	if (
		agent.managed &&
		call.who() === "leader" &&
		conversation.turn() === "running"
	)
		await conversation.interrupt();
	// Read before it is sent: words sent to an idle agent start a turn at once.
	const queued = conversation.turn() === "running";
	await conversation.submit(call.bySpeaker(text, agent.id));
	return {
		message: `${agent.name} に送りました${queued ? " (番が終わるまで保留)" : ""}。`,
		data: { agentId: agent.id, queued },
	};
}

async function interrupt(
	ports: Ports,
	call: TellCall,
	name: string,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	const conversation = await guiConversation(ports, agent);
	await permitOver(
		ports,
		call,
		[agent],
		(names) => `エージェント${names}のいまの番を止める`,
	);
	await conversation.interrupt();
	return {
		message: `${agent.name} を中断しました。`,
		data: { agentId: agent.id },
	};
}

/**
 * Ask on the side (`/btw`): answered from the Agent's conversation, which
 * neither stops nor learns of it. The line waits for the answer.
 */
async function ask(
	ports: Ports,
	call: TellCall,
	name: string,
	text: string,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	const question = text.trim();
	if (question === "") throw new Refusal("--text に質問を付けてください。");
	mayAsk(ports, call, agent);
	const conversation = await guiConversation(ports, agent);
	const outcome = await conversation.aside(
		question,
		tellerName(call.caller, ports.workspaces()),
	);
	if (outcome.kind === "failed")
		throw new Refusal(
			`${agent.name} の会話から答えを得られませんでした: ${outcome.reason}`,
		);
	return {
		message: outcome.answer,
		data: { agentId: agent.id, question, answer: outcome.answer },
	};
}

/**
 * Whether who asks may: the person always, the leader (the router and its
 * forks) of its own members, which it reads and writes to as it is, and any
 * other Agent with the grant `ask_agents`. Refused otherwise, saying how the
 * grant is got.
 */
function mayAsk(ports: Ports, call: TellCall, other: Agent): void {
	const caller = call.caller?.agentId;
	if (caller === undefined) return;
	const leads =
		other.managed ||
		ports.orchestrator.members.taskHeldBy(other.id) !== undefined;
	if (leads && call.who() === "leader") return;
	if (ports.browser.grants(caller).includes("ask_agents")) return;
	const name = ports
		.workspaces()
		.flatMap((workspace) => workspace.agents)
		.find((one) => one.id === caller)?.name;
	throw new Refusal(
		askAgentsRefusal(name ?? caller, other.name, grantToggleName),
	);
}

/**
 * Ask for a GUI Agent's goal, of its CLI or of DevHub's keeper, as the composer's `/goal` does:
 * at once, whatever its turn is doing. Refused, with the reason, for a CLI
 * with no goal or one that does not take what was asked.
 */
async function goal(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-goal" }>,
): Promise<TellAnswer> {
	const agent = call.agent(command.agent);
	if (call.caller?.agentId !== undefined && call.caller.agentId === agent.id)
		throw new Refusal(
			"エージェントは自分の目標を変えられません。目標はマスターが入力欄の /goal で、またはリーダーが agent goal で決めます。変えてほしいなら、そう答えに書いて人に頼んでください。",
		);
	const objective = command.text?.trim() ?? "";
	if (command.action === "set" && objective === "")
		throw new Refusal("--text に目標を付けてください。");
	const request: GoalRequest =
		command.action === "set"
			? { action: "set", objective, tokenBudget: command.budget }
			: { action: command.action };
	const conversation = await guiConversation(ports, agent);
	const controls = conversation.goals();
	if (controls === undefined)
		throw new Refusal(
			`${agent.name} には目標を決められません (まだ始まっていないか、/goal を一覧に出さない Claude Code です)。目標の代わりに agent send で頼んでください。`,
		);
	const refused = goalRefused(request, controls);
	if (refused !== undefined) throw new Refusal(refused);
	await permitOver(
		ports,
		call,
		[agent],
		(names) =>
			`エージェント${names}の目標を${request.action === "set" ? `決める: ${request.objective}` : request.action === "clear" ? "外す" : request.action === "pause" ? "一時停止する" : "再開する"}`,
	);
	await conversation.goal(request);
	return {
		message:
			request.action === "set"
				? `${agent.name} に目標を伝えました。`
				: request.action === "clear"
					? `${agent.name} の目標を外すよう伝えました。`
					: `${agent.name} の目標を${request.action === "pause" ? "一時停止" : "再開"}するよう伝えました。`,
		data: { agentId: agent.id, goal: conversation.goalNow() ?? null },
	};
}

/**
 * An Agent's loop, as the composer's `/loop` does it: the asker's own when no
 * Agent is named, which is how an Agent has DevHub come back to it later.
 */
async function loop(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-loop" }>,
): Promise<TellAnswer> {
	const asker = call.caller?.agentId;
	const name = command.agent ?? asker;
	if (name === undefined)
		throw new Refusal(
			"どのエージェントの繰り返しかを付けてください: devhub --tell agent loop <エージェント> …。省けるのは、エージェントが自分の繰り返しを言うときだけです。",
		);
	const agent = call.agent(name);
	const own = asker === agent.id;
	const request: LoopRequest =
		command.action === "set"
			? {
					action: "set",
					instruction: command.text ?? "",
					every: command.every,
					times: command.times,
				}
			: command.action === "next"
				? { action: "next", every: command.every! }
				: { action: command.action };
	const conversation = await guiConversation(ports, agent);
	await permitOver(
		ports,
		call,
		[agent],
		(names) =>
			`エージェント${names}の繰り返しを${request.action === "set" ? `決める: ${request.instruction}` : "変える"}`,
	);
	await conversation.loop(
		request,
		asker === undefined
			? { kind: "person" }
			: own
				? { kind: "self" }
				: { kind: "agent", name: call.agent(asker).name },
	);
	const now = conversation.loopNow();
	return {
		message:
			now === undefined || now.ended !== undefined
				? `${agent.name} の繰り返しを止めました。`
				: `${agent.name} の繰り返し: ${loopStatusWords(now)} · ${loopFacts(now, Date.now())}。止めるには ${own ? "devhub --tell agent loop stop" : `devhub --tell agent loop ${agent.id} stop`}。`,
		data: { agentId: agent.id, loop: now ?? null },
	};
}

async function requests(
	ports: Ports,
	memory: TellMemory,
	call: TellCall,
	name: string,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	const conversation = await guiConversation(ports, agent);
	const requests = conversation.requests().map(requestView);
	memory.mark(callerKey(call.caller), agent.id, {
		requests: new Set(requests.map((request) => request.id)),
	});
	return {
		message:
			requests.length === 0
				? `${agent.name} は何も待っていません。`
				: requests.map((request) => request.text).join("\n\n"),
		data: { agentId: agent.id, requests },
	};
}

async function answer(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-answer" }>,
): Promise<TellAnswer> {
	const { caller } = call;
	const agent = call.agent(command.agent);
	if (caller?.agentId !== undefined && caller.agentId === agent.id)
		throw new Refusal(
			`エージェントは自分の問いに答えられません。答えるのはマスターかほかのエージェントです。${openedTerminalNote(caller)}`,
		);
	const conversation = await guiConversation(ports, agent);
	const request = conversation
		.requests()
		.find((each) => each.id === command.request);
	if (!request)
		throw new Refusal(
			`${agent.name} に開いている依頼 ${command.request} はありません。devhub --tell agent requests ${agent.id} で確かめてください。`,
		);
	if (request.subject.kind !== "question")
		return answerPermission(ports, call, command, agent, conversation, request);
	// The orchestrator is the person's stand-in: its
	// answer reads to the member as the person's own, with no "answered
	// via devhub CLI by …" to tell them apart.
	const note =
		call.who() === "leader"
			? undefined
			: answeredBy(caller, ports.workspaces());
	const { questions } = request.subject;
	const { answer, unanswered } = questionAnswer(
		questions,
		command.questions ?? partsOfLoose(questions, command.options, command.text),
		note,
	);
	await permitOver(
		ports,
		call,
		[agent],
		(names) => `エージェント${names}の質問に、あなたの代わりに答える`,
	);
	await conversation.answer(request.id, answer);
	return {
		message: `${agent.name} の質問に答えました。${unanswered.length === 0 ? "" : `${unanswered.join(", ")} には答えていません。答えがないことがエージェントに伝わります。`}`,
		data: { agentId: agent.id, request: request.id, answer },
	};
}

/**
 * `agent answer` to a CLI's permission prompt: the leader (the router or
 * a fork) passes on the person's answer in words (a button DevHub gave the
 * CLI itself), never its own — refused unless
 * the person answered the escalation DevHub raised on this very prompt
 * (its own condition; the latest such answer). A button the person
 * pressed that is one of the CLI's choices is the only choice passed;
 * words are the leader's to read. The choice by its number (`agent
 * requests`), `--text` the reason a choice that takes one carries.
 */
async function answerPermission(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-answer" }>,
	agent: Agent,
	conversation: TellConversation,
	request: PendingRequest,
): Promise<TellAnswer> {
	if (request.subject.kind === "elicitation")
		throw new Refusal(
			`依頼 ${command.request} は ${requestKind(request)} で、マスターが DevHub で答えます。`,
		);
	if (call.who() !== "leader")
		throw new Refusal(
			`依頼 ${command.request} は許可の確認です。ツールを実行してよいかはマスターが決めます。マスターが DevHub の上げたエスカレーションでボタンを押すと、DevHub がそのまま渡します。`,
		);
	const marks = permissionMarks(agent.id, request.id);
	const answered = ports.orchestrator.escalations
		.all()
		.filter(
			(one) =>
				escalationState(one) === "answered" &&
				// The person's own answer: one a turn gave for them
				// (`escalation answer`) never passes a tool call.
				one.answer?.by === undefined &&
				one.condition?.kind === "permission" &&
				one.condition.marks === marks,
		)
		.sort((a, b) => (b.answer?.at ?? 0) - (a.answer?.at ?? 0))[0];
	if (answered === undefined)
		throw new Refusal(
			`${agent.name} の許可の確認 ${request.id} にマスターはまだ答えていません。そのままにしてください。待つ間 DevHub がマスターに上げます (メンバーのタスクで、その枠が埋まっていればそのための追跡タスクで)。マスターがボタンで答えれば DevHub がそのまま CLI に渡します。言葉で答えたときだけあなたに届くので、そのとき agent answer で渡してください。`,
		);
	if (command.questions !== undefined || command.options.length !== 1)
		throw new Refusal(
			`許可の確認には --option <n> を 1 つ付けてください: ${request.choices.map((one, index) => `${String(index + 1)}. ${one.label}`).join(", ")}。`,
		);
	const choice = request.choices[command.options[0]! - 1];
	if (choice === undefined)
		throw new Refusal(
			`--option ${String(command.options[0])} は選択肢にありません: ${request.choices.map((one, index) => `${String(index + 1)}. ${one.label}`).join(", ")}。`,
		);
	const pressed = answered.answer?.option;
	if (
		pressed !== undefined &&
		request.choices.some((one) => one.label === pressed) &&
		choice.label !== pressed
	)
		throw new Refusal(
			`マスターは ${escalationRef(answered.id)} で「${pressed}」を選びました。「${choice.label}」ではなく、その選択 (--option ${String(request.choices.findIndex((one) => one.label === pressed) + 1)}) を渡してください。`,
		);
	if (command.text !== undefined && !choice.takesText)
		throw new Refusal(
			`「${choice.label}」には --text を付けられません。付けられる選択肢を選ぶか、--text を外してください。`,
		);
	await conversation.answer(request.id, {
		kind: "choice",
		choiceId: choice.id,
		text: command.text,
	});
	return {
		message: `${agent.name} の許可の確認に「${choice.label}」で答えました (マスターの ${escalationRef(answered.id)} への答えのとおり)。`,
		data: {
			agentId: agent.id,
			request: request.id,
			choice: choice.label,
			escalation: answered.id,
		},
	};
}
