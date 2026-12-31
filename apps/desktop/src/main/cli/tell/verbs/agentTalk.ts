/**
 * What is said to an Agent and by it: `agent read`, `send`, `interrupt`, `ask`, `goal`,
 * and what it asks (`requests`, `answer`, `forward`).
 */

import { standing } from "../../../standing.js";
import { seeItsRequests } from "../../../../model/ruleCards.js";
import {
	choiceAnswered,
	promptAnswered,
} from "../../../../model/escalationRules.js";
import { openAgent } from "../agents.js";
import { escalationTold } from "../../../orchestrator/boardWire.js";
import { escalationRef, escalationTag } from "../../../../model/raised.js";
import type { Agent } from "../../../../model/agent.js";
import {
	entryId,
	type PendingRequest,
} from "../../../../model/conversation.js";
import {
	loopFacts,
	loopStatusWords,
	type LoopRequest,
	liveLoop,
} from "../../../../model/agentLoop.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import type { TellConversation } from "../conversation.js";
import type { TellMemory } from "../memory.js";
import type { VerbTable, TellCall } from "../call.js";
import { Refusal } from "../../../../model/refusal.js";
import { entryView, startAfter } from "../words/conversation.js";
import {
	openRequestsNote,
	unfollowedTold,
	failureKey,
} from "../words/agent.js";
import { callerKey, openedTerminalNote } from "../caller.js";
import type { TellCommand } from "../command.js";
import {
	DEFAULT_READ_LAST,
	NEEDS_QUESTION,
	PASSED_OVER,
} from "../../../../model/verbCards.js";
import { turnReadable } from "../../../../model/turns.js";
import {
	type GoalRequest,
	goalRefused,
	GOAL_NEEDS_TEXT,
} from "../../../../model/goal.js";
import {
	requestView,
	answeredBy,
	tellerName,
	questionAnswer,
	partsOfLoose,
	requestKind,
	numberedChoices,
} from "../words/request.js";
import { grantToggleName } from "../../../../model/commands.js";
import { askAgentsRefusal, mayAskAside } from "../../../../model/grants.js";
import { permitOverAgent } from "../othersAgents.js";
import {
	PAUSE_LABEL,
	RESUME_LABEL,
	STANDING_NAMES,
} from "../../../../model/ongoingWork.js";
import { LOOP_STOP_LINE } from "../../../../model/agentLoopForAgents.js";
import {
	cannotTake,
	PERMISSION_ASKED,
} from "../../../../model/requestChoices.js";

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
	clock: TellClock,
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
			send(ports, call, command.agent, command.text),
		"agent-interrupt": (command, call) => interrupt(ports, call, command.agent),
		"agent-ask": (command, call) =>
			ask(ports, call, command.agent, command.text),
		"agent-goal": (command, call) => goal(ports, call, command),
		"agent-loop": (command, call) => loop(ports, clock, call, command),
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
				message: `${agent.name} の問いは ${escalationTag(forwarded)}としてマスターのボードに出ています。答えはその問いに返ります。`,
				data: escalationTold(forwarded),
			};
		},
	};
}

async function guiConversation(
	ports: Ports,
	agent: Agent,
): Promise<TellConversation> {
	const conversation = turnReadable(agent)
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
	const conversation = await guiConversation(ports, agent).catch(
		(error: unknown) => {
			// The refusal says it: `wait --any` does not owe it again.
			memory.mark(callerKey(call.caller), agent.id, {
				failure: failureKey(agent, undefined),
			});
			throw error;
		},
	);
	const entries = conversation.entries();
	let from = Math.max(0, entries.length - (last ?? DEFAULT_READ_LAST));
	if (since !== undefined) {
		from = startAfter(entries, since) ?? from;
		if (last !== undefined) from = Math.max(from, entries.length - last);
	}
	const shown = entries.slice(from);
	// With no entries (its past is still being read back), the one typed stands.
	const readTo =
		entries.at(-1)?.id ?? (since === undefined ? undefined : entryId(since));
	const cursor = readTo ?? "";
	const views = shown.map((entry) => ({
		entry,
		view: entryView(entry, full, agent.id),
	}));
	const lines = views
		.map(({ view }) => view?.text)
		.filter((line) => line !== undefined);
	const requests = conversation.requests().length;
	const { status } = ports.drawn(agent);
	memory.mark(callerKey(call.caller), agent.id, {
		...(readTo === undefined ? {} : { cursor: readTo }),
		requests: new Set(conversation.requests().map((request) => request.id)),
		failure: failureKey(agent, conversation),
	});
	return {
		message: [
			...lines,
			`-- ${agent.name}: ${status}, turn ${conversation.turn()}${openRequestsNote(requests)}; cursor ${cursor}`,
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
 * `agent read <a> --entry <id>`: a look back, which leaves what the caller has
 * read (`TellMemory`) as it was.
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
): Promise<TellAnswer> {
	const agent = call.agent(name);
	const grouped = ports.group.sendRefusal(call.caller?.agentId, agent.id);
	if (grouped !== undefined) throw new Refusal(grouped);
	const instructed = call.callerIsOrchestratorSide()
		? ports.orchestrator.memberWords.instructAgent(agent.id, text)
		: undefined;
	if (instructed !== undefined) {
		const { taskId: task, reach } = instructed;
		const kept = `${ports.orchestrator.marks.taskMark(task)} への指示として取っておきました (まだ何も送っていません)。`;
		return {
			message:
				reach === "live"
					? `${ports.orchestrator.marks.taskMark(task)} のメンバー ${agent.name} に渡しました。DevHub が次の入力の区切りで (作業中でも) 会話に送ります。`
					: reach === "resumable"
						? `${kept}メンバーが開いていないので、DevHub がこの言葉でセッションを再開します。`
						: reach === "unfollowed"
							? `${kept}DevHub は ${agent.name} を追っていません (管理下でないか、追えない種類です)。追えるようになるまで${WORDS_WAIT}`
							: reach === "sessionsNotRead"
								? `${kept}DevHub は起動したばかりで、開いているエージェントのセッションをまだ読んでいません。読み終えるまで${WORDS_WAIT}`
								: `${kept}タスクには DevHub が届けられる動いているエージェントがいません。いるようになるまで${WORDS_WAIT}`,
			data: {
				agentId: agent.id,
				task,
				instruction: true,
				reach,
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
	const queued =
		(await conversation.submit(call.bySpeaker(text, agent.id))) === "waits";
	const held =
		conversation.turn() === "running"
			? "番が終わるまで保留"
			: "受け取れるようになりしだい届きます";
	return {
		message: `${agent.name} に送りました${queued ? ` (${held})` : ""}。`,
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
	await permitOverAgent(
		ports,
		call,
		agent,
		(names) => `エージェント${names}のいまの番を止める`,
	);
	await conversation.interrupt();
	return {
		message: `${agent.name} を中断しました。`,
		data: { agentId: agent.id },
	};
}

const WORDS_WAIT = "言葉はタスクで待ちます。";

async function ask(
	ports: Ports,
	call: TellCall,
	name: string,
	text: string,
): Promise<TellAnswer> {
	const agent = call.agent(name);
	const question = text.trim();
	if (question === "") throw new Refusal(`${NEEDS_QUESTION}。`);
	mayAsk(ports, call, agent);
	const conversation = await guiConversation(ports, agent);
	const outcome = await conversation.aside(
		question,
		tellerName(call.caller, ports),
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

function mayAsk(ports: Ports, call: TellCall, other: Agent): void {
	const caller = call.caller?.agentId;
	if (caller === undefined) return;
	const led =
		other.managed ||
		ports.orchestrator.members.taskHeldBy(other.id) !== undefined;
	if (mayAskAside(call.who(), led, ports.browser.grants(caller))) return;
	const name = openAgent(ports, caller)?.name;
	throw new Refusal(
		askAgentsRefusal(name ?? caller, other.name, grantToggleName),
	);
}

async function goal(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-goal" }>,
): Promise<TellAnswer> {
	const agent = call.agent(command.agent);
	call.notSelf(
		agent,
		"エージェントは自分の目標を変えられません。目標はマスターが入力欄の /goal で、またはリーダーが agent goal で決めます。変えてほしいなら、そう答えに書いて人に頼んでください。",
	);
	const objective = command.text?.trim() ?? "";
	if (command.action === "set" && objective === "")
		throw new Refusal(`${GOAL_NEEDS_TEXT}。`);
	const request: GoalRequest =
		command.action === "set"
			? { kind: "set", objective, tokenBudget: command.budget }
			: { kind: command.action };
	const conversation = await guiConversation(ports, agent);
	const controls = conversation.goals();
	if (controls === undefined)
		throw new Refusal(
			`${agent.name} には目標を決められません (まだ始まっていないか、/goal を一覧に出さない Claude Code です)。目標の代わりに agent send で頼んでください。`,
		);
	const refused = goalRefused(request, controls);
	if (refused !== undefined) throw new Refusal(refused);
	const turned = request.kind === "pause" ? PAUSE_LABEL : RESUME_LABEL;
	await permitOverAgent(
		ports,
		call,
		agent,
		(names) =>
			`エージェント${names}の${STANDING_NAMES.goal}を${request.kind === "set" ? `決める: ${request.objective}` : request.kind === "clear" ? "外す" : `${turned}する`}`,
	);
	await conversation.goal(request);
	return {
		message:
			request.kind === "set"
				? `${agent.name} に目標を伝えました。`
				: request.kind === "clear"
					? `${agent.name} の目標を外すよう伝えました。`
					: `${agent.name} の${STANDING_NAMES.goal}を${turned}するよう伝えました。`,
		data: { agentId: agent.id, goal: conversation.goalNow() ?? null },
	};
}

async function loop(
	ports: Ports,
	clock: TellClock,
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
					kind: "set",
					instruction: command.text ?? "",
					every: command.every,
					times: command.times,
				}
			: command.action === "next"
				? { kind: "next", every: command.every! }
				: { kind: command.action };
	const conversation = await guiConversation(ports, agent);
	await permitOverAgent(
		ports,
		call,
		agent,
		(names) =>
			`エージェント${names}の繰り返しを${request.kind === "set" ? `決める: ${request.instruction}` : "変える"}`,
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
			liveLoop(now) === undefined || now === undefined
				? `${agent.name} の繰り返しを止めました。`
				: `${agent.name} の繰り返し: ${loopStatusWords(now)} · ${loopFacts(now, clock.now())}。止めるには ${own ? LOOP_STOP_LINE : `devhub --tell agent loop ${agent.id} stop`}。`,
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
	call.notSelf(
		agent,
		`エージェントは自分の問いに答えられません。答えるのはマスターかほかのエージェントです。${caller === undefined ? "" : openedTerminalNote(caller)}`,
	);
	const conversation = await guiConversation(ports, agent);
	// Answered elsewhere, or taken back by its CLI, while the person was asked:
	// refused as one that was never there.
	const asked = standing(() => {
		const open = conversation
			.requests()
			.find((each) => each.id === command.request);
		if (open === undefined)
			throw new Refusal(
				`${agent.name} に開いている依頼 ${command.request} はありません。${seeItsRequests(agent.id)}`,
			);
		return open;
	});
	const request = asked.look();
	if (request.subject.kind !== "question")
		return answerPermission(ports, call, command, agent, conversation, request);
	// The orchestrator is the person's stand-in: its answer reads to the member as
	// the person's own.
	const note = call.who() === "leader" ? undefined : answeredBy(caller, ports);
	const { questions } = request.subject;
	const { answer, unanswered } = questionAnswer(
		questions,
		command.questions ?? partsOfLoose(questions, command.options, command.text),
		note,
	);
	asked.after(
		await permitOverAgent(
			ports,
			call,
			agent,
			(names) => `エージェント${names}の質問に、あなたの代わりに答える`,
		),
	);
	await conversation.answer(request.id, answer);
	return {
		message: `${agent.name} の質問に答えました。${unanswered.length === 0 ? "" : `${unanswered.join(", ")} には答えていません (${PASSED_OVER})。`}`,
		data: { agentId: agent.id, request: request.id, answer },
	};
}

/**
 * `agent answer` to a CLI's permission prompt: the leader passes on the
 * person's answer to it (`promptAnswered`), never its own. A button the person
 * pressed that is one of the CLI's choices is the only choice passed; words are
 * the leader's to read. `--text` is the reason a choice that takes one carries.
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
			`依頼 ${command.request} は ${requestKind(request.subject)} (${request.subject.server}) で、マスターが DevHub で答えます。`,
		);
	if (call.who() !== "leader")
		throw new Refusal(
			`依頼 ${command.request} は${PERMISSION_ASKED}です。ツールを実行してよいかはマスターが決めます。マスターが DevHub の上げたエスカレーションでボタンを押すと、DevHub がそのまま渡します。`,
		);
	const answered = promptAnswered(ports.orchestrator.escalations.all(), {
		agentId: agent.id,
		request: request.id,
	});
	if (answered === undefined)
		throw new Refusal(
			`${agent.name} の${PERMISSION_ASKED} ${request.id} にマスターはまだ答えていません。そのままにしてください。待つ間 DevHub がマスターに上げます (エージェントの付いたタスクのエスカレーションとして)。マスターがボタンで答えれば DevHub がそのまま CLI に渡し、言葉で答えたときだけリーダーに届く。届いたら agent answer で渡してください。`,
		);
	if (command.questions !== undefined || command.options.length !== 1)
		throw new Refusal(
			`${PERMISSION_ASKED}には --option <n> を 1 つ付けてください: ${numberedChoices(request.choices).join(", ")}。`,
		);
	const choice = request.choices[command.options[0]! - 1];
	if (choice === undefined)
		throw new Refusal(
			`--option ${String(command.options[0])} は選択肢にありません: ${numberedChoices(request.choices).join(", ")}。`,
		);
	const pressed = choiceAnswered(answered.answer, request.choices);
	if (pressed !== undefined && choice !== pressed)
		throw new Refusal(
			`マスターは ${escalationRef(answered.number)} で「${pressed.label}」を選びました。「${choice.label}」ではなく、その選択 (--option ${String(request.choices.indexOf(pressed) + 1)}) を渡してください。`,
		);
	if (cannotTake(choice, command.text))
		throw new Refusal(
			`「${choice.label}」には --text を付けられません。付けられる選択肢を選ぶか、--text を外してください。`,
		);
	await conversation.answer(request.id, {
		kind: "choice",
		choiceId: choice.id,
		text: command.text,
	});
	return {
		message: `${agent.name} の${PERMISSION_ASKED}に「${choice.label}」で答えました (マスターの ${escalationRef(answered.number)} への答えのとおり)。`,
		data: {
			agentId: agent.id,
			request: request.id,
			choice: choice.label,
			escalation: answered.id,
		},
	};
}
