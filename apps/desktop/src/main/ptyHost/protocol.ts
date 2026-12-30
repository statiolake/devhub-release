/**
 * What main, the pty host and the pages say to each other (`client.ts`,
 * `host.ts`, `preload/terminal.ts`): main over the process's port, a page over
 * its own.
 */

import { isOneOf } from "../../model/oneOf.js";
import { type PtyId } from "../../model/ids.js";
import { type HostedOpen } from "../terminal/attachments.js";
import type { TerminalResult, AttachmentId } from "../../ipc/terminal.js";
import type { OwnSshNews } from "../terminal/ownSsh.js";
import type { PtyLaunch } from "../terminal/pty.js";
import type { KeyTraceEntry } from "../../model/keyTrace.js";
import type { ControlToPage, ViewEnd } from "../../ipc/terminalControl.js";
import type { PtyEvent } from "../pty/ptyServer.js";

export interface ViewOpenSpec extends Omit<HostedOpen, "route"> {
	/** As `page` gave it. */
	readonly page: number;
	/** What its news is sent under. */
	readonly channelId: string;
}

/** `stream`: the key of its machine's. */
export interface PtyViewSpec {
	readonly id: PtyId;
	readonly stream: string;
}

export type ToPtyHost =
	/** Answered with `key-trace`. */
	| { readonly type: "key-trace"; readonly rid: number }
	/** The port is transferred with it; `viewLabel` owns what it opens. */
	| { readonly type: "page"; readonly page: number; readonly viewLabel: string }
	| { readonly type: "page-gone"; readonly page: number }
	| { readonly type: "open"; readonly rid: number; readonly spec: ViewOpenSpec }
	| { readonly type: "stop"; readonly id: AttachmentId }
	/**
	 * Keep a machine's PTY stream open for main and tell it what the PTYs do
	 * (`pty-event`): main's layout takes a pane out the moment its program ends.
	 * `machine-ended` once the stream ends.
	 */
	| {
			readonly type: "watch-machine";
			readonly stream: string;
			readonly launch: PtyLaunch;
	  }
	/**
	 * Every set there is now (`broadcastReceivers`), in place of those said
	 * before.
	 */
	| { readonly type: "broadcast"; readonly sets: readonly BroadcastSet[] };

/**
 * The terminals of one tab that broadcasts, on its machine's one stream
 * (`docs/terminal-mode.md`, "Broadcast").
 */
export interface BroadcastSet {
	readonly stream: string;
	readonly ids: readonly PtyId[];
}

/**
 * What main hears of a machine's PTYs, and once that the stream is up
 * (`watching`): from then on nothing changes on them without a word here.
 */
export type MachinePtyEvent = ToldPtyEvent | { readonly kind: "watching" };

const TOLD_EVENTS = [
	"exited",
	"changed",
	"bell",
	"wrote",
	"placed",
] as const satisfies readonly PtyEvent["kind"][];
type ToldPtyEvent = Extract<
	PtyEvent,
	{ readonly kind: (typeof TOLD_EVENTS)[number] }
>;

export function isToldEvent(event: PtyEvent): event is ToldPtyEvent {
	return isOneOf(TOLD_EVENTS, event.kind);
}

export type FromPtyHost =
	| {
			readonly type: "key-trace";
			readonly rid: number;
			readonly entries: readonly KeyTraceEntry[];
	  }
	| { readonly type: "opened"; readonly rid: number }
	/** A page has drawn a terminal: said once, at the host's first. */
	| { readonly type: "drawn" }
	| {
			readonly type: "open-failed";
			readonly rid: number;
			readonly message: string;
	  }
	| {
			readonly type: "ended";
			readonly id: AttachmentId;
			readonly reason: ViewEnd;
	  }
	| {
			readonly type: "pty-event";
			readonly stream: string;
			readonly event: MachinePtyEvent;
	  }
	/**
	 * A line of a configuration its tmux refused, in tmux's words (it may hold a
	 * path), of any machine's stream, watched or not.
	 */
	| {
			readonly type: "config-refused";
			readonly stream: string;
			readonly line: string;
	  }
	/** A watched machine's: watch it again to hear more. */
	| {
			readonly type: "machine-ended";
			readonly stream: string;
			readonly reason: string;
	  }
	| OwnSshNews;

export type PageToPtyHost = {
	readonly type: "control";
	readonly rid: number;
	/** A `ControlRequest` as the page sent it: the host validates it. */
	readonly request: unknown;
};

export type PtyHostToPage =
	| {
			readonly type: "control";
			readonly channelId: string;
			readonly attachmentId: AttachmentId;
			/** Nothing follows it on this channel. */
			readonly last: boolean;
			readonly message: ControlToPage;
	  }
	| {
			readonly type: "reply";
			readonly rid: number;
			readonly result: TerminalResult<void>;
	  };
