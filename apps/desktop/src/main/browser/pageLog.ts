/**
 * What one tab's page logged and fetched since its document came, for the
 * Agent whose driver follows it (`browser console-messages`,
 * `network-requests`), and the client that driver's verbs go through.
 */

import type { MuxClient } from "./debuggerMux.js";
import { thrownWords, type ExceptionDetails } from "./pageThrown.js";
import type { BrowserTab } from "./types.js";
import { setCapped } from "../../model/setCapped.js";

/** The frame of a `Page.frameNavigated`, as Chromium tells of it: the main one has no `parentId`. */
export interface NavigatedFrame {
	readonly parentId?: string;
	readonly loaderId?: string;
	readonly url?: string;
	readonly securityOrigin?: string;
}

/** Whether a frame is its page's own document, not one in it. */
export function isMainFrame(frame: NavigatedFrame | undefined): boolean {
	return frame?.parentId === undefined;
}

export class PageLog {
	readonly console: string[] = [];
	readonly network = new Map<
		string,
		{ method: string; url: string; status?: number }
	>();
	/**
	 * The documents its main frame has come to since the last `navigate`, by
	 * the `loaderId` that `Page.navigate` answers with: it may answer before
	 * the page is there.
	 */
	readonly arrived = new Set<string>();
	readonly client: MuxClient;
	private following: Promise<unknown> | undefined;

	/** `gate` says why the Agent may not act, or nothing (`DebuggerMux.open`). */
	constructor(tab: BrowserTab, gate: () => string | undefined) {
		this.client = tab.mux.open(
			(method, params, sessionId) => {
				this.hear(method, params, sessionId);
			},
			{ gate },
		);
	}

	/** Turned on once: whoever asks while it is under way waits for the same. */
	follow(): Promise<unknown> {
		return (this.following ??= Promise.all([
			this.client.send("Runtime.enable"),
			this.client.send("Network.enable"),
			this.client.send("Page.enable"),
			// A page that asks whether it has the focus is told it has: a
			// driven tab is rarely the window's focused one.
			this.client.send("Emulation.setFocusEmulationEnabled", { enabled: true }),
		]));
	}

	private hear(
		method: string,
		params: Record<string, unknown>,
		cdpSession: string | undefined,
	): void {
		if (method === "Runtime.consoleAPICalled") {
			const args =
				(params["args"] as
					| { value?: unknown; description?: string }[]
					| undefined) ?? [];
			this.console.push(
				`[${String(params["type"])}] ${args.map((arg) => (arg.value !== undefined ? String(arg.value) : (arg.description ?? ""))).join(" ")}`,
			);
		} else if (method === "Runtime.exceptionThrown") {
			const details = params["exceptionDetails"] as
				| ExceptionDetails
				| undefined;
			this.console.push(`[error] ${thrownWords(details, "exception")}`);
		} else if (method === "Network.requestWillBeSent") {
			const request = params["request"] as { method: string; url: string };
			setCapped(
				this.network,
				String(params["requestId"]),
				{
					method: request.method,
					url: request.url,
				},
				500,
			);
		} else if (method === "Network.responseReceived") {
			const one = this.network.get(String(params["requestId"]));
			const response = params["response"] as { status: number };
			if (one !== undefined) one.status = response.status;
		} else if (method === "Page.frameNavigated") {
			const frame = params["frame"] as NavigatedFrame;
			if (isMainFrame(frame)) {
				this.console.length = 0;
				this.network.clear();
				// A frame's own session (another site's) is not the page's.
				if (cdpSession === undefined && frame.loaderId !== undefined)
					this.arrived.add(frame.loaderId);
			}
		}
		if (this.console.length > 500) this.console.splice(0, 100);
	}
}
