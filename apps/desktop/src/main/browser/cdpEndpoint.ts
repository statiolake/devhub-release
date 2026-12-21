/**
 * The CDP endpoint: a browser-level DevTools endpoint DevHub synthesises over
 * its pages' `webContents.debugger`, so Playwright (`connectOverCDP`, and
 * Playwright MCP's `--cdp-endpoint`) can drive an Agent's browser
 * (`docs/browser.md`, "What (a) really takes").
 *
 * DevHub never opens Chromium's own `remote-debugging-port`: that endpoint
 * names every web contents in the process, DevHub's own pages included. This
 * one answers the browser-level methods itself, knowing only the asking
 * Agent's tabs, and sends every page-session command to that tab's debugger
 * through the policy (`policy.ts`). DevHub's UI is not a target here because
 * nothing here can name one.
 *
 * - **Where.** `127.0.0.1`, on a port the system chooses, at
 *   `/devtools/browser/<token>`: one 128-bit token per Agent, minted on
 *   first ask and revoked when the Agent ends or is disconnected.
 * - **Who.** An upgrade that carries an `Origin` header is refused: every
 *   browser sends one, and Playwright sends none, so no web page — in
 *   DevHub's browser or any other — can connect to localhost here. A `Host`
 *   that is not this loopback address is refused too (DNS rebinding). There
 *   is no `/json` discovery at all.
 * - **When.** While the person has the browser, commands are held, not
 *   refused: Playwright reads an error as a failed step and a hold as a slow
 *   one, which is what it is. Events go on flowing, so the Agent watches.
 * - **Secrets.** Every command is the Agent's own, so each is told to the
 *   tab's document guard (`documentGuard.ts`): a script or a DOM change
 *   touches the document (no secret is filled into it), and on a page DevHub
 *   filled a secret into every command is refused until the document goes.
 *   Everything sent to the Agent — results and events, `Network` bodies
 *   included — is masked by main's redaction set first (`mask`).
 * - **Targets.** The Agent's tabs that are loaded (`targets`). A tab kept
 *   from the last run and not loaded yet (`BrowserTab.unloaded`) is none:
 *   it has no page for a debugger, and a connection's auto-attach must not
 *   load every tab of the last run. Once it loads (the person shows it, or
 *   the Agent reaches it by a verb, `WorkspaceBrowser.ready`) it arrives as
 *   a new tab does (`onTabAdded`).
 */

import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { typedLength } from "./audit.js";
import { NotTheAgentsTurn } from "./control.js";
import { LockedPage } from "./documentGuard.js";
import type { MuxClient } from "./debuggerMux.js";
import {
	agentNavigable,
	notNavigableMessage,
	PolicyRefusal,
	refusedMethodMessage,
} from "./policy.js";
import { targetIdOf, type WorkspaceBrowser, type BrowserTab } from "./types.js";
import { acceptWebSocket, type WebSocketConnection } from "./websocket.js";

/** The one browser context there is: DevHub's profile. */
const CONTEXT_ID = "DEVHUB-BROWSER";

interface Message {
	readonly id?: number;
	readonly method?: string;
	readonly params?: Record<string, unknown>;
	readonly sessionId?: string;
}

export interface CdpEndpointOptions {
	/** The browser a token's Agent drives, opened on first use. */
	browserFor(agentId: string): WorkspaceBrowser | undefined;
	/** The product line, as `Browser.getVersion` says it. */
	readonly version: { readonly product: string; readonly jsVersion: string };
	/** Every secret value DevHub handed out, masked in what an Agent is sent. */
	mask?(text: string): string;
}

export class CdpEndpoint {
	private server: Server | undefined;
	private port = 0;
	private readonly tokens = new Map<string, string>();
	private readonly connections = new Map<string, Set<WebSocketConnection>>();
	private readonly options: CdpEndpointOptions;

	constructor(options: CdpEndpointOptions) {
		this.options = options;
	}

	/** Start listening, once; answers the port. */
	async listen(): Promise<number> {
		if (this.server !== undefined) return this.port;
		const server = createServer((_request, response) => {
			// No discovery: the token's URL is the only way in.
			response.writeHead(404).end();
		});
		server.on("upgrade", (request, socket, head) => {
			const token = this.admit(request);
			const agentId = token === undefined ? undefined : this.tokens.get(token);
			if (agentId === undefined) {
				socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
				return;
			}
			const browser = this.options.browserFor(agentId);
			if (browser === undefined || browser.control.isOff()) {
				socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
				return;
			}
			const connection = acceptWebSocket(request, socket, head);
			if (connection !== undefined) this.serve(agentId, browser, connection);
		});
		this.server = server;
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => resolve());
		});
		this.port = (server.address() as AddressInfo).port;
		return this.port;
	}

	/**
	 * The token in an upgrade, when the upgrade is one DevHub admits: from
	 * this machine, with no `Origin`, to this address, at a token's path.
	 */
	private admit(
		request: import("node:http").IncomingMessage,
	): string | undefined {
		if (request.headers.origin !== undefined) return undefined;
		const remote = request.socket.remoteAddress;
		if (remote !== "127.0.0.1" && remote !== "::ffff:127.0.0.1")
			return undefined;
		const host = request.headers.host;
		if (
			host !== `127.0.0.1:${String(this.port)}` &&
			host !== `localhost:${String(this.port)}`
		)
			return undefined;
		const match = /^\/devtools\/browser\/([0-9a-f]{32})$/u.exec(
			request.url ?? "",
		);
		return match?.[1];
	}

	/** The Agent's endpoint URL, minting its token the first time. */
	async endpointFor(agentId: string): Promise<string> {
		const port = await this.listen();
		let token = [...this.tokens].find(([, owner]) => owner === agentId)?.[0];
		if (token === undefined) {
			token = randomBytes(16).toString("hex");
			this.tokens.set(token, agentId);
		}
		return `ws://127.0.0.1:${String(port)}/devtools/browser/${token}`;
	}

	/** The Agent ended, or was disconnected: its token goes, and its connections close. */
	/** The Agents with a token or a connection. */
	agents(): string[] {
		return [...new Set([...this.tokens.values(), ...this.connections.keys()])];
	}

	revoke(agentId: string): void {
		for (const [token, owner] of [...this.tokens]) {
			if (owner === agentId) this.tokens.delete(token);
		}
		for (const connection of this.connections.get(agentId) ?? []) {
			connection.close(1008, "disconnected by the person");
		}
		this.connections.delete(agentId);
	}

	close(): void {
		for (const agentId of [...this.connections.keys()]) this.revoke(agentId);
		this.server?.close();
		this.server = undefined;
	}

	private serve(
		agentId: string,
		browser: WorkspaceBrowser,
		connection: WebSocketConnection,
	): void {
		const set = this.connections.get(agentId) ?? new Set();
		set.add(connection);
		this.connections.set(agentId, set);
		browser.control.connectionOpened();
		const session = new CdpSession(
			agentId,
			browser,
			connection,
			this.options.version,
			this.options.mask,
		);
		connection.onClose(() => {
			set.delete(connection);
			session.dispose();
			browser.control.connectionClosed();
		});
	}
}

interface PageSession {
	readonly tab: BrowserTab;
	readonly client: MuxClient;
	/** A child of the page (an OOPIF, a worker), by the debugger's own id. */
	readonly child?: string;
}

/** One CDP connection: its sessions, and the tabs it follows. */
class CdpSession {
	private readonly agentId: string;
	private readonly browser: WorkspaceBrowser;
	private readonly connection: WebSocketConnection;
	private readonly version: CdpEndpointOptions["version"];
	private readonly mask: (text: string) => string;
	private readonly sessions = new Map<string, PageSession>();
	private readonly attached = new Map<number, string>();
	private autoAttach = false;
	private readonly unsubscribe: Array<() => void> = [];

	constructor(
		agentId: string,
		browser: WorkspaceBrowser,
		connection: WebSocketConnection,
		version: CdpEndpointOptions["version"],
		mask: (text: string) => string = (text) => text,
	) {
		this.agentId = agentId;
		this.browser = browser;
		this.connection = connection;
		this.version = version;
		this.mask = mask;
		connection.onMessage((text) => {
			void this.receive(text);
		});
		this.unsubscribe.push(
			browser.onTabAdded((tab) => {
				if (this.autoAttach) void this.attach(tab);
			}),
			browser.onTabClosed((tab) => this.detachTab(tab)),
		);
	}

	dispose(): void {
		for (const off of this.unsubscribe) off();
		for (const [, session] of this.sessions) {
			if (session.child === undefined) session.client.close();
		}
		this.sessions.clear();
	}

	/** The one place a message leaves for the Agent: masked first. */
	private out(message: Record<string, unknown>): void {
		this.connection.send(this.mask(JSON.stringify(message)));
	}

	private async receive(text: string): Promise<void> {
		let message: Message;
		try {
			message = JSON.parse(text) as Message;
		} catch {
			return;
		}
		const { id, method, params = {}, sessionId } = message;
		if (typeof id !== "number" || typeof method !== "string") return;
		const reply = (result: unknown): void => {
			this.out({
				id,
				...(sessionId === undefined ? {} : { sessionId }),
				result,
			});
		};
		const fail = (text: string): void => {
			this.out({
				id,
				...(sessionId === undefined ? {} : { sessionId }),
				error: { code: -32000, message: text },
			});
		};
		try {
			if (sessionId !== undefined) {
				const session = this.sessions.get(sessionId);
				if (session === undefined) {
					fail(`No session with given id: ${sessionId}`);
					return;
				}
				reply(await this.pageCommand(session, method, params));
				return;
			}
			reply(await this.browserCommand(method, params));
		} catch (failure) {
			const why = failure instanceof Error ? failure.message : String(failure);
			const refused =
				failure instanceof PolicyRefusal ||
				failure instanceof NotTheAgentsTurn ||
				failure instanceof LockedPage;
			if (refused || !(failure instanceof Error)) {
				this.browser.audit.record({
					agentId: this.agentId,
					road: "cdp",
					action: method,
					outcome: "refused",
					detail: why,
				});
			}
			fail(why);
		}
	}

	private async pageCommand(
		session: PageSession,
		method: string,
		params: Record<string, unknown>,
	): Promise<unknown> {
		const length = typedLength(method, params);
		const result = await this.browser.control.held(method, async () => {
			// Every command here is the Agent's own: refused on a page DevHub
			// filled a secret into, and what scripts the page remembered.
			const guard = session.tab.mux.guard;
			guard.agentCommand(method, params);
			void session.tab.mux.watchDocuments().catch(() => undefined);
			// The Agent operates the page from its first command on it in a
			// turn (`agentHold.ts`).
			this.browser.touch(session.tab, this.agentId);
			// Playwright's `page.bringToFront()`: the tab in front of DevHub's
			// browser, as `Target.activateTarget` — never Chromium's own, which
			// focuses the web contents and so takes the person's keyboard
			// (`policy.ts`). A frame's session has no front to come to.
			if (method === "Page.bringToFront" && session.child === undefined) {
				this.browser.activate(session.tab.id);
				return {};
			}
			// The page's file chooser is DevHub's while an Agent has it
			// (`DebuggerMux.holdChoosers`): Playwright's own interception is
			// already so, and its `fileChooserOpened` comes as it would.
			if (method === "Page.setInterceptFileChooserDialog") return {};
			// A page's dialog is DevHub's question (`pageDialogs.ts`): the
			// Agent's answer answers it there — the pane's question taken
			// down, the answer logged — never Chromium's alone, which would
			// leave the question standing. Chromium tells
			// `Page.javascriptDialogClosed` as it would.
			if (method === "Page.handleJavaScriptDialog") {
				if (session.child !== undefined)
					throw new Error(
						"Page.handleJavaScriptDialog はページのセッションに送る (フレームのセッションではない)。",
					);
				this.browser.answerDialog(
					session.tab,
					params["accept"] === true,
					typeof params["promptText"] === "string"
						? params["promptText"]
						: undefined,
					"cdp",
				);
				return {};
			}
			// An input's files go as the person allows (`policy.ts`):
			// Playwright's `setInputFiles` is `file-upload` by another road.
			if (method === "DOM.setFileInputFiles") {
				const { files, ...node } = params;
				if (
					!Array.isArray(files) ||
					!files.every((one): one is string => typeof one === "string")
				)
					throw new Error(
						"DOM.setFileInputFiles には files (パスのリスト) を渡す。",
					);
				await this.browser.sendFiles(session.tab, {
					paths: files,
					node,
					...(session.child === undefined ? {} : { sessionId: session.child }),
				});
				return {};
			}
			const answer = await session.client.send(method, params, session.child);
			guard.agentAnswered(method, answer);
			return answer;
		});
		this.browser.audit.record({
			agentId: this.agentId,
			road: "cdp",
			tab: session.tab.id,
			url: session.tab.contents.getURL(),
			action: method,
			...(method === "Page.navigate" && typeof params["url"] === "string"
				? { target: params["url"] }
				: {}),
			...(length === undefined ? {} : { textLength: length }),
			outcome: "ok",
		});
		return result;
	}

	private async browserCommand(
		method: string,
		params: Record<string, unknown>,
	): Promise<unknown> {
		switch (method) {
			case "Browser.getVersion":
				return {
					protocolVersion: "1.3",
					product: this.version.product,
					revision: "devhub",
					userAgent:
						this.browser.activeTab()?.contents.getUserAgent() ??
						this.version.product,
					jsVersion: this.version.jsVersion,
				};
			case "Target.setAutoAttach":
				if (!this.autoAttach) {
					this.autoAttach = true;
					for (const tab of this.targets()) await this.attach(tab);
				}
				return {};
			case "Target.setDiscoverTargets":
			case "Browser.setDownloadBehavior":
			case "Browser.grantPermissions":
			case "Browser.resetPermissions":
				// Downloads go where the person's do; permissions are the
				// person's to answer (`session.ts`). Said done, changing nothing.
				return {};
			case "Target.getTargetInfo":
				if (typeof params["targetId"] === "string") {
					const tab = await this.tabByTarget(params["targetId"]);
					return { targetInfo: await this.info(tab) };
				}
				return {
					targetInfo: {
						targetId: "browser",
						type: "browser",
						title: "",
						url: "",
						attached: true,
						canAccessOpener: false,
					},
				};
			case "Target.getTargets":
				return {
					targetInfos: await Promise.all(
						this.targets().map((tab) => this.info(tab)),
					),
				};
			case "Target.getBrowserContexts":
				return { browserContextIds: [] };
			case "Target.createTarget": {
				const url =
					typeof params["url"] === "string" ? params["url"] : "about:blank";
				if (!agentNavigable(url))
					throw new Error(`Target.createTarget: ${notNavigableMessage(url)}`);
				const tab = await this.browser.control.held("Target.createTarget", () =>
					this.browser.openTab(url, { disposition: "foreground" }),
				);
				this.browser.touch(tab, this.agentId);
				this.browser.audit.record({
					agentId: this.agentId,
					road: "cdp",
					tab: tab.id,
					action: "Target.createTarget",
					target: url,
					outcome: "ok",
				});
				// The tab's arrival attached it (`onTabAdded`) when auto-attach is on.
				return { targetId: await targetIdOf(tab) };
			}
			case "Target.closeTarget":
			case "Target.activateTarget": {
				const tab = await this.tabByTarget(params["targetId"]);
				await this.browser.control.held(method, async () => {
					if (method === "Target.closeTarget") this.browser.closeTab(tab.id);
					else this.browser.activate(tab.id);
				});
				return method === "Target.closeTarget" ? { success: true } : {};
			}
			case "Target.attachToTarget": {
				const tab = await this.tabByTarget(params["targetId"]);
				return { sessionId: await this.attach(tab, false) };
			}
			case "Target.detachFromTarget": {
				const id = params["sessionId"];
				const session =
					typeof id === "string" ? this.sessions.get(id) : undefined;
				if (session !== undefined && session.child === undefined) {
					session.client.close();
					this.sessions.delete(id as string);
					this.attached.delete(session.tab.id);
				}
				return {};
			}
			case "Storage.getCookies":
				return { cookies: (await this.browser.cookies()).map(cdpCookie) };
			case "Storage.setCookies": {
				const cookies = Array.isArray(params["cookies"])
					? params["cookies"]
					: [];
				await this.browser.control.held(method, () =>
					this.browser.setCookies(cookies.map(electronCookie)),
				);
				return {};
			}
			case "Storage.clearCookies":
				await this.browser.control.held(method, () =>
					this.browser.clearCookies(),
				);
				return {};
			case "Target.createBrowserContext":
				throw new Error(
					"DevHub のブラウザのプロファイルはマスターのもの 1 つだけで、新しいコンテキストは作れない。",
				);
			case "Browser.close":
				throw new Error(
					"マスターのブラウザはエージェントが閉じるものではない。自分のタブは Target.closeTarget で閉じる。",
				);
			default:
				throw new PolicyRefusal(method);
		}
	}

	/**
	 * The Agent's tabs that are targets: those loaded. One not loaded yet
	 * has no page to name (`BrowserTab.unloaded`), and is one once it loads.
	 */
	private targets(): readonly BrowserTab[] {
		return this.browser.tabs().filter((tab) => tab.unloaded === undefined);
	}

	/**
	 * A tab by Chromium's id, only among this Agent's. Any other id —
	 * DevHub's own windows' included — is not found, because it is not here.
	 */
	private async tabByTarget(targetId: unknown): Promise<BrowserTab> {
		if (typeof targetId === "string") {
			for (const tab of this.targets()) {
				if ((await targetIdOf(tab)) === targetId) return tab;
			}
		}
		throw new Error("No target with given id found");
	}

	private async info(tab: BrowserTab): Promise<Record<string, unknown>> {
		const opener = this.targets().find((one) => one.id === tab.openerId);
		return {
			targetId: await targetIdOf(tab),
			type: "page",
			title: tab.contents.getTitle(),
			url: tab.contents.getURL() || "about:blank",
			attached: this.attached.has(tab.id),
			canAccessOpener: false,
			browserContextId: CONTEXT_ID,
			...(opener === undefined ? {} : { openerId: await targetIdOf(opener) }),
		};
	}

	/** Attach to one tab: a page session, announced when `announce`. */
	private async attach(tab: BrowserTab, announce = true): Promise<string> {
		const existing = this.attached.get(tab.id);
		if (existing !== undefined) return existing;
		const sessionId = randomUUID().replaceAll("-", "").toUpperCase();
		this.attached.set(tab.id, sessionId);
		const client = tab.mux.open((method, params, child) => {
			if (child === undefined) {
				this.out({ method, params, sessionId });
				return;
			}
			if (method === "Target.attachedToTarget") {
				const childId = params["sessionId"];
				const info = params["targetInfo"] as { type?: string } | undefined;
				// A popup is a tab of the browser's own, announced as one
				// (`onTabAdded`, with its opener): Chromium's attaching it to
				// its opener's session too would make it two pages, the
				// second paused for a debugger nobody resumes.
				if (info?.type === "page" && typeof childId === "string") {
					void client
						.send("Runtime.runIfWaitingForDebugger", {}, childId)
						.catch(() => undefined)
						.finally(() => {
							void client
								.send("Target.detachFromTarget", { sessionId: childId })
								.catch(() => undefined);
						});
					return;
				}
				if (typeof childId === "string") {
					this.sessions.set(childId, { tab, client, child: childId });
				}
			}
			if (method === "Target.detachedFromTarget") {
				const childId = params["sessionId"];
				if (typeof childId === "string") this.sessions.delete(childId);
			}
			// A child's own events carry the child's id, which is the id the
			// client knows it by (it learned it from the parent's
			// `attachedToTarget`).
			this.out({ method, params, sessionId: child });
		});
		this.sessions.set(sessionId, { tab, client });
		const targetInfo = await this.info(tab);
		if (announce) {
			this.out({
				method: "Target.attachedToTarget",
				params: {
					sessionId,
					targetInfo: { ...targetInfo, attached: true },
					waitingForDebugger: false,
				},
			});
		}
		return sessionId;
	}

	private detachTab(tab: BrowserTab): void {
		const sessionId = this.attached.get(tab.id);
		if (sessionId === undefined) return;
		this.attached.delete(tab.id);
		for (const [id, session] of [...this.sessions]) {
			if (session.tab === tab) this.sessions.delete(id);
		}
		this.out({
			method: "Target.detachedFromTarget",
			params: { sessionId, targetId: tab.targetId },
		});
	}
}

/** An Electron cookie, as CDP's `Network.Cookie`. */
function cdpCookie(cookie: Electron.Cookie): Record<string, unknown> {
	const value = `${cookie.name}=${cookie.value}`;
	return {
		name: cookie.name,
		value: cookie.value,
		domain: cookie.domain ?? "",
		path: cookie.path ?? "/",
		expires: cookie.expirationDate ?? -1,
		size: value.length,
		httpOnly: cookie.httpOnly ?? false,
		secure: cookie.secure ?? false,
		session: cookie.session ?? true,
		...(cookie.sameSite === "unspecified" || cookie.sameSite === undefined
			? {}
			: {
					sameSite:
						cookie.sameSite === "no_restriction"
							? "None"
							: cookie.sameSite === "lax"
								? "Lax"
								: "Strict",
				}),
	};
}

/** A CDP `CookieParam`, as Electron sets one. */
function electronCookie(raw: unknown): Electron.CookiesSetDetails {
	const cookie = (raw ?? {}) as Record<string, unknown>;
	const domain =
		typeof cookie["domain"] === "string" ? cookie["domain"] : undefined;
	const secure = cookie["secure"] === true;
	const url =
		typeof cookie["url"] === "string"
			? cookie["url"]
			: `${secure ? "https" : "http"}://${(domain ?? "localhost").replace(/^\./u, "")}${typeof cookie["path"] === "string" ? cookie["path"] : "/"}`;
	const sameSite = cookie["sameSite"];
	return {
		url,
		name: typeof cookie["name"] === "string" ? cookie["name"] : "",
		value: typeof cookie["value"] === "string" ? cookie["value"] : "",
		...(domain === undefined ? {} : { domain }),
		...(typeof cookie["path"] === "string" ? { path: cookie["path"] } : {}),
		secure,
		httpOnly: cookie["httpOnly"] === true,
		...(typeof cookie["expires"] === "number" && cookie["expires"] > 0
			? { expirationDate: cookie["expires"] }
			: {}),
		...(sameSite === "None"
			? { sameSite: "no_restriction" as const }
			: sameSite === "Lax"
				? { sameSite: "lax" as const }
				: sameSite === "Strict"
					? { sameSite: "strict" as const }
					: {}),
	};
}

export { refusedMethodMessage };
