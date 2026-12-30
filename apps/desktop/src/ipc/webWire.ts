/**
 * The phone's wire: what the page and the web server must agree on
 * (`docs/web-ui.md`, "How the page reaches DevHub", "When the phone is out of
 * touch" and "When DevHub is another build").
 *
 * JSON has no bytes, so a `Uint8Array` travels as `{ "$bytes": "<base64>" }`
 * both ways.
 */

import { isRecord } from "../model/record.js";
import type { PhoneAsk } from "./modals.js";
import type { WorkspacePickerEvent } from "./workspaceOpening.js";
import { fromBase64, toBase64 } from "../model/base64.js";
import type { LineAnswer } from "../model/commandLine.js";
import type { TranscriptEntry } from "../model/conversation.js";
import type { AgentId } from "../model/ids.js";
import { call, family } from "./calls.js";
import type {
	ConversationEventBatch,
	ConversationAttachment,
} from "./conversation.js";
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

export const SCAN_ANOTHER_CODE =
	"DevHub で新しい QR コードを読み取ってください。";

/** Where the page asks each thing of DevHub: everything under `API`, which a browser never keeps. */
export const API = "/api";
export const SIGN_IN_AT = `${API}/signin`;
/** What the QR code's address says before its one-time code, in the fragment, which no request carries. */
export const SIGN_IN_FRAGMENT = "#signin=";
export const SIGN_OUT_AT = `${API}/signout`;
export const SESSION_AT = `${API}/session`;
export const EVENTS_AT = `${API}/events`;
export const CALL_AT = `${API}/call`;

/**
 * On the address of everything the page asks, the stream included: the build
 * the page is of. The page has it from DevHub, in a `<meta>` of this name
 * (`main/web/pageBuild.ts`).
 */
export const PAGE_BUILD = "build";

/**
 * The header that carries what `web/pageSecret.ts` keeps, on everything the page
 * asks, the stream included.
 */
export const PAGE_SECRET = "x-devhub-page";

export interface SignedInWire {
	readonly expiresAt: number;
	/** To say as `PAGE_SECRET` from now on. */
	readonly secret: string;
}

/** What a phone nobody signed in is told. */
export const SIGN_IN_BY_CODE =
	"DevHub の QR コードを読み取ってサインインしてください。";

/**
 * The status of the one answer a page of another build is given, whatever it
 * asks: nothing of it was looked at. No other answer has it.
 */
export const ANOTHER_BUILD = 412;

/**
 * Asked by nobody signed in; no other answer has it, so the page signs out by
 * it alone.
 */
export const NOT_SIGNED_IN = 401;

export const NO_STREAM = 409;

/** To what no page of DevHub's asks (`askedAmiss`), and with a refusal in words. */
export const REFUSED = 400;

/** The first push of a stream: its id (`CallAskWire.stream`). */
export const STREAM_OPENED = "stream";

/** The last push: the sign-in the stream was opened with has ended. */
export const STREAM_SIGNED_OUT = "signed-out";

/** A `ConversationEventBatch`, of the conversations the page follows. */
export const CONVERSATION_EVENTS = "conversation.events";

/** DevHub can no longer go on from what the page has of them: it attaches again. */
export const CONVERSATION_RESTARTED = "conversation.restarted";

/** How often DevHub says `STREAM_ALIVE`. */
export const STREAM_HEARTBEAT_MS = 20_000;

/** Everything DevHub had to say before it has been sent. */
export const STREAM_ALIVE = "alive";
export interface StreamAliveWire {
	/** This run of DevHub: what the page holds is of the run it began with. */
	readonly run: string;
	/** The page's last `streamAlive` question. */
	readonly answers?: string;
}

/** On `EVENTS_AT`: the versions of the states the page has. */
export const STREAM_HAS = "has";

export function versionsSaid(versions: readonly string[]): string {
	return versions.join(",");
}

export function versionsHeard(said: string | null): readonly string[] {
	return said?.split(",") ?? [];
}

const FRAME_STARTS = "data: ";
const FRAME_ENDS = "\n\n";

/**
 * One `data:` line and an empty one; `version` is a state's. JSON has no line
 * break of its own, so none ends a frame early.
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

/**
 * Of the frames whole in `text`, each one's JSON; `rest` is a frame still
 * coming.
 */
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
 * Something the stream had to say could not be made: `{ error }`, an
 * `AppError`.
 */
export const STREAM_FAILED = "failed";

/**
 * How long DevHub works on a call before it says it is still at it. Until then
 * the call has one of the few connections a browser opens to one address, and
 * what else the page asks may be waiting for it.
 */
export const CALL_HELD_MS = 5_000;

/** How long the page may ask again for what became of a call. */
export const CALL_KEPT_MS = 10 * 60_000;

/**
 * In bytes a second (1 Mbit/s): the slowest network a call's body is waited for
 * on.
 */
const SLOWEST_UPLOAD = 128 * 1024;

export function callLimitMs(bytes: number): number {
	return CALL_HELD_MS + 10_000 + Math.ceil((bytes / SLOWEST_UPLOAD) * 1000);
}

/**
 * A call, by its channel (`ipc/phone.ts`), under an id the page made for it.
 * With the id alone it asks what became of that call; one asked again is the
 * same call, and runs once.
 */
export interface CallAskWire {
	readonly id: string;
	readonly call?: string;
	readonly args?: readonly unknown[];
	/** The page's stream, for a call that is the stream's own. */
	readonly stream?: string;
}

/**
 * `asks`: what the page is to ask the person first (`main/shell/phoneAsks.ts`).
 * A refusal is not one of these: it is `{ error }`, an `AppError`, with its
 * status.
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

/** What a page has of a conversation. */
const conversationHeld = record({
	/**
	 * Which following (`WebAttachmentWire`): its events are numbered without a
	 * gap.
	 */
	run: text,
	/** The last event it has. */
	revision: whole,
});
export type ConversationHeldWire = Taken<typeof conversationHeld>;

/** What `attach` is told beside the Agent. */
const conversationAsk = record({
	held: optional(conversationHeld),
	/**
	 * The entry the pane opens on when that is not the end: what is sent first
	 * holds it.
	 */
	opensAt: optional(text),
});
export type ConversationAskWire = Taken<typeof conversationAsk>;

export type WebAttachmentWire =
	/** The events the page missed, in order. */
	| { readonly kind: "rest"; readonly events: ConversationEventBatch }
	/** The page has none of it, or DevHub cannot go on from what it has. */
	| ({
			readonly kind: "anew";
			/** Absent when its transcript is the whole conversation. */
			readonly earlier?: EarlierWire;
	  } & ConversationHeldWire &
			Omit<ConversationAttachment, "partial">);

/**
 * The entries before an `anew` answer's transcript, as of the same event
 * (`PHONE_PAGE_CALLS.earlier`).
 */
export interface EarlierWire {
	readonly id: string;
	/** Numbered from 0, in the order of the conversation. */
	readonly parts: number;
}

/**
 * What the page asks of its own stream. What the stream follows for the page
 * and holds for the person goes with it, so the page asks the next one again.
 * Any of them may be asked again on the same.
 */
export const PHONE_STREAM_CALLS = family(
	"phoneStream",
	{
		/**
		 * What the page lacks of an Agent's conversation; every event after that
		 * comes on the stream.
		 */
		attach: call<
			(agentId: AgentId, lacks: ConversationAskWire) => WebAttachmentWire
		>({
			heard: takes(["agentId", agent], ["lacks", conversationAsk]),
			phone: "reads",
		}),
		detach: call<(agentId: AgentId) => void>({
			heard: takes(["agentId", agent]),
			phone: "acts",
		}),
		/**
		 * Say `question` back on the stream (`StreamAliveWire.answers`): only what
		 * comes that way shows that the way is whole.
		 */
		streamAlive: call<(question: string) => void>({
			heard: takes(["question", upTo(100)]),
			phone: "reads",
		}),
	},
	"stream",
);

/** What the phone's page asks in its own way. */
export const PHONE_PAGE_CALLS = family("phonePage", {
	/**
	 * A part of `EarlierWire`. No stream's, so a line that breaks costs the page
	 * no more than the parts on their way. `null`: DevHub does not have them any
	 * more.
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
	/**
	 * What Copy Link (or Copy Markdown Link) copies for a `devhub:` link: the
	 * phone puts it on its own clipboard.
	 */
	devhubLinkText: call<(link: string, markdown: boolean) => string>({
		heard: takes(["link", text], ["markdown", flag]),
		phone: "reads",
	}),
	/**
	 * The workspace picker's search, all of one run at once: the window hears each
	 * thing as it is found (`onWorkspacePicker`), which a phone out of touch would
	 * miss for good. A newer one of a phone's ends the one before.
	 */
	findWorkspaces: call<(query: string) => readonly WorkspacePickerEvent[]>({
		heard: takes(["query", text]),
		phone: "reads",
	}),
	/**
	 * Only the commands of `PHONE_COMMANDS` (`model/phoneCommands.ts`), named
	 * alone (`docs/web-ui.md`, "What a phone may do"). `null` once the command has
	 * run.
	 */
	runCommandLine: call<(line: string) => LineAnswer | null>({
		heard: takes(["line", text]),
		phone: "acts",
	}),
});

const TAG = "$bytes";

/** Bytes as base64 (above). */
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

export function wireParse(text: string): unknown {
	return JSON.parse(text, (_key, each: unknown) => {
		if (
			isRecord(each) &&
			Object.keys(each).length === 1 &&
			typeof (each as Record<string, unknown>)[TAG] === "string"
		)
			return fromBase64((each as Record<string, string>)[TAG] as string);
		return each;
	});
}

export const PAGE_OF_ANOTHER_BUILD =
	"このページは、今動いている DevHub と版が違います。";
