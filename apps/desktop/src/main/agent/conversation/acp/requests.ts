/**
 * What an ACP agent asks the person (a permission, and Cursor's questions and
 * plans), as the card DevHub draws and how each answer is spelled back.
 */

import type { JsonObject } from "../../../../model/jsonValue.js";
import {
	CANCEL,
	PLAN_AGREED,
	PLAN_ASKED,
	PLAN_SENT_BACK,
} from "../../../../model/requestChoices.js";
import { ProtocolMismatch } from "../protocolAdapter.js";
import { isJsonObject } from "../../../../model/jsonValue.js";
import { field, stringField } from "./wire.js";
import { permissionSubject, callEntry } from "./toolCalls.js";
import type { RequestReply } from "../openRequests.js";
import { givenTo } from "../../../../model/questionAnswer.js";
import type {
	EntryId,
	RequestChoice,
	RequestSubject,
} from "../../../../model/conversation.js";

/** The request that asks leave for a call. */
export const ASK_PERMISSION = "session/request_permission";

/** What a permission or a plan is answered with when it is neither agreed to nor refused. */
export const CANCELLED = { outcome: "cancelled" } as const;

/** The notification that stops the prompt running in a session. */
export const SESSION_CANCEL = "session/cancel";

/** `SESSION_CANCEL` for `session`, as the line DevHub writes. */
export const cancelLine = (session: string): string =>
	JSON.stringify({
		jsonrpc: "2.0",
		method: SESSION_CANCEL,
		params: { sessionId: session },
	});

export interface AcpRequestCard {
	readonly subject: RequestSubject;
	readonly choices: readonly RequestChoice[];
	readonly reply: RequestReply;
	/** The call a permission is about. */
	readonly call: EntryId | undefined;
}

function choiceTone(kind: string): RequestChoice["tone"] {
	if (kind.startsWith("allow")) return "allow";
	if (kind.startsWith("reject")) return "deny";
	return "neutral";
}

/** `ASK_PERMISSION`: a call the agent may not make on its own. */
export function permissionCard(
	params: JsonObject,
	cwd: string,
): AcpRequestCard {
	const call = field(params, "toolCall");
	const options = field(params, "options");
	if (!isJsonObject(call) || !Array.isArray(options))
		throw new ProtocolMismatch(
			`${ASK_PERMISSION}.params`,
			"a toolCall and a list of options",
			undefined,
		);
	const callId = stringField(call, "toolCallId");
	const entry = callId === undefined ? undefined : callEntry(callId);
	const choices = options.flatMap((option): RequestChoice[] => {
		if (!isJsonObject(option)) return [];
		const optionId = stringField(option, "optionId");
		if (optionId === undefined) return [];
		const kind = stringField(option, "kind") ?? "";
		return [
			{
				id: optionId,
				label: stringField(option, "name") ?? optionId,
				tone: choiceTone(kind),
				takesText: false,
			},
		];
	});
	return {
		subject: permissionSubject(call, cwd),
		choices,
		reply: { choice: (optionId) => ({ outcome: "selected", optionId }) },
		call: entry,
	};
}

/**
 * Cursor's `cursor/ask_question`: multiple-choice questions the agent waits
 * on. Nothing when there is none DevHub can draw.
 */
export function acpQuestionsCard(
	params: JsonObject,
): AcpRequestCard | undefined {
	const raw = field(params, "questions");
	if (!Array.isArray(raw))
		throw new ProtocolMismatch(
			"cursor/ask_question.questions",
			"an array",
			undefined,
		);
	const asked = raw.flatMap((question) => {
		if (!isJsonObject(question)) return [];
		const id = stringField(question, "id");
		const prompt = stringField(question, "prompt");
		const options = field(question, "options");
		if (id === undefined || prompt === undefined || !Array.isArray(options))
			return [];
		return [
			{
				id,
				prompt,
				multi: field(question, "allowMultiple") === true,
				options: options.flatMap((option) =>
					isJsonObject(option) && stringField(option, "id") !== undefined
						? [
								{
									id: stringField(option, "id")!,
									label:
										stringField(option, "label") ?? stringField(option, "id")!,
								},
							]
						: [],
				),
			},
		];
	});
	const usable = asked.filter((question) => question.options.length > 0);
	if (usable.length === 0) return undefined;
	const title = stringField(params, "title") ?? "質問";
	return {
		subject: {
			kind: "question",
			questions: asked.map((q) => ({
				id: q.id,
				header: title,
				text: q.prompt,
				options: q.options.map((option) => ({
					label: option.label,
					description: "",
					preview: undefined,
				})),
				multiSelect: q.multi,
				allowsOther: false,
			})),
		},
		choices: [],
		reply: {
			answers: ({ values }): JsonObject => {
				const answers = asked.flatMap((question) => {
					const selectedOptionIds = givenTo(question.id, values).flatMap(
						(label) => {
							const option = question.options.find(
								(candidate) =>
									candidate.label === label || candidate.id === label,
							);
							return option === undefined ? [] : [option.id];
						},
					);
					return selectedOptionIds.length === 0
						? []
						: [{ questionId: question.id, selectedOptionIds }];
				});
				return answers.length === 0
					? { outcome: "skipped" }
					: { outcome: "answered", answers };
			},
		},
		call: undefined,
	};
}

/** Cursor's `cursor/create_plan`: a plan to accept or reject before it goes on. */
export function planCard(params: JsonObject): AcpRequestCard {
	const plan = stringField(params, "plan") ?? "";
	const name = stringField(params, "name");
	return {
		subject: {
			kind: "tool",
			tool: "plan",
			title: name ?? "Plan",
			input: { plan },
			heading: PLAN_ASKED,
			target: { text: plan, as: "document" },
			notes: name === undefined ? [] : [{ text: `計画の名前: ${name}` }],
			reason: stringField(params, "overview"),
		},
		choices: [
			{ id: "accept", ...PLAN_AGREED },
			{ id: "reject", ...PLAN_SENT_BACK, takesText: true },
			{ id: "cancel", ...CANCEL },
		],
		reply: {
			choice: (choice, reason) =>
				choice === "accept"
					? { outcome: "accepted" }
					: choice === "reject"
						? { outcome: "rejected", ...(reason ? { reason } : {}) }
						: CANCELLED,
		},
		call: undefined,
	};
}
