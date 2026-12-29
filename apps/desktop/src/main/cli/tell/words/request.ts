/**
 * What an Agent asks (a permission, a question) as `agent requests` shows it, and
 * the answer `agent answer` makes of a line's words.
 */

import { optionLine } from "../../../../model/optionLine.js";
import { openAgent } from "../agents.js";
import type {
	PendingRequest,
	Question,
	QuestionAnswer,
	RequestAnswer,
	RequestSubject,
	QuestionOption,
	RequestId,
} from "../../../../model/conversation.js";
import {
	isPermission,
	questionHeading,
} from "../../../../model/conversationReadings.js";
import type { AnswerPart } from "../command.js";
import { NO_AGENT, type TellCaller } from "../caller.js";
import type { TellPorts } from "../ports.js";
import { clip } from "./conversation.js";
import { questionsAnswer } from "../../../../model/questionAnswer.js";
import { Refusal } from "../../../../model/refusal.js";
import { nameAndId } from "../../../../model/idNames.js";
import {
	PERMISSION_ASKED,
	ANSWERED_IN_DEVHUB,
} from "../../../../model/requestChoices.js";

/** What kind of request it is, in words. */
export function requestKind(asked: Pick<RequestView, "kind">): string {
	if (isPermission(asked)) return PERMISSION_ASKED;
	return asked.kind === "question" ? "質問" : "MCP サーバーの依頼";
}

/** A request as a line names it: `質問 req-1`. */
export function requestName(request: Pick<RequestView, "id" | "kind">): string {
	return `${requestKind(request)} ${request.id}`;
}

/** A request as `agent requests` shows it. Permission prompts are listed, not offered. */
export interface RequestView {
	readonly id: RequestId;
	readonly kind: RequestSubject["kind"];
	readonly answerable: boolean;
	readonly questions?: readonly (Omit<Question, "options"> & {
		/** 1-based: what `--q` takes, as does `id` and `header`. */
		readonly index: number;
		readonly options: readonly (Omit<QuestionOption, "preview"> & {
			readonly n: number;
		})[];
	})[];
	readonly text: string;
}

export function requestView(request: PendingRequest): RequestView {
	const subject = request.subject;
	if (subject.kind !== "question") {
		const what =
			subject.kind === "tool"
				? subject.title
				: subject.kind === "command"
					? `run ${subject.command}`
					: subject.kind === "file-change"
						? `change ${subject.files.map((file) => file.path).join(", ")}`
						: subject.message;
		return {
			id: request.id,
			kind: subject.kind,
			answerable: false,
			text:
				subject.kind === "elicitation"
					? `${request.id}  ${requestKind(subject)} (${subject.server}): ${clip(what)}\n  (${ANSWERED_IN_DEVHUB})`
					: `${request.id}  ${requestKind(subject)}: ${clip(what)}\n  choices: ${numberedChoices(request.choices).join("  ")}\n  (マスターが答えるもの: そのエスカレーションに答えがあれば、リーダーが --option <n> で渡します)`,
		};
	}
	const questions = subject.questions.map((question, index) => ({
		index: index + 1,
		id: question.id,
		header: question.header,
		text: question.text,
		multiSelect: question.multiSelect,
		allowsOther: question.allowsOther,
		options: question.options.map((option, index) => ({
			n: index + 1,
			label: option.label,
			description: option.description,
		})),
	}));
	return {
		id: request.id,
		kind: "question",
		answerable: true,
		questions,
		text: [
			`${request.id}  ${requestKind(subject)}${questions.length > 1 ? ` (${String(questions.length)} 件、1 回でまとめて答える。--q のない質問は未回答として伝わる)` : ""}`,
			...questions.flatMap((question) => [
				`  --q ${String(question.index)}  ${questionHeading(question)}: ${question.text}  [${question.multiSelect ? "multiSelect: --option を複数" : "答えは 1 つ"}${question.allowsOther ? "、または --text" : ""}]`,
				...question.options.map(
					(option) => `    ${optionLine(option.n, option)}`,
				),
			]),
			`  answer: agent answer <a> ${request.id} ${questions
				.map(
					(question) =>
						`--q ${String(question.index)} ${question.allowsOther && question.options.length === 0 ? "--text <t>" : "--option <n>"}`,
				)
				.join(" ")}`,
		].join("\n"),
	};
}

/**
 * A line's `--option`s and `--text` with no `--q`, as each question's own:
 * the options number the questions' in order across all of them, which for the
 * usual single question is simply 1…n.
 */
export function partsOfLoose(
	questions: readonly Question[],
	options: readonly number[],
	text: string | undefined,
): readonly AnswerPart[] {
	if (text !== undefined && questions.length > 1)
		throw new Refusal(
			`この依頼には質問が ${String(questions.length)} 個あり、--text がどの質問への言葉か分かりません。質問ごとに --q <質問の番号> を置き、そのあとに --option か --text を付けてください (質問: ${questions.map((one, index) => `${String(index + 1)}. ${questionHeading(one)}`).join(", ")})。何も答えていません。`,
		);
	const total = questions.reduce((sum, each) => sum + each.options.length, 0);
	if (options.some((n) => n < 1 || n > total))
		throw new Refusal(
			`選べる選択肢は ${String(total)} 個です。その範囲の番号を --option に渡してください。`,
		);
	let before = 0;
	return questions.flatMap((question, index) => {
		const from = before;
		before += question.options.length;
		const own = options
			.filter((n) => n > from && n <= before)
			.map((n) => n - from);
		return own.length === 0 && text === undefined
			? []
			: [
					{
						question: String(index + 1),
						options: own,
						...(text === undefined ? {} : { text }),
					},
				];
	});
}

/** A question of a request as a line names it: its number (`--q`) and its header. */
function named(questions: readonly Question[], question: Question): string {
	return `質問 ${String(questions.indexOf(question) + 1)} ("${questionHeading(question)}")`;
}

/**
 * The answer to a request of one or more questions, each given by its own
 * `--q`: its options numbered within it, its own words where it takes them
 * (`questionsAnswer`, the card's rule too). A question no `--q` names is left
 * unanswered, and the Agent is told so. What is no answer is refused before
 * anything is sent, naming the question.
 */
export function questionAnswer(
	questions: readonly Question[],
	parts: readonly AnswerPart[],
	note: string | undefined,
): { readonly answer: RequestAnswer; readonly unanswered: readonly string[] } {
	const find = (given: string): Question => {
		const lower = given.toLowerCase();
		const found =
			(/^\d+$/u.test(given) ? questions[Number(given) - 1] : undefined) ??
			questions.find((question) => question.id === given) ??
			questions.find((question) => question.header.toLowerCase() === lower);
		if (found !== undefined) return found;
		throw new Refusal(
			`--q ${given} はこの依頼の質問ではありません。質問は ${questions.map((one) => named(questions, one)).join(", ")} です。`,
		);
	};
	const picks: Record<string, Pick<QuestionAnswer, "chosen" | "written">> = {};
	for (const part of parts) {
		const question = find(part.question);
		if (picks[question.id] !== undefined)
			throw new Refusal(
				`${named(questions, question)} に 2 回答えています。1 回にしてください。`,
			);
		const bad = part.options.find((n) => n > question.options.length);
		if (bad !== undefined)
			throw new Refusal(
				`${named(questions, question)} の選択肢は ${String(question.options.length)} 個で、${String(bad)} はありません。`,
			);
		picks[question.id] = {
			chosen: part.options.map((n) => question.options[n - 1]!.label),
			written: part.text,
		};
	}
	const made = questionsAnswer(questions, picks, note);
	if ("problem" in made)
		throw new Refusal(
			made.problem === "words"
				? `${named(questions, made.question)} は選択肢から選ぶもので、自由な文は使えません。--option <n> で選んでください。`
				: `${named(questions, made.question)} の答えは 1 つです: --option を 1 つ${made.question.allowsOther ? "か --text" : ""}。`,
		);
	if (made.unanswered.length === questions.length)
		throw new Refusal(
			"どの質問にも答えがありません。--option <n> か、空でない --text <t> を付けてください。",
		);
	return {
		answer: made.answer,
		unanswered: made.unanswered.map((one) => named(questions, one)),
	};
}

/**
 * "answered via devhub CLI by <agent>", the line the target's transcript
 * keeps. A caller that is no Agent is the person, in a terminal of theirs: an
 * answer is taken from no other (`VerbCard.gives`).
 */
export function answeredBy(
	caller: TellCaller | undefined,
	ports: Pick<TellPorts, "workspaces">,
): string {
	return `devhub CLI で ${tellerName(caller, ports)} が回答`;
}

/** Who a command line is from, by name; the person when it is no Agent. */
export function tellerName(
	caller: TellCaller | undefined,
	ports: Pick<TellPorts, "workspaces">,
): string {
	const agent =
		caller?.agentId === undefined
			? undefined
			: openAgent(ports, caller.agentId);
	return agent !== undefined
		? nameAndId(agent.name, agent.id)
		: (caller?.agentId ?? NO_AGENT);
}

/** What `--option <n>` picks from: each choice by its number. */
export function numberedChoices(
	choices: readonly { readonly label: string }[],
): readonly string[] {
	return choices.map(({ label }, index) => optionLine(index + 1, { label }));
}
