/**
 * What app-server asks the person (an approval, its questions, an MCP server's
 * elicitation), as the card DevHub draws and how each answer is spelled back.
 */

import {
	ALLOW_FOR_SESSION,
	ALLOW_FOR_TURN,
	ALLOW_ONCE,
	DENY,
	DENY_AND_STOP,
} from "../../../../model/requestChoices.js";
import type { JsonValue } from "../../../../model/jsonValue.js";
import type { ToolRequestUserInputResponse } from "./protocol/v2/ToolRequestUserInputResponse.js";
import type { PermissionsRequestApprovalResponse } from "./protocol/v2/PermissionsRequestApprovalResponse.js";
import type { McpServerElicitationRequestResponse } from "./protocol/v2/McpServerElicitationRequestResponse.js";
import type { FileChangeRequestApprovalResponse } from "./protocol/v2/FileChangeRequestApprovalResponse.js";
import type { CommandExecutionRequestApprovalResponse } from "./protocol/v2/CommandExecutionRequestApprovalResponse.js";
import type {
	CommandApproval,
	PermissionsApproval,
	UserInputRequest,
} from "./decode.js";
import type { CodexFileChange } from "./items.js";
import type { RequestReply } from "../openRequests.js";
import { givenTo } from "../../../../model/questionAnswer.js";
import {
	elicitationChoices,
	elicitationReply,
	elicitationSubject,
	type Elicitation,
} from "../elicitation.js";
import {
	answerTo,
	type AnswerEntry,
	type EntryId,
	type PendingRequest,
	type Question,
	type RequestAnswer,
	type RequestChoice,
} from "../../../../model/conversation.js";

/**
 * How a request answered by filling something in — questions, an
 * elicitation's form — is answered, and, for questions, how the answer reads
 * back.
 */
interface FormReply {
	readonly build: NonNullable<RequestReply["answers"]>;
	readonly answered: ((result: JsonValue) => AnswerEntry) | undefined;
}

export interface CodexRequestCard {
	readonly subject: PendingRequest["subject"];
	readonly choices: readonly RequestChoice[];
	readonly reply: RequestReply;
	readonly answered: FormReply["answered"];
}

function requestCard(
	subject: PendingRequest["subject"],
	/** Each choice with what app-server is answered for it. */
	choices: readonly (RequestChoice & { readonly result: JsonValue })[],
	answers: FormReply | undefined,
): CodexRequestCard {
	const byChoice = new Map(choices.map((choice) => [choice.id, choice.result]));
	return {
		subject,
		choices: choices.map(({ id, label, tone, takesText }) => ({
			id,
			label,
			tone,
			takesText,
		})),
		reply: {
			choice: (choice) => byChoice.get(choice)!,
			...(answers === undefined ? {} : { answers: answers.build }),
		},
		answered: answers?.answered,
	};
}

export function commandCard(
	request: CommandApproval,
	/** The request as Codex sent it. */
	raw: JsonValue,
): CodexRequestCard {
	const decide = (
		decision: CommandExecutionRequestApprovalResponse["decision"],
	): JsonValue =>
		({
			decision,
		}) satisfies CommandExecutionRequestApprovalResponse as JsonValue;
	const choices: (RequestChoice & { result: JsonValue })[] = [
		{
			id: "accept",
			...ALLOW_ONCE,
			result: decide("accept"),
		},
		{
			id: "acceptForSession",
			...ALLOW_FOR_SESSION,
			result: decide("acceptForSession"),
		},
	];
	if (request.execpolicyAmendment !== null) {
		choices.push({
			id: "execpolicy",
			label: `\`${request.execpolicyAmendment.join(" ")}\` をいつも許可`,
			tone: "allow",
			takesText: false,
			result: decide({
				acceptWithExecpolicyAmendment: {
					execpolicy_amendment: [...request.execpolicyAmendment],
				},
			}),
		});
	}
	request.networkAmendments.forEach((amendment, index) => {
		choices.push({
			id: `network:${index}`,
			label: `${amendment.host} へのネットワークアクセスをいつも${amendment.action === "allow" ? "許可" : "拒否"}`,
			tone: amendment.action === "allow" ? "allow" : "deny",
			takesText: false,
			result: decide({
				applyNetworkPolicyAmendment: {
					network_policy_amendment: { ...amendment },
				},
			}),
		});
	});
	choices.push(
		{
			id: "decline",
			...DENY,
			result: decide("decline"),
		},
		{
			id: "cancel",
			...DENY_AND_STOP,
			result: decide("cancel"),
		},
	);
	const subject: PendingRequest["subject"] =
		request.command !== null
			? {
					kind: "command",
					command: request.command,
					cwd: request.cwd ?? "",
					reason: request.reason ?? undefined,
				}
			: {
					kind: "tool",
					tool: request.networkHost !== null ? "network" : request.kind,
					title:
						request.networkHost !== null
							? `${request.networkHost} へのネットワークアクセス`
							: request.kind === "writeStdin"
								? "実行中のコマンドに書き込む"
								: "コマンドを実行",
					input: raw,
					reason: request.reason ?? undefined,
				};
	return requestCard(subject, choices, undefined);
}

export function fileChangeCard(
	/** What the call would change, as its item said. */
	changes: readonly CodexFileChange[],
): CodexRequestCard {
	const decide = (
		decision: FileChangeRequestApprovalResponse["decision"],
	): JsonValue =>
		({ decision }) satisfies FileChangeRequestApprovalResponse as JsonValue;
	return requestCard(
		{
			kind: "file-change",
			files: changes.map((change) => ({
				path: change.path,
				unifiedDiff: change.diff,
			})),
			reason: undefined,
		},
		[
			{
				id: "accept",
				...ALLOW_ONCE,
				result: decide("accept"),
			},
			{
				id: "acceptForSession",
				...ALLOW_FOR_SESSION,
				result: decide("acceptForSession"),
			},
			{
				id: "decline",
				...DENY,
				result: decide("decline"),
			},
			{
				id: "cancel",
				...DENY_AND_STOP,
				result: decide("cancel"),
			},
		],
		undefined,
	);
}

export function permissionsCard(
	request: PermissionsApproval,
): CodexRequestCard {
	const requested = request.permissions;
	const granted = {
		...(requested.network === null ? {} : { network: requested.network }),
		...(requested.fileSystem === null
			? {}
			: { fileSystem: requested.fileSystem }),
	};
	const grant = (
		scope: PermissionsRequestApprovalResponse["scope"],
		permissions: JsonValue,
	): JsonValue => ({ permissions, scope }) as JsonValue;
	return requestCard(
		{
			kind: "tool",
			tool: "permissions",
			title: "追加の権限を許可",
			input: { cwd: request.cwd, ...granted },
			reason: request.reason ?? undefined,
		},
		[
			{
				id: "turn",
				...ALLOW_FOR_TURN,
				result: grant("turn", granted),
			},
			{
				id: "session",
				...ALLOW_FOR_SESSION,
				result: grant("session", granted),
			},
			// Granting nothing is how a permission request is declined.
			{
				id: "decline",
				...DENY,
				result: grant("turn", {}),
			},
		],
		undefined,
	);
}

export function codexQuestionsCard(
	request: UserInputRequest,
	/** The entry the person's answers are drawn as, and what it hangs under. */
	answer: { readonly id: EntryId; readonly parent: EntryId | null },
): CodexRequestCard {
	const questions = request.questions.map(
		(question): Question => ({
			id: question.id,
			header: question.header,
			text: question.question,
			options: question.options.map((option) => ({
				...option,
				preview: undefined,
			})),
			multiSelect: false,
			allowsOther: question.isOther,
		}),
	);
	return requestCard({ kind: "question", questions }, [], {
		build: ({ values }) => {
			const answers: ToolRequestUserInputResponse["answers"] = {};
			for (const question of request.questions) {
				// One left unanswered has a list with nothing in it, never an
				// empty text: what Codex's own terminal UI sends for it, and
				// shows as "(unanswered)" (rust-v0.165.0,
				// `tui/src/history_cell/request_user_input.rs`).
				answers[question.id] = { answers: [...givenTo(question.id, values)] };
			}
			return {
				answers,
			} satisfies ToolRequestUserInputResponse as JsonValue;
		},
		answered: (result) => {
			const { answers } = result as ToolRequestUserInputResponse;
			return {
				kind: "answer",
				id: answer.id,
				parent: answer.parent,
				answers: questions.map((question, index) =>
					answerTo(
						question,
						answers[question.id]?.answers ?? [],
						undefined,
						request.questions[index]!.isSecret,
					),
				),
			};
		},
	});
}

/**
 * An elicitation, answered by the one rule both CLIs' are
 * (`../elicitation.ts`), in app-server's words: remembering an acceptance is
 * `_meta.persist`, as Codex's own terminal UI sends it.
 */
export function elicitationCard(
	request: Elicitation,
	/** The request's name, for an answer it cannot take. */
	name: string,
): CodexRequestCard {
	const wire = (answer: RequestAnswer): JsonValue => {
		const reply = elicitationReply(request, answer, name);
		return {
			action: reply.action,
			content: (reply.content ??
				null) as McpServerElicitationRequestResponse["content"],
			_meta: reply.remember === undefined ? null : { persist: reply.remember },
		} satisfies McpServerElicitationRequestResponse as JsonValue;
	};
	return requestCard(
		elicitationSubject(request),
		elicitationChoices(request).map((choice) => ({
			...choice,
			result: wire({ kind: "choice", choiceId: choice.id, text: undefined }),
		})),
		{
			build: wire,
			answered: undefined,
		},
	);
}
