/**
 * The phone's wire (`docs/web-ui.md`, "How the page reaches DevHub" and
 * "When the phone is out of touch"): what the page and the web server must
 * agree on.
 *
 * **Bytes.** The calls are JSON, and JSON has no bytes. A `Uint8Array` (a
 * picture an answer embeds, a slide a deck saves) travels as
 * `{ "$bytes": "<base64>" }` both ways, and is a `Uint8Array` again on the
 * other side — the shape the window's IPC hands its pages.
 *
 * **Silence.** Each side says something within a time the other knows, so
 * that silence longer than it means the way between them is broken, and
 * never that DevHub is busy: the stream says `alive`, and a call is answered
 * within `CALL_HELD_MS`, if only to say DevHub is still at work on it.
 *
 * **A build.** What the two say to each other is one build's: names, shapes,
 * all of it. So everything the page asks says which build the page is of, and
 * a DevHub of another answers that alone.
 *
 * **A state** (`ipc/calls.ts`). The stream says each as it opens, and each
 * time it changes, with which it is (its version). A page that opens a
 * stream names the versions it has (`STREAM_HAS`), and is not sent those
 * again: getting back to a DevHub where nothing changed costs next to
 * nothing.
 *
 * **A conversation.** `conversation.attach` answers with what the page lacks
 * of it (`WebAttachmentWire`): the end of it first, and the rest when the
 * page asks (`conversation.earlier`); or, for a page that says what it has
 * (`ConversationHeldWire`), only what came since.
 */

import type { PhoneAsk } from "./modals.js";
import type { WorkspacePickerEvent } from "./workspaceOpening.js";
import type { LineAnswer } from "../model/commandLine.js";
import type { Transcript, TranscriptEntry } from "../model/conversation.js";
import type { AgentId } from "../model/ids.js";
import { call, family } from "./calls.js";
import type { ConversationEventBatch } from "./conversation.js";
import {
	agent,
	flag,
	optional,
	record,
	such,
	type Taken,
	takes,
	text,
	upTo,
	whole,
} from "./takes.js";

/** Where the page asks each thing of DevHub: everything under `API`, which a browser never keeps. */
export const API = "/api";
export const SIGN_IN_AT = `${API}/signin`;
export const SIGN_OUT_AT = `${API}/signout`;
export const SESSION_AT = `${API}/session`;
/** The stream of pushes. */
export const EVENTS_AT = `${API}/events`;
export const CALL_AT = `${API}/call`;

/**
 * On the address of everything the page asks (`API`), the stream
 * included: the build the page is of. The page has it from DevHub, in a
 * `<meta>` of this name (`main/web/pageBuild.ts`).
 */
export const PAGE_BUILD = "build";

/**
 * The header everything the page asks carries, the stream included: the
 * sign-in's secret that the page keeps itself. The other is the cookie, and
 * neither is of use without the other (`main/web/webSessions.ts`).
 */
export const PAGE_SECRET = "x-devhub-page";

/** What a sign-in is answered. */
export interface SignedInWire {
	readonly expiresAt: number;
	/** What the page is to say as `PAGE_SECRET` from now on. */
	readonly secret: string;
}

/** Why a phone nobody signed in is refused, and what the page says when no reason came with the refusal. */
export const SIGN_IN_BY_CODE =
	"DevHub の QR コードを読み取ってサインインしてください。";

/**
 * The status of the one answer a page of another build is given, whatever it
 * asks: nothing of it was looked at. No other answer has it.
 */
export const ANOTHER_BUILD = 412;

/** The status of what is asked by nobody signed in; no other answer has it, so the page signs out by it alone. */
export const NOT_SIGNED_IN = 401;

/** The status of a call that names a stream which is not open: the page opens the next and asks again. */
export const NO_STREAM = 409;

/** The status of what no page of DevHub's asks (`askedAmiss`), and of a refusal in words. */
export const REFUSED = 400;

/** The first push of a stream: its id, which the calls that are the stream's own name (`CallAskWire.stream`). */
export const STREAM_OPENED = "stream";

/** The push that says the sign-in the stream was opened with has ended: the last of it. */
export const STREAM_SIGNED_OUT = "signed-out";

/** The push of what came of the conversations the page follows: a `ConversationEventBatch`. */
export const CONVERSATION_EVENTS = "conversation.events";

/** The push that says DevHub can no longer go on from what the page has of them: it attaches again. */
export const CONVERSATION_RESTARTED = "conversation.restarted";

/** How often DevHub says on a stream that it is alive. */
export const STREAM_HEARTBEAT_MS = 20_000;

/**
 * The push that says the stream is alive, and that everything DevHub had to
 * say before it has been sent.
 */
export const STREAM_ALIVE = "alive";
export interface StreamAliveWire {
	/** This run of DevHub: what the page holds is of the run it began with. */
	readonly run: string;
	/** The last thing the page asked with (`streamAlive`), said back: what was heard is not older than the question. */
	readonly answers?: string;
}

/**
 * On the stream's address (`EVENTS_AT`): the versions of the states the
 * page has, with commas between them.
 */
export const STREAM_HAS = "has";

const FRAME_STARTS = "data: ";
const FRAME_ENDS = "\n\n";

/**
 * What the stream says, as it is written there: one `data:` line and an
 * empty one. Its channel, what is said, already JSON, and of a state which
 * it is. JSON has no line break of its own, so none ends a frame early.
 */
export function streamFrame(
	channel: string,
	payloadJson: string,
	version?: string,
): string {
	const which =
		version === undefined ? "" : `"version":${JSON.stringify(version)},`;
	return `${FRAME_STARTS}{"channel":${JSON.stringify(channel)},${which}"payload":${payloadJson}}${FRAME_ENDS}`;
}

/** What the frames whole in `text` say, each as JSON, and what is left of it: a frame still coming. */
export function readStreamFrames(text: string): {
	readonly said: readonly string[];
	readonly rest: string;
} {
	const frames = text.split(FRAME_ENDS);
	const rest = frames.pop() ?? "";
	return {
		said: frames
			.filter((frame) => frame.startsWith(FRAME_STARTS))
			.map((frame) => frame.slice(FRAME_STARTS.length)),
		rest,
	};
}

/**
 * The push that says something the stream had to say could not be made:
 * `{ error }`, an `AppErrorWire`, as of a call that failed.
 */
export const STREAM_FAILED = "failed";

/**
 * How long DevHub works on a call before it says it is still at it. Until
 * then the call has one of the few connections a browser opens to one
 * address, and what else the page asks may be waiting for it.
 */
export const CALL_HELD_MS = 5_000;

/** How long the page may ask again for what became of a call. */
export const CALL_KEPT_MS = 10 * 60_000;

/** The slowest network a call's body is waited for on, in bytes a second: 1 Mbit/s. */
const SLOWEST_UPLOAD = 128 * 1024;

/** How long `bytes` of a call may take to be sent and answered. */
export function callLimitMs(bytes: number): number {
	return CALL_HELD_MS + 10_000 + Math.ceil((bytes / SLOWEST_UPLOAD) * 1000);
}

/**
 * What `CALL_AT` is asked: a call, by its channel (`ipc/phone.ts`), under an id the page made for it. With
 * the id alone it asks what became of that call; one already asked for is
 * the same call, however often it is asked, and runs once.
 */
export interface CallAskWire {
	readonly id: string;
	readonly call?: string;
	readonly args?: readonly unknown[];
	/** The page's stream, for a call that is the stream's own. */
	readonly stream?: string;
}

/**
 * What it answers: the call's value, or where the call stands; `asks`: what
 * the page is to ask the person first (`main/shell/phoneAsks.ts`). A refusal is
 * not one of these: it is `{ error }`, an `AppErrorWire`, with its status.
 */
export type CallAnswerWire =
	| { readonly value: unknown; readonly asks?: readonly PhoneAsk[] }
	| {
			/**
			 * `nothing`: done, and its value is `undefined`, which JSON does not
			 * have. `working`: ask again by its id. `never-arrived`: DevHub has no such
			 * call, so nothing was done. `forgotten`: it was done, and its answer
			 * is no longer kept.
			 */
			readonly state: "nothing" | "working" | "never-arrived" | "forgotten";
			readonly asks?: readonly PhoneAsk[];
	  };

/** What a page has of a conversation: all of it up to an event of the following it began. */
const conversationHeld = record({
	/** The following (`WebAttachmentWire.run`): its events are numbered without a gap. */
	run: text,
	/** The last event it has. */
	revision: whole,
});
export type ConversationHeldWire = Taken<typeof conversationHeld>;

/** How a page asks for a conversation (`conversation.attach`, after the Agent). */
const conversationAsk = record({
	/** What it has, when only the rest is wanted. */
	held: optional(conversationHeld),
	/** The entry the pane opens on when that is not the end: what is sent first holds it. */
	opensAt: optional(text),
});
export type ConversationAskWire = Taken<typeof conversationAsk>;

/** What it is answered with; every event after it comes on the page's stream. */
export type WebAttachmentWire =
	/** DevHub goes on from what the page has: the events it missed, in order. */
	| { readonly kind: "rest"; readonly events: ConversationEventBatch }
	/**
	 * The conversation anew: the page has none of it, or DevHub cannot go on
	 * from what it has.
	 */
	| {
			readonly kind: "anew";
			readonly run: string;
			readonly revision: number;
			/** Its entries are the last ones, when there are `earlier` ones. */
			readonly transcript: Transcript;
			readonly draft: string;
			readonly earlier?: EarlierWire;
	  };

/** The entries before the ones an `anew` answer brought, as of the same event: in parts, for `PHONE_PAGE_CALLS.earlier`. */
export interface EarlierWire {
	readonly id: string;
	/** How many there are: they are numbered from 0, in the order of the conversation. */
	readonly parts: number;
}

/**
 * What the phone's page asks of its own stream, which each names: what the
 * stream follows for the page and holds for the person goes with it, so the
 * page asks the next one again. Any of them may be asked again on the same.
 */
export const PHONE_STREAM_CALLS = family(
	"phoneStream",
	{
		/** Follow an Agent's conversation: what the page lacks of it, and every event after that on the stream. */
		attach: call<
			(agentId: string, lacks: ConversationAskWire) => WebAttachmentWire,
			[AgentId, ConversationAskWire]
		>({
			heard: takes(["agentId", agent], ["lacks", conversationAsk]),
			phone: "reads",
		}),
		/** Follow it no more. */
		detach: call<(agentId: string) => void, [AgentId]>({
			heard: takes(["agentId", agent]),
			phone: "acts",
		}),
		/**
		 * Say `question` back on the stream (`StreamAliveWire`): only what comes
		 * that way shows that the way is whole.
		 */
		streamAlive: call<(question: string) => void>({
			// It is said back.
			heard: takes(["question", upTo(100)]),
			phone: "reads",
		}),
	},
	"stream",
);

/** What the phone's page asks in its own way, where the window's page asks in another. */
export const PHONE_PAGE_CALLS = family("phonePage", {
	/**
	 * A part of the conversation that `attach` did not send, its end having
	 * come first (`EarlierWire`). No stream's, so a line that breaks costs the
	 * page no more than the parts on their way. `null`: DevHub does not have
	 * them any more.
	 */
	earlier: call<
		(id: string, part: number) => readonly TranscriptEntry[] | null
	>({
		heard: takes(
			["id", text],
			["part", such(whole, (part) => part >= 0, "a whole number of 0 or more")],
		),
		phone: "reads",
	}),
	/** What Copy Link (or Copy Markdown Link) copies for a `devhub:` link: the phone puts it on its own clipboard. */
	devhubLinkText: call<(link: string, markdown: boolean) => string>({
		heard: takes(["link", text], ["markdown", flag]),
		phone: "reads",
	}),
	/**
	 * The workspace picker's search, all of one run at once: the window hears
	 * each thing as it is found (`onWorkspacePicker`), which a phone out of
	 * touch would miss for good. A newer one of a phone's ends the one before.
	 */
	findWorkspaces: call<(query: string) => readonly WorkspacePickerEvent[]>({
		heard: takes(["query", text]),
		phone: "reads",
	}),
	/**
	 * A press of the pages the phone shares, run as its command
	 * (`shell/window/runCommandLine.ts`): only the commands of
	 * `PHONE_COMMANDS` (`model/phoneCommands.ts`), each the act of a call the
	 * phone has, named alone (no words, no range, no `--help`). Every other
	 * line is refused, saying so, before anything is read or run. Settles
	 * with `null` once the command has run.
	 */
	runCommandLine: call<(line: string) => LineAnswer | null>({
		heard: takes(["line", text]),
		phone: "acts",
	}),
});

const TAG = "$bytes";

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	const step = 0x8000;
	for (let at = 0; at < bytes.length; at += step)
		binary += String.fromCharCode(...bytes.subarray(at, at + step));
	return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
	const binary = atob(text);
	const bytes = new Uint8Array(binary.length);
	for (let at = 0; at < binary.length; at += 1)
		bytes[at] = binary.charCodeAt(at);
	return bytes;
}

/** `value` as the wire's JSON, its bytes as base64. */
export function wireStringify(value: unknown): string {
	return JSON.stringify(value, function (this: unknown, key: string, each) {
		// A Node `Buffer` has made itself `{ type, data }` by now (`toJSON`):
		// the holder still has the bytes.
		const original = (this as Record<string, unknown>)[key];
		return original instanceof Uint8Array
			? { [TAG]: toBase64(original) }
			: (each as unknown);
	});
}

/** The wire's JSON read back, its bytes `Uint8Array`s again. */
export function wireParse(text: string): unknown {
	return JSON.parse(text, (_key, each: unknown) => {
		if (
			typeof each === "object" &&
			each !== null &&
			Object.keys(each).length === 1 &&
			typeof (each as Record<string, unknown>)[TAG] === "string"
		)
			return fromBase64((each as Record<string, string>)[TAG] as string);
		return each;
	});
}
