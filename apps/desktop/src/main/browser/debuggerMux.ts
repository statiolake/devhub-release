/**
 * One page's `webContents.debugger`, shared by everyone who drives it.
 *
 * Chromium allows one debugger client per web contents — a second
 * `attach` is refused ("Debugger is already attached to the target"), measured
 * on this Electron — while the commands of one attachment run concurrently
 * and answer each their own promise. So DevHub attaches once, and the CLI's
 * driver and every CDP connection are clients of this one attachment: each
 * sends through it and hears every event it raises.
 *
 * Every command an Agent names passes `pageMethodAllowed` here, the one
 * place both roads go through, so neither can reach past its page
 * (`policy.ts`). A navigation is held to the web as well: `Page.navigate`
 * and a new tab's URL must be `http(s)` or `about:blank`.
 *
 * `Runtime.enable` is the one command whose answer depends on who asked
 * first: Chromium reports the page's execution contexts to the attachment
 * when it is enabled, and an attachment already enabled hears nothing new.
 * A client that enables it later — Playwright connecting after the CLI's
 * driver — would never learn the page's main world, and wait for it for
 * ever. So the mux keeps the contexts it has heard of and tells them to
 * each later client that enables Runtime; and it never forwards
 * `Runtime.disable`, which would take Runtime from the others too.
 *
 * And it holds every client to the page's own JavaScript worlds
 * (`worlds.ts`): a command naming Electron's isolated world — where
 * Electron's bundle and the tab's preload have `ipcRenderer` — or the world
 * the preload borrows `prompt` from, by context, object, call frame, script
 * or name is refused, and that world's contexts, scripts and pauses are
 * never told. A command that names a context makes the mux enable Runtime
 * first, so it is judged against contexts it has heard of, never a guess.
 */

import {
	deliverToGuest,
	type GuestPage,
	GUEST_METHODS,
} from "./guestCommands.js";
import {
	agentNavigable,
	notNavigableMessage,
	pageMethodAllowed,
	PolicyRefusal,
} from "./policy.js";
import { DocumentGuard } from "./documentGuard.js";
import { PagePress, touchRefusal } from "./pagePress.js";
import { PageWorlds } from "./worlds.js";

export type DebuggerEventListener = (
	method: string,
	params: Record<string, unknown>,
	sessionId: string | undefined,
) => void;

/** What the mux needs of a web contents: its debugger, and whether it is gone. */
export interface DebuggerTarget {
	readonly debugger: {
		attach(protocolVersion?: string): void;
		detach(): void;
		isAttached(): boolean;
		sendCommand(
			method: string,
			params?: unknown,
			sessionId?: string,
		): Promise<unknown>;
		on(
			event: "message",
			listener: (
				event: unknown,
				method: string,
				params: Record<string, unknown>,
				sessionId: string,
			) => void,
		): unknown;
		on(
			event: "detach",
			listener: (event: unknown, reason: string) => void,
		): unknown;
	};
	isDestroyed(): boolean;
}

/** The browser is switched off for Agents: said to the Agent as is. */
export class GateClosed extends Error {}

export interface MuxClient {
	/** Send one command, held to the policy. Rejects with `PolicyRefusal` for one it refuses. */
	send(
		method: string,
		params?: Readonly<Record<string, unknown>>,
		sessionId?: string,
	): Promise<unknown>;
	/** Stop hearing this page. The attachment ends with the last client. */
	close(): void;
}

/** Whether a command is one that refuses on its parameters rather than its name. */
export function refuseOnParameters(
	method: string,
	params: Readonly<Record<string, unknown>>,
): string | undefined {
	if (method === "Page.navigate") {
		const url = params["url"];
		if (typeof url !== "string" || !agentNavigable(url)) {
			return `Page.navigate: ${notNavigableMessage(String(url))}`;
		}
	}
	return undefined;
}

/**
 * What `DebuggerMux.devhub` sends: the comments' commands, and the fill of a
 * login (`loginFill.ts`): finding and focusing its fields in DevHub's world,
 * inserting the value, and removing what an Agent left on the tab before a
 * document may be filled. Nothing else.
 */
export type DevHubMethod =
	| "DOM.enable"
	| "Overlay.enable"
	| "Overlay.disable"
	| "Overlay.setInspectMode"
	| "Overlay.hideHighlight"
	| "Page.getFrameTree"
	| "Page.createIsolatedWorld"
	| "DOM.resolveNode"
	| "Runtime.callFunctionOn"
	| "Runtime.releaseObject"
	| "Page.captureScreenshot"
	| "DOM.setFileInputFiles"
	| "DOM.describeNode"
	| "DOM.focus"
	| "Input.insertText"
	| "Page.removeScriptToEvaluateOnNewDocument"
	| "Fetch.disable";

/** A page's file chooser, held instead of a dialog while an Agent has the page. */
export interface FileChooserOpened {
	readonly backendNodeId: number;
	readonly sessionId?: string;
	readonly multiple: boolean;
}

/**
 * What hears an Agent's command before it goes (`DebuggerMux.onAgentCommand`):
 * nothing, or a promise the command waits for.
 */
export type AgentCommandListener = (
	method: string,
	params: Readonly<Record<string, unknown>>,
	sessionId: string | undefined,
) => Promise<void> | undefined;

export class DebuggerMux {
	private readonly target: DebuggerTarget;
	private readonly listeners = new Set<DebuggerEventListener>();
	private readonly commandListeners = new Set<AgentCommandListener>();
	private wired = false;
	/** Input commands an Agent has sent that have not answered yet. */
	private inputInFlight = 0;
	/** When the last Agent input answered, for the grace after it. */
	private lastInputAt = 0;
	/** Per session (`""` the page's own), whether Runtime is enabled on the attachment. */
	private readonly runtimeEnabled = new Set<string>();
	/** Per session, the execution contexts Chromium has reported and not destroyed. */
	private readonly contexts = new Map<
		string,
		Map<unknown, Record<string, unknown>>
	>();
	/** Which worlds an Agent may reach (`worlds.ts`). */
	private readonly worlds = new PageWorlds();
	/** An Agent's presses, pressed in the page (`pagePress.ts`). */
	private readonly press = new PagePress((method, params, sessionId) =>
		this.command(method, params, sessionId),
	);
	/** The commands sent and not yet answered, by how each is refused. */
	private readonly inFlight = new Set<(error: Error) => void>();
	/** Clients open now: each is an Agent's road to the page. */
	private clientCount = 0;
	/** Whether focus emulation was last turned on on the attachment. */
	private focusEmulated = false;
	/** Whether file choosers were last intercepted on the attachment. */
	private choosersHeld = false;
	private readonly chooserListeners = new Set<
		(chooser: FileChooserOpened) => void
	>();
	/** The attachment is the mux's own (not one it found already made). */
	private attachedHere = false;
	/** Whether DevHub turned the Page domain on for this attachment (`watchDocuments`). */
	private watching = false;
	/**
	 * What Agents have done to the tab's document, for a secret's fill
	 * (`documentGuard.ts`): the CDP endpoint, `browser evaluate` and a
	 * script's `page.evaluate` tell it, and a fill reads and locks it.
	 */
	readonly guard = new DocumentGuard();

	/**
	 * `page` is the page's own `webContents`: what its debugger does not
	 * keep to the page goes there instead (`guestCommands.ts`).
	 */
	constructor(
		target: DebuggerTarget,
		private readonly page: GuestPage,
	) {
		this.target = target;
	}

	/**
	 * Whether input the page receives now is an Agent's: one of its
	 * `Input.*` commands is in flight, or answered under 150 ms ago.
	 * Chromium raises `input-event` for those as for the person's own, so
	 * this is how the person's press is told from the Agent's
	 * (`BrowserControl.personInput`).
	 */
	agentInputActive(now = Date.now()): boolean {
		return this.inputInFlight > 0 || now - this.lastInputAt < 150;
	}

	/**
	 * A client: hears every event, and sends through the policy. `gate`
	 * answers why an Agent may not act now (the browser is switched off for
	 * Agents), checked before every command — so a sequence of commands in
	 * flight stops at the next one when the person switches it off.
	 */
	open(
		listener: DebuggerEventListener,
		options: { readonly gate?: () => string | undefined } = {},
	): MuxClient {
		this.ensureAttached();
		this.listeners.add(listener);
		let open = true;
		this.clientCount += 1;
		this.clientsChanged();
		return {
			send: async (method, params = {}, sessionId) => {
				if (!open) throw new Error("このページへの接続は閉じている。");
				const shut = options.gate?.();
				if (shut !== undefined) throw new GateClosed(shut);
				if (!pageMethodAllowed(method)) throw new PolicyRefusal(method);
				const refused =
					refuseOnParameters(method, params) ?? touchRefusal(method);
				if (refused !== undefined) throw new Error(refused);
				if (this.target.isDestroyed()) throw new Error("タブは閉じている。");
				this.ensureAttached();
				const key = sessionId ?? "";
				if (method === "Runtime.disable") return {};
				if (this.worlds.read(method, params).namesContext)
					await this.ensureRuntime(key, sessionId);
				const outside = this.worlds.refuse(method, params, key);
				if (outside !== undefined) throw new PolicyRefusal(method, outside);
				if (method === "Runtime.enable" && this.runtimeEnabled.has(key)) {
					// Told once what this client sent before has answered, as
					// Chromium would: Playwright files a context under its
					// frame, and learns its frames from `Page.getFrameTree`,
					// sent just before.
					await this.command(method, params, sessionId);
					for (const context of this.contexts.get(key)?.values() ?? []) {
						listener("Runtime.executionContextCreated", { context }, sessionId);
					}
					return {};
				}
				// Every client is an Agent's road: what it acts on is drawn
				// (`agentCursor.ts`), as it is sent. An input waits for what the
				// drawing says it must: the Agent's cursor gliding to where it
				// acts, so the person sees the press land where the cursor is.
				const arrivals: Promise<void>[] = [];
				for (const listener of [...this.commandListeners]) {
					const arrival = listener(method, params, sessionId);
					if (arrival !== undefined) arrivals.push(arrival);
				}
				if (arrivals.length > 0) {
					await Promise.all(arrivals);
					// The person may have switched Agents off, or closed the
					// tab, while the cursor was on its way.
					const shutNow = options.gate?.();
					if (shutNow !== undefined) throw new GateClosed(shutNow);
					if (this.target.isDestroyed()) throw new Error("タブは閉じている。");
				}
				const input = method.startsWith("Input.");
				if (input) this.inputInFlight += 1;
				try {
					if (GUEST_METHODS.has(method))
						return await deliverToGuest(this.page, method, params);
					// A press never reaches Chromium as one: it would take the
					// keyboard from the person (`pagePress.ts`).
					if (this.press.handles(method, params))
						return await this.press.mouse(params, sessionId);
					const answer = await this.command(method, params, sessionId);
					if (method === "Runtime.enable") this.runtimeEnabled.add(key);
					const refused = this.worlds.refuseAnswer(method, answer, key);
					if (refused !== undefined) {
						await this.command(
							"Runtime.releaseObject",
							{ objectId: refused.objectId },
							sessionId,
						).catch(() => undefined);
						throw new PolicyRefusal(method, refused.why);
					}
					return answer;
				} finally {
					if (input) {
						this.inputInFlight -= 1;
						this.lastInputAt = Date.now();
					}
				}
			},
			close: () => {
				if (!open) return;
				open = false;
				this.listeners.delete(listener);
				this.clientCount -= 1;
				this.clientsChanged();
			},
		};
	}

	/**
	 * Hear each command an Agent sends, allowed and about to go — whichever
	 * road it came by — for the cursor that shows where it acts. A promise
	 * the listener answers holds the command until it settles (the cursor
	 * arriving where an input acts); it never rejects.
	 */
	onAgentCommand(listener: AgentCommandListener): () => void {
		this.commandListeners.add(listener);
		return () => this.commandListeners.delete(listener);
	}

	/**
	 * DevHub's own question to the page, outside every Agent's road: what
	 * the tab's id is, and where an element an Agent acts on is and what it
	 * is called (the cursor). Not gated, and only ever a read.
	 */
	async internal(
		method:
			| "Target.getTargetInfo"
			| "DOM.getContentQuads"
			| "Accessibility.getPartialAXTree",
		params: Readonly<Record<string, unknown>> = {},
	): Promise<unknown> {
		this.ensureAttached();
		return this.command(method, params);
	}

	/**
	 * DevHub's own commands for the person's comments on the page
	 * (`browserComments.ts`): picking an element with Chromium's own
	 * highlight (`Overlay`, drawn by the compositor, never a node of the
	 * page's), naming it and finding it again in DevHub's isolated world, and
	 * a picture of it. Outside every Agent's road: not gated, not drawn by
	 * the cursor, and only these methods.
	 */
	async devhub(
		method: DevHubMethod,
		params: Readonly<Record<string, unknown>> = {},
		sessionId?: string,
	): Promise<unknown> {
		if (this.target.isDestroyed()) throw new Error("タブは閉じている。");
		this.ensureAttached();
		// DevHub's typing for an Agent (a fill) is the Agent's input, not the
		// person's (`agentInputActive`).
		const input = method.startsWith("Input.");
		if (input) this.inputInFlight += 1;
		try {
			return await this.command(method, params, sessionId);
		} finally {
			if (input) {
				this.inputInFlight -= 1;
				this.lastInputAt = Date.now();
			}
		}
	}

	/**
	 * The main frame's documents counted from now (`DocumentGuard.hear`):
	 * the Page domain on for this attachment, once.
	 */
	async watchDocuments(): Promise<void> {
		if (this.watching || this.target.isDestroyed()) return;
		this.ensureAttached();
		await this.command("Page.enable", {});
		this.watching = true;
	}

	/**
	 * Hear a file chooser the page opened while an Agent had it: Chromium
	 * showed no dialog, and the chooser waits for files
	 * (`DOM.setFileInputFiles`, through `devhub`).
	 */
	onFileChooser(listener: (chooser: FileChooserOpened) => void): () => void {
		this.chooserListeners.add(listener);
		return () => this.chooserListeners.delete(listener);
	}

	/** Hear the page's events as a client does, without sending as one: DevHub's own. */
	listen(listener: DebuggerEventListener): () => void {
		this.ensureAttached();
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/**
	 * The page's renderer went (`render-process-gone`): every command in
	 * flight is refused. Chromium does not answer them, nor let go of the
	 * guest's debugger (measured: an Agent's `evaluate` in flight when its
	 * tab crashed never settled).
	 */
	pageGone(reason: string): void {
		this.abandon(reason);
	}

	private clientsChanged(): void {
		// The page has the focus while an Agent's client is open, and is as
		// the window is once none is.
		this.emulateFocus();
		this.holdChoosers();
	}

	/**
	 * A page's file chooser is DevHub's while an Agent's client is open:
	 * Chromium shows no dialog — nobody driving the page could answer one —
	 * and tells `Page.fileChooserOpened` instead (`onFileChooser`). The
	 * person's own click then gets a dialog of DevHub's
	 * (`WorkspaceBrowserImpl.fileChooser`). With no client, Chromium's own.
	 */
	private holdChoosers(): void {
		const held = this.clientCount > 0;
		if (
			held === this.choosersHeld ||
			!this.attachedHere ||
			this.target.isDestroyed() ||
			!this.target.debugger.isAttached()
		)
			return;
		this.choosersHeld = held;
		void this.command("Page.enable", {})
			.then(() =>
				this.command("Page.setInterceptFileChooserDialog", { enabled: held }),
			)
			.catch((error: unknown) => {
				console.warn(
					"[devhub] browser: the page's file chooser was not taken over:",
					error,
				);
			});
	}

	/** Focus emulation on while an Agent's client is open, off otherwise. */
	private emulateFocus(): void {
		const held = this.clientCount > 0;
		if (
			held === this.focusEmulated ||
			!this.attachedHere ||
			this.target.isDestroyed() ||
			!this.target.debugger.isAttached()
		)
			return;
		this.focusEmulated = held;
		void this.command("Emulation.setFocusEmulationEnabled", {
			enabled: held,
		}).catch((error: unknown) => {
			// Only a page that went as it was attached: said, not hidden.
			console.warn("[devhub] browser: focus emulation was not changed:", error);
		});
	}

	/**
	 * End every client: the tab closed (a popup closes itself once it is
	 * done). A command in flight is refused, not left waiting on a page that
	 * will never answer it.
	 */
	dispose(): void {
		this.abandon("closed");
		this.listeners.clear();
		this.commandListeners.clear();
		this.chooserListeners.clear();
		this.detach();
	}

	private ensureAttached(): void {
		if (this.target.isDestroyed()) return;
		if (!this.target.debugger.isAttached()) {
			this.target.debugger.attach("1.3");
			this.attachedHere = true;
			// The page behaves as the focused one while an Agent drives it,
			// whatever has the OS's focus: DevHub never comes to the front for
			// an Agent (`docs/browser.md`, "Never in the person's way"), so a
			// driven page is rarely in the focused window, and one that asks
			// (`document.hasFocus()`, `:focus`, a `blur` on the window) would
			// otherwise act as a page in the background. Turned on for every
			// attachment while an Agent's client is open (`clientsChanged`), a
			// new one after Chromium let go included, and by no road's client
			// — a raw CDP client gets it as Playwright would.
			this.focusEmulated = false;
			this.emulateFocus();
			this.choosersHeld = false;
			this.holdChoosers();
		}
		if (this.wired) return;
		this.wired = true;
		this.target.debugger.on("message", (_event, method, params, sessionId) => {
			const verdict = this.worlds.event(method, params, sessionId);
			if (verdict === "resume") {
				// A pause in a world that is not the Agent's (the preload's,
				// Electron's bundle): nobody may act in it, so nobody hears it.
				void this.command(
					"Debugger.resume",
					{},
					sessionId.length === 0 ? undefined : sessionId,
				).catch(() => undefined);
				return;
			}
			if (verdict === "keep") return;
			this.track(method, params, sessionId);
			this.guard.hear(method, params, sessionId);
			if (method === "Page.fileChooserOpened") {
				const node = params["backendNodeId"];
				if (typeof node === "number") {
					const chooser: FileChooserOpened = {
						backendNodeId: node,
						...(sessionId.length === 0 ? {} : { sessionId }),
						multiple: params["mode"] === "selectMultiple",
					};
					for (const listener of [...this.chooserListeners]) listener(chooser);
				}
			}
			for (const listener of [...this.listeners]) {
				listener(
					method,
					params,
					sessionId.length === 0 ? undefined : sessionId,
				);
			}
		});
		this.target.debugger.on("detach", () => {
			// Chromium let go (the page crashed, or DevTools took it): the
			// next command attaches again, with Runtime to enable afresh.
			this.runtimeEnabled.clear();
			this.watching = false;
			this.contexts.clear();
			this.worlds.clear();
			this.press.clear();
		});
	}

	/** Keep the execution contexts, for a client that enables Runtime later. */
	private track(
		method: string,
		params: Record<string, unknown>,
		sessionId: string,
	): void {
		this.press.event(method, params);
		if (method === "Runtime.executionContextCreated") {
			const context = params["context"] as Record<string, unknown> | undefined;
			if (context === undefined) return;
			let known = this.contexts.get(sessionId);
			if (known === undefined) {
				known = new Map();
				this.contexts.set(sessionId, known);
			}
			known.set(context["id"], context);
		} else if (method === "Runtime.executionContextDestroyed") {
			this.contexts.get(sessionId)?.delete(params["executionContextId"]);
		} else if (method === "Runtime.executionContextsCleared") {
			this.contexts.delete(sessionId);
		} else if (method === "Target.detachedFromTarget") {
			const child = params["sessionId"];
			if (typeof child === "string") {
				this.contexts.delete(child);
				this.runtimeEnabled.delete(child);
			}
		}
	}

	/**
	 * Runtime enabled on the attachment for session `key`, so every context
	 * of it has been told (Chromium tells them before it answers).
	 */
	private async ensureRuntime(
		key: string,
		sessionId: string | undefined,
	): Promise<void> {
		if (this.runtimeEnabled.has(key)) return;
		await this.command("Runtime.enable", {}, sessionId);
		this.runtimeEnabled.add(key);
	}

	/**
	 * A command to the debugger, kept until it answers: one in flight when
	 * the page's renderer goes never answers, and an Agent waiting on it
	 * would wait for ever. So it is refused then (`pageGone`). One whose page
	 * closed as it was handled is refused the same way, by that name, as
	 * Electron answers it ("target closed while handling command").
	 */
	private command(
		method: string,
		params?: unknown,
		sessionId?: string,
	): Promise<unknown> {
		return new Promise((resolve, reject) => {
			this.inFlight.add(reject);
			this.target.debugger
				.sendCommand(method, params, sessionId)
				.then(resolve, (error: unknown) => {
					reject(
						error instanceof Error &&
							error.message === "target closed while handling command"
							? went("closed")
							: error,
					);
				})
				.finally(() => this.inFlight.delete(reject));
		});
	}

	/** Every command in flight refused: the page went without answering. */
	private abandon(reason: string): void {
		const error = went(reason);
		for (const refuse of [...this.inFlight]) refuse(error);
		this.inFlight.clear();
	}

	private detach(): void {
		if (this.target.isDestroyed()) return;
		if (this.target.debugger.isAttached()) {
			try {
				this.target.debugger.detach();
			} catch {
				// Already gone with its page.
			}
		}
	}
}

/** A command refused because its page went: why, by name. */
function went(reason: string): Error {
	return new Error(`タブのページは、応答する前に${pageGoneWords(reason)}。`);
}

/** Electron's words for a renderer that went, and `closed`, as a phrase. */
const PAGE_GONE: Readonly<Record<string, string>> = {
	closed: "閉じた",
	"clean-exit": "終了した",
	"abnormal-exit": "異常終了した",
	crashed: "クラッシュした",
	killed: "強制終了された",
	oom: "メモリ不足で終了した",
	"launch-failed": "起動できなかった",
	"integrity-failure": "コードの整合性チェックに失敗して終了した",
	"memory-eviction": "メモリを空けるために終了された",
};

/**
 * How a page went, for a sentence that ends with it: `閉じた`,
 * `クラッシュした`; a reason DevHub has no words for is named as it came.
 */
export function pageGoneWords(reason: string): string {
	return PAGE_GONE[reason] ?? `なくなった (${reason})`;
}
