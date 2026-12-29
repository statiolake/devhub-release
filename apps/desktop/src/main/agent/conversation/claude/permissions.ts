/**
 * What a Claude Code CLI's permission requests, questions and elicitations
 * offer the person, how each answer is spelled back to it, and who refused a
 * call it did not ask about.
 */

import { isJsonObject, type JsonObject } from "../../../../model/jsonValue.js";
import {
	ALLOW_ONCE,
	DENY,
	PLAN_AGREED,
	PLAN_SENT_BACK,
} from "../../../../model/requestChoices.js";
import { CLAUDE_MODES } from "../../../../model/cliDefaults.js";
import type { ClaudeLine } from "./decode.js";
import { EXIT_PLAN_MODE } from "./tools.js";
import type { RequestReply } from "../openRequests.js";
import { elicitationReply, type Elicitation } from "../elicitation.js";
import { givenTo } from "../../../../model/questionAnswer.js";
import { UNANSWERED } from "./toolCalls.js";
import type {
	Denial,
	RequestAnswer,
	RequestChoice,
} from "../../../../model/conversation.js";

const ALLOW = "allow";
/** Takes the person's reason, which the CLI hands to the Agent. */
const DENIAL = { id: "deny", takesText: true } as const;

const DENIED_WITHOUT_WORDS = "DevHub で拒否されました。";

/** A declined AskUserQuestion's message when the person gave no reason. */
const DECLINED_WITHOUT_WORDS = "DevHub でこれらの質問への回答を断られました。";

/** The choice that takes the CLI's suggestion `index`, by its place among them. */
const suggestionChoice = (index: number) => `suggestion:${String(index)}`;

/** What a permission request's card offers; one that asks questions, only to decline them. */
export function permissionChoices(
	line: Extract<ClaudeLine, { type: "can_use_tool" }>,
): readonly RequestChoice[] {
	const plan = line.toolName === EXIT_PLAN_MODE;
	return line.questions !== undefined
		? [{ ...DENY, ...DENIAL }]
		: [
				{ id: ALLOW, ...(plan ? PLAN_AGREED : ALLOW_ONCE) },
				...line.suggestions.map(
					(suggestion, index): RequestChoice => ({
						id: suggestionChoice(index),
						label: suggestionLabel(suggestion),
						tone: "allow",
						takesText: false,
					}),
				),
				{ ...(plan ? PLAN_SENT_BACK : DENY), ...DENIAL },
			];
}

/** How a permission request is answered (`can_use_tool`): its questions, or one of its choices. */
export function permissionReply(
	line: Extract<ClaudeLine, { type: "can_use_tool" }>,
): RequestReply {
	const { input, questions } = line;
	return {
		...(questions === undefined
			? {}
			: {
					answers: ({ values, notes }) => ({
						behavior: "allow",
						updatedInput: {
							...input,
							answers: Object.fromEntries(
								questions.map(({ id }) => {
									const given = givenTo(id, values);
									return [
										id,
										given.length === 0 ? UNANSWERED : given.join(", "),
									];
								}),
							),
							...(notes === undefined
								? {}
								: {
										annotations: Object.fromEntries(
											Object.entries(notes).map(([question, note]) => [
												question,
												{ notes: note },
											]),
										),
									}),
						},
					}),
				}),
		choice: (id, text): JsonObject => {
			if (id === ALLOW) return { behavior: "allow", updatedInput: input };
			if (id !== DENIAL.id) {
				const suggestion = line.suggestions.find(
					(_, index) => suggestionChoice(index) === id,
				)!;
				return {
					behavior: "allow",
					updatedInput: input,
					updatedPermissions: [suggestion],
				};
			}
			// The CLI makes the deny's `message` the text of an `is_error`
			// tool_result, and the API refuses that with a 400 ("content cannot be
			// empty if `is_error` is true") on every later request of the session.
			// A decline sent without words (the text form submitted empty) must
			// therefore still say something.
			const words = text?.trim() ?? "";
			return {
				behavior: "deny",
				message:
					words !== ""
						? words
						: questions === undefined
							? DENIED_WITHOUT_WORDS
							: DECLINED_WITHOUT_WORDS,
			};
		},
	};
}

/**
 * What a permission suggestion does, in a sentence. The suggestion itself goes
 * back to the CLI untouched; this is only its label, so a shape DevHub cannot
 * describe still offers the choice, named by its type.
 */
function suggestionLabel(suggestion: JsonObject): string {
	const { type } = suggestion;
	if (type === "addRules" && Array.isArray(suggestion.rules)) {
		const rules = suggestion.rules.flatMap((rule) => {
			if (!isJsonObject(rule)) return [];
			const { toolName, ruleContent } = rule;
			if (typeof toolName !== "string") return [];
			return [
				typeof ruleContent === "string"
					? `${toolName}(${ruleContent})`
					: toolName,
			];
		});
		if (rules.length > 0) return `${rules.join(", ")} をいつも許可`;
	}
	if (type === "setMode" && typeof suggestion.mode === "string") {
		const mode = CLAUDE_MODES.find(({ id }) => id === suggestion.mode);
		return `モードを「${mode?.label ?? suggestion.mode}」に切り替える`;
	}
	if (type === "addDirectories" && Array.isArray(suggestion.directories)) {
		return `${suggestion.directories.join(", ")} へのアクセスをいつも許可`;
	}
	return `提案された権限を適用 (${typeof type === "string" ? type : "名前なし"})`;
}

/**
 * How an elicitation is answered, by the one rule both CLIs' are
 * (`../elicitation.ts`), as the SDK's `ElicitationResult`: MCP's
 * `ElicitResult`, whose `content` is there only for an accepted form.
 */
export function elicitationAnswer(
	elicitation: Elicitation,
	request: string,
): RequestReply {
	const reply = (answer: RequestAnswer): JsonObject => {
		const { action, content, remember } = elicitationReply(
			elicitation,
			answer,
			request,
		);
		if (remember !== undefined)
			throw new Error(
				`elicitation ${request} was answered with remembering, which Claude never offers`,
			);
		return content === undefined ? { action } : { action, content };
	};
	return {
		answers: reply,
		choice: (choiceId, text) => reply({ kind: "choice", choiceId, text }),
	};
}

/** Who refused a call, by the CLI's `decision_reason_type`. */
const DENIED_BY: Readonly<Record<string, string>> = {
	classifier: "自動モード",
	rule: "権限ルール",
	mode: "権限モード",
	hook: "フック",
};

/**
 * What the person said as they denied a call (`permissionReply`'s message),
 * for the call's own line: its first line, and all of it where there is more.
 * None when they gave no words: the call's 拒否 says it.
 */
export function personsDenial(message: string | undefined): Denial | undefined {
	if (
		message === undefined ||
		message === DENIED_WITHOUT_WORDS ||
		message === DECLINED_WITHOUT_WORDS
	)
		return undefined;
	const [first = ""] = message.split("\n");
	return {
		summary: `拒否の理由: ${first}`,
		detail: first === message ? undefined : message,
	};
}

/**
 * A refusal in a line: `Denied by auto mode: Modify Shared Resources`. The
 * reason's brackets, which the CLI writes around a classifier's category, are
 * left off.
 */
export function denialSummary(
	type: string | undefined,
	reason: string | undefined,
): string {
	const who = type === undefined ? "拒否" : `${DENIED_BY[type] ?? type}が拒否`;
	const why = reason?.trim().replace(/^\[(.*)\]$/su, "$1");
	return why === undefined || why === "" ? who : `${who}: ${why}`;
}
