/**
 * One page's `webContents.debugger`, shared by everyone who drives it: the
 * CLI's driver and every CDP connection are clients of its one attachment,
 * since Chromium refuses a second (`docs/browser.md`, "How Agents drive it: the
 * CDP endpoint").
 *
 * Every command an Agent names is held here to the policy (`policy.ts`) and to
 * the page's own JavaScript worlds (`worlds.ts`): the one place both roads go
 * through, so neither can reach past its page.
 */

import { pageGoneWords } from "../../model/browserStates.js";
import { textOrJson } from "../../model/jsonValue.js";
import { failureStack } from "../../model/failure.js";
import { Listeners } from "../../model/listeners.js";
import {
	deliverToGuest,
	type GuestPage,
	GUEST_METHODS,
} from "./guestCommands.js";
import {
	draggedFiles,
	navigationRefusal,
	pageMethodAllowed,
	refusedMethodMessage,
	NotAllowed,
	PolicyRefusal,
} from "./policy.js";
import { inputRefusal } from "./filledPage.js";
import { keepClipboard } from "./clipboardKept.js";
import { DocumentGuard, type EndMethod } from "./documentGuard.js";
import type { LookMethod } from "./pagePoint.js";
import { PagePress } from "./pagePress.js";
import { PageWorlds } from "./worlds.js";
import { Refusal } from "../../model/refusal.js";
import type { BrowserFileChooser } from "./types.js";

/** The version of the DevTools protocol pages are spoken to in. */
export const PROTOCOL_VERSION = "1.3";

export type DebuggerEventListener = (
	method: string,
	params: Record<string, unknown>,
	cdpSession: string | undefined,
) => void;

const isInput = (method: string): boolean => method.startsWith("Input.");

export interface DebuggerTarget {
	readonly debugger: {
		attach(protocolVersion?: string): void;
		detach(): void;
		isAttached(): boolean;
		sendCommand(
			method: string,
			params?: unknown,
			cdpSession?: string,
		): Promise<unknown>;
		on(
			event: "message",
			listener: (
				event: unknown,
				method: string,
				params: Record<string, unknown>,
				cdpSession: string,
			) => void,
		): unknown;
		on(
			event: "detach",
			listener: (event: unknown, reason: string) => void,
		): unknown;
	};
	isDestroyed(): boolean;
}

const tabClosed = () => new Refusal("タブは閉じている。");

/** The browser is switched off for Agents: said to the Agent as is. */
export class GateClosed extends NotAllowed {}

export interface MuxClient {
	/** Held to the policy: a command it refuses rejects with `PolicyRefusal`. */
	send(
		method: string,
		params?: Readonly<Record<string, unknown>>,
		cdpSession?: string,
	): Promise<unknown>;
	close(): void;
}

export function refuseOnParameters(
	method: string,
	params: Readonly<Record<string, unknown>>,
): string | undefined {
	if (method === "Page.navigate" || method === "Network.loadNetworkResource") {
		const url = params["url"];
		// An address that is not text is no address, whatever it reads as.
		const refused = navigationRefusal(textOrJson(url ?? null));
		if (refused !== undefined) return refused;
	}
	// A drag's files are given by the person's leave (`cdpEndpoint.ts`,
	// `draggedFiles`): no road sends them on as they were named.
	if (draggedFiles(method, params) !== undefined)
		return refusedMethodMessage("DOM.setFileInputFiles");
	return undefined;
}

/**
 * All that `DebuggerMux.devhub` sends: for the person's comments, a login's
 * fill, and the files the person allowed a page.
 */
export type DevHubMethod =
	| LookMethod
	| "DOM.enable"
	| "Overlay.enable"
	| "Overlay.disable"
	| "Overlay.setInspectMode"
	| "Overlay.hideHighlight"
	| "Page.createIsolatedWorld"
	| "Runtime.releaseObjectGroup"
	| "Page.captureScreenshot"
	| "DOM.setFileInputFiles"
	| "Accessibility.getFullAXTree"
	| "DOM.focus"
	| "Page.reload"
	| "Input.insertText"
	| "Input.dispatchDragEvent"
	| EndMethod;

/** Nothing, or a promise the command waits for. */
export type AgentCommandListener = (
	method: string,
	params: Readonly<Record<string, unknown>>,
	cdpSession: string | undefined,
) => Promise<void> | undefined;

export class DebuggerMux {
	private readonly target: DebuggerTarget;
	private readonly listeners = new Listeners<DebuggerEventListener>();
	private readonly commandListeners = new Listeners<AgentCommandListener>();
	private wired = false;
	/** An Agent's, sent and not answered yet. */
	private inputInFlight = 0;
	/** When the last Agent input answered, for the grace after it. */
	private lastInputAt = 0;
	/**
	 * Per session (`""` the page's own), the enabling of Runtime on the
	 * attachment, from when it is sent: its contexts have been told once it
	 * settles.
	 */
	private readonly runtimeEnabled = new Map<string, Promise<unknown>>();
	/** Per session: those Chromium has reported and not destroyed. */
	private readonly contexts = new Map<
		string,
		Map<unknown, Record<string, unknown>>
	>();
	/** Per session: a frame of another site, a worker, as Chromium told each. */
	private readonly children = new Map<
		string,
		Map<unknown, Record<string, unknown>>
	>();
	private readonly worlds = new PageWorlds();
	private readonly press = new PagePress((method, params, cdpSession) =>
		this.command(method, params, cdpSession),
	);
	/** Sent and not yet answered, by how each is refused. */
	private readonly inFlight = new Set<(error: Error) => void>();
	/** Clients open now: each is an Agent's road to the page. */
	private clientCount = 0;
	private focusEmulated = false;
	private choosersHeld = false;
	private readonly chooserListeners = new Listeners<
		(chooser: BrowserFileChooser) => void
	>();
	/** The attachment is the mux's own (not one it found already made). */
	private attachedHere = false;
	private watching = false;
	readonly guard: DocumentGuard;

	/**
	 * `page`: where what its debugger does not keep to the page goes
	 * (`guestCommands.ts`).
	 */
	constructor(
		target: DebuggerTarget,
		private readonly page: GuestPage,
		guard = new DocumentGuard(),
	) {
		this.guard = guard;
		guard.on(this);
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

	private async agentInput<T>(
		method: string,
		send: () => Promise<T>,
	): Promise<T> {
		if (!isInput(method)) return send();
		this.inputInFlight += 1;
		try {
			return await send();
		} finally {
			this.inputInFlight -= 1;
			this.lastInputAt = Date.now();
		}
	}

	/**
	 * `gate` answers why an Agent may not act now. It is asked before every
	 * command, so a sequence of them stops at the next one when the person
	 * switches the browser off.
	 */
	open(
		listener: DebuggerEventListener,
		options: { readonly gate?: () => string | undefined } = {},
	): MuxClient {
		this.ensureAttached();
		const attached = new Set<unknown>();
		const tell: DebuggerEventListener = (method, params, cdpSession) => {
			const told = this.guard.told(method, params);
			if (told === undefined) return;
			if (method === "Target.attachedToTarget")
				attached.add(params["sessionId"]);
			listener(method, told, cdpSession);
		};
		const off = this.listeners.add(tell);
		let open = true;
		this.clientCount += 1;
		this.clientsChanged();
		return {
			send: async (method, params = {}, cdpSession) => {
				if (!open) throw new Refusal("このページへの接続は閉じている。");
				const shut = options.gate?.();
				if (shut !== undefined) throw new GateClosed(shut);
				if (!pageMethodAllowed(method)) throw new PolicyRefusal(method);
				const refused = refuseOnParameters(method, params);
				if (refused !== undefined) throw new NotAllowed(refused);
				if (this.target.isDestroyed()) throw tabClosed();
				this.ensureAttached();
				const key = cdpSession ?? "";
				if (method === "Runtime.disable") return {};
				if (this.worlds.read(method, params).namesContext)
					await this.enableRuntime(key, cdpSession);
				const outside = this.worlds.refuse(method, params, key);
				if (outside !== undefined) throw new PolicyRefusal(method, outside);
				if (method === "Runtime.enable") {
					if (!this.runtimeEnabled.has(key))
						return await this.enableRuntime(key, cdpSession);
					// Told once what this client sent before has answered, as
					// Chromium would: Playwright files a context under its
					// frame, and learns its frames from `Page.getFrameTree`,
					// sent just before.
					await this.command(method, params, cdpSession);
					for (const context of this.contexts.get(key)?.values() ?? []) {
						listener(
							"Runtime.executionContextCreated",
							{ context },
							cdpSession,
						);
					}
					return {};
				}
				// Drawn as it is sent (`agentCursor.ts`). An input waits for the cursor to
				// be where it acts, so the person sees the press land there.
				const arrivals: Promise<void>[] = [];
				this.commandListeners.each((listener) => {
					const arrival = listener(method, params, cdpSession);
					if (arrival !== undefined) arrivals.push(arrival);
				});
				if (arrivals.length > 0) {
					await Promise.all(arrivals);
					// The person may have switched Agents off, or closed the
					// tab, while the cursor was on its way.
					const shutNow = options.gate?.();
					if (shutNow !== undefined) throw new GateClosed(shutNow);
					if (this.target.isDestroyed()) throw tabClosed();
				}
				if (isInput(method) && this.guard.locked()) {
					const held = inputRefusal(method, params);
					if (held !== undefined)
						throw new NotAllowed(`${held}${this.guard.where()}`);
					await keepClipboard(this);
				}
				return this.agentInput(method, async () => {
					if (GUEST_METHODS.has(method))
						return await deliverToGuest(this.page, method, params);
					// A press never reaches Chromium as one: it would take the
					// keyboard from the person (`pagePress.ts`).
					if (this.press.handles(method, params))
						return await this.press.mouse(params, cdpSession);
					const answer = await this.command(method, params, cdpSession);
					const refused = this.worlds.refuseAnswer(method, answer, key);
					if (refused !== undefined) {
						await this.command(
							"Runtime.releaseObject",
							{ objectId: refused.objectId },
							cdpSession,
						).catch(() => undefined);
						throw new PolicyRefusal(method, refused.reason);
					}
					// Chromium tells the children once, to the attachment; each
					// client is told those it was not.
					if (
						method === "Target.setAutoAttach" &&
						params["autoAttach"] === true
					)
						for (const [child, one] of this.children.get(key) ?? [])
							if (!attached.has(child))
								tell(
									"Target.attachedToTarget",
									{ ...one, waitingForDebugger: false },
									cdpSession,
								);
					return answer;
				});
			},
			close: () => {
				if (!open) return;
				open = false;
				off();
				this.clientCount -= 1;
				this.clientsChanged();
			},
		};
	}

	/**
	 * Allowed and about to go, whichever road it came by. A promise the listener
	 * answers holds the command until it settles; it never rejects.
	 */
	onAgentCommand(listener: AgentCommandListener): () => void {
		return this.commandListeners.add(listener);
	}

	/**
	 * DevHub's own question to the page, outside every Agent's road: not gated,
	 * and only ever a read.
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
	 * DevHub's own commands, outside every Agent's road: not gated, not drawn by
	 * the cursor, and only these methods.
	 */
	async devhub(
		method: DevHubMethod,
		params: Readonly<Record<string, unknown>> = {},
		cdpSession?: string,
	): Promise<unknown> {
		if (this.target.isDestroyed()) throw tabClosed();
		this.ensureAttached();
		// DevHub's typing for an Agent (a fill) is the Agent's input, not the
		// person's (`agentInputActive`).
		return this.agentInput(method, () =>
			this.command(method, params, cdpSession),
		);
	}

	/** The main frame's documents are counted from now (`DocumentGuard.hear`). */
	async watchDocuments(): Promise<void> {
		if (this.watching || this.target.isDestroyed()) return;
		this.ensureAttached();
		await this.command("Page.enable", {});
		this.watching = true;
	}

	/**
	 * One the page opened while an Agent had it: it waits for files
	 * (`DOM.setFileInputFiles`, through `devhub`).
	 */
	onFileChooser(listener: (chooser: BrowserFileChooser) => void): () => void {
		return this.chooserListeners.add(listener);
	}

	/** As a client hears them, without sending as one. */
	listen(listener: DebuggerEventListener): () => void {
		this.ensureAttached();
		return this.listeners.add(listener);
	}

	/**
	 * On `render-process-gone`. Chromium does not answer the commands in flight,
	 * nor let go of the guest's debugger (measured: an Agent's `evaluate` in
	 * flight when its tab crashed never settled).
	 */
	pageGone(reason: string): void {
		this.abandon(reason);
	}

	hasClients(): boolean {
		return this.clientCount > 0;
	}

	private clientsChanged(): void {
		this.emulateFocus();
		this.holdChoosers();
	}

	/** Chromium lets go by itself. */
	private attachedNow(): boolean {
		return (
			this.attachedHere &&
			!this.target.isDestroyed() &&
			this.target.debugger.isAttached()
		);
	}

	/**
	 * While an Agent's client is open, Chromium tells `Page.fileChooserOpened` and
	 * opens no chooser of its own (`docs/browser.md`, "Files: downloads and
	 * uploads"). The person's own click then gets a dialog of DevHub's
	 * (`WorkspaceBrowserImpl.fileChooser`).
	 */
	private holdChoosers(): void {
		const held = this.hasClients();
		if (held === this.choosersHeld || !this.attachedNow()) return;
		this.choosersHeld = held;
		void this.command("Page.enable", {})
			.then(() =>
				this.command("Page.setInterceptFileChooserDialog", { enabled: held }),
			)
			.catch((error: unknown) => {
				console.warn(
					"[devhub] browser: the page's file chooser was not taken over:",
					failureStack(error),
				);
			});
	}

	private emulateFocus(): void {
		const held = this.hasClients();
		if (held === this.focusEmulated || !this.attachedNow()) return;
		this.focusEmulated = held;
		void this.command("Emulation.setFocusEmulationEnabled", {
			enabled: held,
		}).catch((error: unknown) => {
			// Only a page that went as it was attached: said, not hidden.
			console.warn(
				"[devhub] browser: focus emulation was not changed:",
				failureStack(error),
			);
		});
	}

	/**
	 * The tab closed (a popup closes itself once it is done). A command in flight
	 * is refused, not left waiting on a page that will never answer it.
	 */
	dispose(): void {
		this.guard.gone();
		this.abandon("closed");
		this.listeners.clear();
		this.commandListeners.clear();
		this.chooserListeners.clear();
		this.detach();
	}

	private ensureAttached(): void {
		if (this.target.isDestroyed()) return;
		if (!this.target.debugger.isAttached()) {
			this.target.debugger.attach(PROTOCOL_VERSION);
			this.attachedHere = true;
			// A new attachment, after Chromium let go, has neither the focus emulation
			// (`docs/browser.md`, "Never in the person's way") nor the choosers.
			this.focusEmulated = false;
			this.emulateFocus();
			this.choosersHeld = false;
			this.holdChoosers();
		}
		if (this.wired) return;
		this.wired = true;
		this.target.debugger.on("message", (_event, method, params, key) => {
			// Electron says the page's own session as "".
			const cdpSession = key === "" ? undefined : key;
			const verdict = this.worlds.event(method, params, key);
			if (verdict === "resume") {
				// A pause in a world that is not the Agent's (the preload's,
				// Electron's bundle): nobody may act in it, so nobody hears it.
				void this.command("Debugger.resume", {}, cdpSession).catch(
					() => undefined,
				);
				return;
			}
			if (verdict === "keep") return;
			this.track(method, params, key);
			this.guard.hear(method, params, key);
			if (this.guard.locked()) this.goOnUnheard(method, params, cdpSession);
			if (method === "Page.fileChooserOpened") {
				const node = params["backendNodeId"];
				if (typeof node === "number") {
					const chooser: BrowserFileChooser = {
						backendNodeId: node,
						...(cdpSession === undefined ? {} : { cdpSession }),
						multiple: params["mode"] === "selectMultiple",
					};
					this.chooserListeners.tell(chooser);
				}
			}
			this.listeners.tell(method, params, cdpSession);
		});
		this.target.debugger.on("detach", () => {
			// Chromium let go (the page crashed, or DevTools took it): the
			// next command attaches again, with Runtime to enable afresh.
			this.runtimeEnabled.clear();
			this.watching = false;
			this.contexts.clear();
			this.children.clear();
			this.worlds.clear();
			this.press.clear();
		});
	}

	/**
	 * What waits for a client that is not told of it, on a page DevHub filled a
	 * secret into, goes on by itself: a pause at an Agent's breakpoint, and a
	 * target (a popup, a frame, a worker) held for a debugger, which is let go
	 * and run.
	 */
	private goOnUnheard(
		method: string,
		params: Record<string, unknown>,
		from: string | undefined,
	): void {
		const unlessGone = () => undefined;
		if (method === "Debugger.paused")
			void this.command("Debugger.resume", {}, from).catch(unlessGone);
		const child = params["sessionId"];
		if (method === "Target.attachedToTarget" && typeof child === "string")
			void this.command("Runtime.runIfWaitingForDebugger", {}, child)
				.catch(unlessGone)
				.then(() =>
					this.command("Target.detachFromTarget", { sessionId: child }, from),
				)
				.catch(unlessGone);
	}

	private track(
		method: string,
		params: Record<string, unknown>,
		cdpSession: string,
	): void {
		this.press.event(method, params);
		if (method === "Runtime.executionContextCreated") {
			const context = params["context"] as Record<string, unknown> | undefined;
			if (context === undefined) return;
			let known = this.contexts.get(cdpSession);
			if (known === undefined) {
				known = new Map();
				this.contexts.set(cdpSession, known);
			}
			known.set(context["id"], context);
		} else if (method === "Runtime.executionContextDestroyed") {
			this.contexts.get(cdpSession)?.delete(params["executionContextId"]);
		} else if (method === "Runtime.executionContextsCleared") {
			this.contexts.delete(cdpSession);
		} else if (method === "Target.attachedToTarget") {
			const known = this.children.get(cdpSession) ?? new Map();
			this.children.set(cdpSession, known.set(params["sessionId"], params));
		} else if (method === "Target.detachedFromTarget") {
			const child = params["sessionId"];
			this.children.get(cdpSession)?.delete(child);
			if (typeof child === "string") {
				this.contexts.delete(child);
				this.children.delete(child);
				this.runtimeEnabled.delete(child);
			}
		}
	}

	/**
	 * Once for each session: every context of it has been told when this settles
	 * (Chromium tells them before it answers).
	 */
	private enableRuntime(
		key: string,
		cdpSession: string | undefined,
	): Promise<unknown> {
		const standing = this.runtimeEnabled.get(key);
		if (standing !== undefined) return standing;
		const enabled = this.command("Runtime.enable", {}, cdpSession);
		this.runtimeEnabled.set(key, enabled);
		enabled.catch(() => {
			if (this.runtimeEnabled.get(key) === enabled)
				this.runtimeEnabled.delete(key);
		});
		return enabled;
	}

	/**
	 * Kept until it answers, so that it can be refused where it never would be
	 * (`pageGone`). One whose page closed as it was handled is refused the same
	 * way, by that name, as Electron answers it ("target closed while handling
	 * command").
	 */
	private command(
		method: string,
		params?: unknown,
		cdpSession?: string,
	): Promise<unknown> {
		return new Promise((resolve, reject) => {
			this.inFlight.add(reject);
			this.target.debugger
				.sendCommand(method, params, cdpSession)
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

function went(reason: string): Error {
	return new Refusal(`タブのページは、応答する前に${pageGoneWords(reason)}。`);
}
