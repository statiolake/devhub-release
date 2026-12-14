/**
 * What main, the pty host and the pages say to each other (`client.ts`,
 * `host.ts`, `preload/terminal.ts`).
 *
 * Main asks the host to start and stop control clients and hands it each
 * page's port; the host says when a client has started, could not start, or
 * has ended. A page and the host talk over the page's port: the client's news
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

/** One client to start: its identity, its page, and what to run. */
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
	/** The tmux control client (`control/controlClient.ts`), run on pipes. */
	readonly launch: PtyLaunch;
	/** What its popups are opened as (`control/popup.ts`), in a pty. */
	readonly popupLaunch?: PtyLaunch;
	/**
	 * A view of one PTY (`ptyView.ts`) rather than a tmux control client:
	 * `launch` is then the machine's stream (`pty/tmux/machineStream.ts`),
	 * one per `stream` key, shared by every view of that machine's PTYs.
	 */
	readonly pty?: PtyViewSpec;
	/**
	 * The client's place in the pool (`host.ts`): one client per session,
	 * kept whatever is on screen and handed to whichever page shows it.
	 * Absent: the page's own client, ended with it.
	 */
	readonly pool?: string;
}

/** Which PTY a view shows, and the machine stream it is read from. */
export interface PtyViewSpec {
	readonly id: string;
	readonly stream: string;
}

/** A pooled client with no page yet: started so that it is there. */
export interface WarmSpec {
	readonly pool: string;
	readonly surfaceKey: string;
	readonly size: TerminalSize;
	readonly launch: PtyLaunch;
	readonly popupLaunch?: PtyLaunch;
	readonly pty?: PtyViewSpec;
}

export type ToPtyHost =
	/** The host's key trace (`keyTrace.ts`), answered with `key-trace`. */
	| { readonly type: "key-trace"; readonly rid: number }
	/** A page's port, transferred with this message; `viewLabel` owns what it opens. */
	| { readonly type: "page"; readonly page: number; readonly viewLabel: string }
	| { readonly type: "page-gone"; readonly page: number }
	| { readonly type: "open"; readonly rid: number; readonly spec: OpenSpec }
	/** Start the pooled client if there is none; answered `opened`/`open-failed`. */
	| { readonly type: "warm"; readonly rid: number; readonly spec: WarmSpec }
	/** End the pooled client: its session is going, or nothing wants it. */
	| { readonly type: "cool"; readonly pool: string }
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
	  };

/** What main hears of a machine's PTYs: an ending, a title, a bell. */
export type MachinePtyEvent = Extract<
	PtyEvent,
	{ readonly kind: "exited" | "changed" | "bell" }
>;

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
	  }
	/** A pooled client ended (its session did, or it was cooled). */
	| {
			readonly type: "pool-ended";
			readonly pool: string;
			readonly surfaceKey: string;
			readonly reason: ExitReason;
	  };

export type PageToPtyHost = {
	/** A `ControlRequest`, for a control client. */
	readonly type: "control";
	readonly rid: number;
	/** The request as the page sent it; validated by the host. */
	readonly request: unknown;
};

export type PtyHostToPage =
	| {
			/** A control client's news for the page that drew it. */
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
