/**
 * How a member's conversation can stand, each with what DevHub holds for it:
 * what `memberRead.test.ts` reads through the round's own reading and asks
 * the Orchestrator about.
 */

import {
	entryId,
	pendingId,
	requestId,
	WAITING,
	type HeldState,
	type PendingMessage,
	type SendingMessage,
	type Transcript,
} from "../../model/conversation.js";
import {
	assistant,
	fold,
	permission,
	READY,
	RUNNING,
	shell,
	turnEnd,
	user,
	aSendingMessage,
	aPendingMessage,
	aPendingRequest,
	aCommandEntry,
	aQuestion,
} from "../../model/conversation.testKit.js";
import { injectionOf } from "../agent/conversation/heldRecord.js";
import {
	observeConversation,
	type ConversationReading,
} from "../agent/conversation/reading.js";
import type { WorldAgent } from "./orchestratorWorld.testKit.js";

type Way = Partial<Omit<ConversationReading, "transcript">> & {
	readonly transcript: Transcript;
};

const DONE = fold(READY, user("u", "やって"), turnEnd("e", "completed"));
const ended = (how: Parameters<typeof turnEnd>[1]) =>
	fold(READY, user("u", "やって"), turnEnd("e", how));
const FAILED = ended("failed");
const LIMIT = fold(
	READY,
	user("u", "やって"),
	turnEnd("e", "failed", { kind: "limit", resetsAt: 9_000_000_000 }),
);
const AT_WORK = fold(
	READY,
	user("u", "やって"),
	RUNNING,
	assistant("a", [{ kind: "text", markdown: "調べます" }], false),
);
const ASKS = { ...AT_WORK, requests: [permission("p", undefined)] };
const sendingOf = (text: string): readonly SendingMessage[] => [
	aSendingMessage({ id: "s", text, origin: "orchestrator" }),
];
const held = (
	state: HeldState,
	devhub?: PendingMessage["devhub"],
): PendingMessage =>
	aPendingMessage({
		id: pendingId("h"),
		text: "つづき",
		state,
		...(devhub === undefined ? {} : { devhub }),
	});
const BACKGROUND = { ...DONE, backgroundTasks: [shell("b", undefined)] };

/** Each way a conversation stands. */
const WAYS: Readonly<Record<string, Way>> = {
	unread: { transcript: { ...DONE, state: { phase: "connecting" } } },
	broken: {
		transcript: {
			...DONE,
			state: {
				phase: "broken",
				failure: { code: "refused", detail: "it refused to start" },
			},
		},
	},
	"broken at its prompt": {
		transcript: {
			...ASKS,
			state: {
				phase: "broken",
				failure: {
					code: "protocol_mismatch",
					detail: "a line DevHub cannot read",
				},
			},
		},
	},
	crashed: { transcript: DONE, crashed: new Error("a bug") },
	"asks a permission": { transcript: ASKS },
	"asks a question": {
		transcript: {
			...AT_WORK,
			requests: [
				aPendingRequest({
					id: requestId("q"),
					subject: {
						kind: "question",
						questions: [
							aQuestion({
								text: "どちらにしますか",
								header: "方針",
								options: [{ label: "A", description: "", preview: undefined }],
							}),
						],
					},
				}),
			],
		},
	},
	"asks by a form": {
		transcript: {
			...AT_WORK,
			requests: [
				aPendingRequest({
					id: requestId("f"),
					subject: {
						kind: "elicitation",
						server: "docs",
						message: "Which space?",
						url: undefined,
						fields: [],
					},
				}),
			],
		},
	},
	rewinding: {
		transcript: { ...DONE, state: { phase: "ready", turn: "rewinding" } },
	},
	"at a turn": { transcript: AT_WORK },
	"at a /compact": {
		transcript: fold(
			READY,
			user("u", "やって"),
			turnEnd("e", "completed"),
			{
				type: "entry",
				entry: aCommandEntry({ id: entryId("c"), line: "/compact" }),
			},
			RUNNING,
		),
	},
	"a message going": {
		transcript: {
			...DONE,
			pending: [held({ kind: "going", writing: false, from: WAITING })],
		},
	},
	"a message open": {
		transcript: {
			...DONE,
			pending: [held({ kind: "open", by: "window", from: WAITING })],
		},
	},
	written: { transcript: { ...DONE, sending: sendingOf("やって") } },
	"a /compact written": {
		transcript: { ...DONE, sending: sendingOf("/compact") },
	},
	"in the background": { transcript: BACKGROUND },
	"in the background, failed": {
		transcript: { ...FAILED, backgroundTasks: [shell("b", undefined)] },
	},
	"at rest": { transcript: DONE },
	"at rest, asleep": { transcript: DONE, asleep: true },
	"at rest, interrupted": { transcript: ended("interrupted") },
	"at rest, failed": { transcript: FAILED },
	"at rest, at a limit": { transcript: LIMIT },
	"at rest, DevHub to speak": { transcript: DONE, saying: true },
	"failed, DevHub to speak": { transcript: FAILED, saying: true },
	"in the background, DevHub to speak": {
		transcript: BACKGROUND,
		saying: true,
	},
	"its past read again": { transcript: AT_WORK, restoring: true },
};

/** What DevHub has for it besides: words held, written, and how long untaken. */
const WORDS: Readonly<
	Record<
		string,
		{
			readonly held?: readonly PendingMessage[];
			readonly sending?: true;
			readonly unasked?: true;
			readonly silent?: true;
		}
	>
> = {
	"": {},
	", words held": { held: [held(WAITING, { origin: "orchestrator" })] },
	", words held for the next word": {
		held: [held(WAITING, { origin: "orchestrator" })],
		unasked: true,
	},
	", words written": { sending: true },
	", words written and silent": { sending: true, silent: true },
	", words held and silent": {
		held: [held(WAITING, { origin: "orchestrator" })],
		silent: true,
	},
};

/** Each member read by a round at `now`, by how it stands. */
export function* memberReadings(
	now: number,
): Generator<readonly [string, Partial<WorldAgent>]> {
	for (const [way, reading] of Object.entries(WAYS))
		for (const [words, has] of Object.entries(WORDS)) {
			const transcript: Transcript = {
				...reading.transcript,
				...(has.sending === true && reading.transcript.sending.length === 0
					? { sending: sendingOf("つづき") }
					: {}),
				pending: [...reading.transcript.pending, ...(has.held ?? [])],
				unasked: has.unasked === true,
			};
			const { coming, ...injection } = injectionOf(transcript.pending, {
				written: 1,
				sending: transcript.sending.length > 0,
				silentSince: has.silent === true ? now : undefined,
				loopAt: undefined,
				unasked: transcript.unasked,
			});
			const { failure, ...observed } = observeConversation({
				lost: undefined,
				crashed: undefined,
				...reading,
				transcript,
			});
			yield [
				way + words,
				{
					...observed,
					...(failure === undefined ? {} : { failure }),
					...injection,
					sending: coming === true,
				},
			];
		}
}
