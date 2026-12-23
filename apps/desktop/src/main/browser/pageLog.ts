/**
 * What one tab's page logged and fetched since its document came, for the
 * Agent whose driver follows it (`browser console-messages`,
 * `network-requests`), and the client that driver's verbs go through.
 */

import type { MuxClient } from "./debuggerMux.js";
import type { BrowserTab } from "./types.js";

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

	/** `gate` says why the Agent may not act, or nothing (`DebuggerMux.open`). */
	constructor(tab: BrowserTab, gate: () => string | undefined) {
		this.client = tab.mux.open(
			(method, params, sessionId) => {
				this.hear(method, params, sessionId);
			},
			{ gate },
		);
	}

	/** Turn on what is followed. */
	async follow(): Promise<void> {
		await Promise.all([
			this.client.send("Runtime.enable"),
			this.client.send("Network.enable"),
			this.client.send("Page.enable"),
			// A page that asks whether it has the focus is told it has: a
			// driven tab is rarely the window's focused one.
			this.client.send("Emulation.setFocusEmulationEnabled", { enabled: true }),
		]);
	}

	private hear(
		method: string,
		params: Record<string, unknown>,
		sessionId: string | undefined,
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
				| { text?: string; exception?: { description?: string } }
				| undefined;
			this.console.push(
				`[error] ${details?.exception?.description ?? details?.text ?? "exception"}`,
			);
		} else if (method === "Network.requestWillBeSent") {
			const request = params["request"] as { method: string; url: string };
			this.network.set(String(params["requestId"]), {
				method: request.method,
				url: request.url,
			});
		} else if (method === "Network.responseReceived") {
			const one = this.network.get(String(params["requestId"]));
			const response = params["response"] as { status: number };
			if (one !== undefined) one.status = response.status;
		} else if (method === "Page.frameNavigated") {
			const frame = params["frame"] as {
				parentId?: string;
				loaderId?: string;
			};
			if (frame.parentId === undefined) {
				this.console.length = 0;
				this.network.clear();
				// A frame's own session (another site's) is not the page's.
				if (sessionId === undefined && frame.loaderId !== undefined)
					this.arrived.add(frame.loaderId);
			}
		}
		if (this.console.length > 500) this.console.splice(0, 100);
		if (this.network.size > 500) {
			const first = this.network.keys().next().value;
			if (first !== undefined) this.network.delete(first);
		}
	}
}
