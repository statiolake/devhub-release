/**
 * What main, the pty host and the pages say to each other (`client.ts`,
 * `host.ts`, `preload/terminal.ts`).
 *
 * Main asks the host to start and stop views of PTYs and hands it each
 * page's port; the host says when a view has started, could not start, or
 * has ended. A page and the host talk over the page's port: the view's news
 * one way, the page's requests the other, each answered with a
 * `TerminalResult`.
 */

import type {
	ExitReason,
	TerminalResult,
	TerminalSize,
} from "../../ipc/terminal.js";
import type { PtyLaunch } from "../terminal/pty.js";
import type { KeyTraceEntry } from "../../model/keyTrace.js";
import type { ControlToPage } from "../../ipc/terminalControl.js";
import type { PtyEvent } from "../pty/ptyServer.js";

/** One view to start: its identity, its page, and the PTY it shows. */
export interface OpenSpec {
	readonly id: string;
	readonly surfaceKey: string;
	readonly viewLabel: string;
	readonly targetGeneration: number;
	readonly size: TerminalSize;
	/** The page's number, as `page` gave it. */
	readonly page: number;
	/** The page's channel id for this surface: what its news is sent under. */
	readonly channelId: string;
	/**
	 * The machine's stream (`pty/tmux/machineStream.ts`), run on pipes if
	 * it is not running: one per `pty.stream` key, shared by every view of
	 * that machine's PTYs.
	 */
	readonly launch: PtyLaunch;
	/** The PTY the view (`ptyView.ts`) shows. */
	readonly pty: PtyViewSpec;
	/**
	 * The view's place in the pool (`host.ts`): one view per PTY, kept
	 * whatever is on screen and handed to whichever page shows it.
	 */
	readonly pool: string;
}

/** Which PTY a view shows, and the machine stream it is read from. */
export interface PtyViewSpec {
	readonly id: string;
	readonly stream: string;
}

export type ToPtyHost =
	/** The host's key trace (`keyTrace.ts`), answered with `key-trace`. */
	| { readonly type: "key-trace"; readonly rid: number }
	/** A page's port, transferred with this message; `viewLabel` owns what it opens. */
	| { readonly type: "page"; readonly page: number; readonly viewLabel: string }
	| { readonly type: "page-gone"; readonly page: number }
	| { readonly type: "open"; readonly rid: number; readonly spec: OpenSpec }
	| {
			readonly type: "stop";
			readonly id: string;
			readonly reason: ExitReason;
	  }
	/**
	 * Keep a machine's PTY stream open for main and tell it what the PTYs
	 * do (`pty-event`): main's layout takes a pane out the moment its
	 * program ends. Answered `machine-ended` when the stream ends.
	 */
	| {
			readonly type: "watch-machine";
			readonly stream: string;
			readonly launch: PtyLaunch;
	  }
	/**
	 * Every set of PTYs that receive each other's typing now (a tab that
	 * broadcasts, `model/layoutTree.ts` `broadcastReceivers`): the whole
	 * of it each time, replacing what was said before.
	 */
	| { readonly type: "broadcast"; readonly sets: readonly BroadcastSet[] };

/** PTYs that receive what the person types in any one of them. */
export type BroadcastSet = readonly PtyViewSpec[];

/**
 * What main hears of a machine's PTYs: an ending, a title, a bell, that one
 * wrote or was added — and, once, that the stream is up (`watching`): from
 * then on nothing changes on the machine's PTYs without a word here.
 */
export type MachinePtyEvent =
	| Extract<
			PtyEvent,
			{ readonly kind: "exited" | "changed" | "bell" | "wrote" | "placed" }
	  >
	| { readonly kind: "watching" };

export type FromPtyHost =
	| {
			readonly type: "key-trace";
			readonly rid: number;
			readonly entries: readonly KeyTraceEntry[];
	  }
	| { readonly type: "opened"; readonly rid: number }
	| {
			readonly type: "open-failed";
			readonly rid: number;
			readonly message: string;
	  }
	| {
			readonly type: "ended";
			readonly id: string;
			readonly reason: ExitReason;
	  }
	| {
			readonly type: "pty-event";
			readonly stream: string;
			readonly event: MachinePtyEvent;
	  }
	/** A watched machine's stream ended: watch it again to hear more. */
	| {
			readonly type: "machine-ended";
			readonly stream: string;
			readonly reason: string;
	  };

export type PageToPtyHost = {
	/** A `ControlRequest`, for a view. */
	readonly type: "control";
	readonly rid: number;
	/** The request as the page sent it; validated by the host. */
	readonly request: unknown;
};

export type PtyHostToPage =
	| {
			/** A view's news for the page that draws it. */
			readonly type: "control";
			readonly channelId: string;
			readonly attachmentId: string;
			/** Its end: nothing follows it on this channel. */
			readonly last: boolean;
			readonly message: ControlToPage;
	  }
	| {
			readonly type: "reply";
			readonly rid: number;
			readonly result: TerminalResult<void>;
	  };
