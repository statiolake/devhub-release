/**
 * The CDP endpoint: a browser-level DevTools endpoint DevHub synthesises over
 * its pages' `webContents.debugger`, so Playwright (`connectOverCDP`, and
 * Playwright MCP's `--cdp-endpoint`) can drive an Agent's browser
 * (`docs/browser.md`, "How Agents drive it: the CDP endpoint").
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
 *   included — is masked first (`secrets/handedOut.ts`).
 * - **Targets.** The Agent's tabs that are loaded (`targets`). A tab kept
 *   from the last run and not loaded yet (`BrowserTab.unloaded`) is none:
 *   it has no page for a debugger, and a connection's auto-attach must not
 *   load every tab of the last run. Once it loads (the person shows it, or
 *   the Agent reaches it by a verb, `WorkspaceBrowser.ready`) it arrives as
 *   a new tab does (`onTabAdded`).
 */

import { listenOnLoopback, LOOPBACK } from "../loopback.js";
import type { BrowserTabId } from "../../model/browserTabId.js";
import type { AgentId } from "../../model/ids.js";
import { isStringList } from "../../model/record.js";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { handedOut } from "../secrets/handedOut.js";
import { act, agentCommand, type Doing, type AgentAct } from "./agentAct.js";
import { typedLength } from "./audit.js";
import { electronCookie, outsideCookie } from "./cookieShapes.js";
import { PROTOCOL_VERSION, type MuxClient } from "./debuggerMux.js";
import { filesToHand, type PageFile } from "./pageFile.js";
import {
	NotAllowed,
	PolicyRefusal,
	draggedFiles,
	DOWNLOADS_PLACE,
} from "./policy.js";
import { targetIdOf, type WorkspaceBrowser, type BrowserTab } from "./types.js";
import { acceptWebSocket, type WebSocketConnection } from "./websocket.js";
import { Refusal } from "../../model/refusal.js";
import { failureText } from "../../model/failure.js";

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
	browserFor(agentId: AgentId): WorkspaceBrowser | undefined;
	/** The product line, as `Browser.getVersion` says it. */
	readonly version: { readonly product: string; readonly jsVersion: string };
}

export class CdpEndpoint {
	private server: Server | undefined;
	private port = 0;
	private readonly tokens = new Map<string, AgentId>();
	private readonly connections = new Map<AgentId, Set<WebSocketConnection>>();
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
			if (token === undefined) {
				socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
				return;
			}
			const agentId = this.tokens.get(token);
			const browser =
				agentId === undefined ? undefined : this.options.browserFor(agentId);
			if (agentId === undefined || browser === undefined) {
				refuseUpgrade(socket, URL_GONE);
				return;
			}
			act(
				browser,
				{
					agentId,
					road: "cdp",
					action: "connect",
					person: "goes on",
					quiet: true,
				},
				async () => {
					const connection = acceptWebSocket(request, socket, head);
					if (connection !== undefined)
						this.serve(agentId, browser, connection);
				},
			).catch((failure: unknown) => {
				refuseUpgrade(socket, failureText(failure));
			});
		});
		this.server = server;
		this.port = await listenOnLoopback(server);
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
		if (remote !== LOOPBACK && remote !== `::ffff:${LOOPBACK}`)
			return undefined;
		const host = request.headers.host;
		if (
			host !== `${LOOPBACK}:${String(this.port)}` &&
			host !== `localhost:${String(this.port)}`
		)
			return undefined;
		const match = /^\/devtools\/browser\/([0-9a-f]{32})$/u.exec(
			request.url ?? "",
		);
		return match?.[1];
	}

	/** The Agent's endpoint URL, minting its token the first time. */
	async endpointFor(agentId: AgentId): Promise<string> {
		const port = await this.listen();
		let token = [...this.tokens].find(([, owner]) => owner === agentId)?.[0];
		if (token === undefined) {
			token = randomBytes(16).toString("hex");
			this.tokens.set(token, agentId);
		}
		return `ws://${LOOPBACK}:${String(port)}/devtools/browser/${token}`;
	}

	/** The Agents with a token or a connection. */
	agents(): AgentId[] {
		return [...new Set([...this.tokens.values(), ...this.connections.keys()])];
	}

	/** `agentId`'s token goes, and its connections close, told `why`. */
	revoke(agentId: AgentId, why: Disconnected): void {
		for (const [token, owner] of [...this.tokens]) {
			if (owner === agentId) this.tokens.delete(token);
		}
		for (const connection of this.connections.get(agentId) ?? []) {
			connection.close(1008, DISCONNECTED[why]);
		}
		this.connections.delete(agentId);
	}

	close(): void {
		for (const agentId of [...this.connections.keys()])
			this.revoke(agentId, "quit");
		this.server?.close();
		this.server = undefined;
	}

	private serve(
		agentId: AgentId,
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
		);
		connection.onClose(() => {
			set.delete(connection);
			session.dispose();
			browser.control.connectionClosed();
		});
	}
}

/** What a client is told whose URL's token is no Agent's now. */
const URL_GONE =
	"この CDP の URL はもう使えない (ブラウザの許可が外れたか、そのエージェントが終わった)。同じ URL で繰り返さず、'devhub --tell browser cdp-endpoint' で今の URL を取り直す。許可がなければ、頼み方をその答えが言う。";

/** An upgrade refused, with why as its body: Playwright prints it with its error. */
function refuseUpgrade(socket: Duplex, why: string): void {
	const body = Buffer.from(`${why}\n`, "utf8");
	socket.end(
		Buffer.concat([
			Buffer.from(
				`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${String(body.length)}\r\nConnection: close\r\n\r\n`,
			),
			body,
		]),
	);
}

/** Why an Agent's connections were closed (`CdpEndpoint.revoke`). */
export type Disconnected = "person" | "settings" | "ended" | "quit";

/** The same, as the program at the other end reads it: a close's reason holds 123 bytes. */
const DISCONNECTED: Readonly<Record<Disconnected, string>> = {
	person:
		"the person took a browser permission from this agent: see 'devhub --tell browser status'",
	settings:
		"the settings no longer give this agent a browser permission: see 'devhub --tell browser status'",
	ended: "the agent this endpoint was for has ended",
	quit: "DevHub is quitting",
};

/**
 * The commands to the browser itself that are acts of the Agent's, always
 * logged, and whether each waits while the person has the browser.
 */
const BROWSER_ACTS: Readonly<
	Record<string, Exclude<AgentAct["person"], "refused">>
> = {
	"Target.createTarget": "waits",
	"Target.closeTarget": "waits",
	"Target.activateTarget": "waits",
	"Storage.getCookies": "goes on",
	"Storage.setCookies": "waits",
	"Storage.clearCookies": "waits",
};

const DOWNLOADS_KEPT = `何も変えていない。${DOWNLOADS_PLACE}`;
const PERMISSIONS_KEPT =
	"サイトへの許可 (カメラ、通知など) はマスターが答えるもので、エージェントが代わりに答えることはできない。ページが求めれば、DevHub がマスターに聞く。";

interface PageSession {
	readonly tab: BrowserTab;
	readonly client: MuxClient;
	/** A child of the page (an OOPIF, a worker), by the debugger's own id. */
	readonly child?: string;
}

/** One CDP connection: its sessions, and the tabs it follows. */
export class CdpSession {
	private readonly agentId: AgentId;
	private readonly browser: WorkspaceBrowser;
	private readonly connection: WebSocketConnection;
	private readonly version: CdpEndpointOptions["version"];
	private readonly sessions = new Map<string, PageSession>();
	private readonly attached = new Map<BrowserTabId, string>();
	private autoAttach = false;
	/** The files of the drag under way: as the Agent named them, and as allowed. */
	private dragged:
		| { readonly asked: string; readonly files: readonly PageFile[] }
		| undefined;
	private readonly unsubscribe: Array<() => void> = [];

	constructor(
		agentId: AgentId,
		browser: WorkspaceBrowser,
		connection: WebSocketConnection,
		version: CdpEndpointOptions["version"],
	) {
		this.agentId = agentId;
		this.browser = browser;
		this.connection = connection;
		this.version = version;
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
		this.connection.send(JSON.stringify(handedOut.masked(message)));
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
			reply(await this.command(method, params, sessionId));
		} catch (failure) {
			fail(failureText(failure));
		}
	}

	/**
	 * One command the Agent sent. One to a page waits while the person has
	 * the browser, as do those that act on its tabs and cookies; the rest is
	 * how a client finds its way, logged only when refused or failed.
	 */
	private command(
		method: string,
		params: Record<string, unknown>,
		sessionId: string | undefined,
	): Promise<unknown> {
		const length = typedLength(method, params);
		const forBrowser = sessionId === undefined;
		return act(
			this.browser,
			{
				agentId: this.agentId,
				road: "cdp",
				action: method,
				...((method === "Page.navigate" || method === "Target.createTarget") &&
				typeof params["url"] === "string"
					? { target: params["url"] }
					: {}),
				...(length === undefined ? {} : { textLength: length }),
				label: method,
				person:
					forBrowser && BROWSER_ACTS[method] !== "waits" ? "goes on" : "waits",
				quiet: forBrowser && BROWSER_ACTS[method] === undefined,
			},
			async (doing) => {
				if (forBrowser) return this.browserCommand(method, params, doing);
				const session = this.sessions.get(sessionId);
				if (session === undefined)
					throw new Refusal(`No session with given id: ${sessionId}`);
				return this.pageCommand(session, method, params, doing);
			},
		);
	}

	private async pageCommand(
		session: PageSession,
		method: string,
		params: Record<string, unknown>,
		doing: Doing,
	): Promise<unknown> {
		doing.about(session.tab);
		// Every command here is the Agent's own.
		agentCommand(session.tab, method, params, session.child);
		doing.on(session.tab);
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
				throw new Refusal(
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
			if (!isStringList(files))
				throw new Refusal(
					"DOM.setFileInputFiles には files (パスのリスト) を渡す。",
				);
			await this.browser.sendFiles(session.tab, {
				paths: files,
				node,
				...(session.child === undefined ? {} : { cdpSession: session.child }),
			});
			return {};
		}
		// So do a drag's: asked for once, and dropped as allowed.
		const dragged = draggedFiles(method, params);
		if (dragged !== undefined) {
			await this.dragFiles(session, params, dragged);
			return {};
		}
		const { guard } = session.tab.mux;
		const fills = guard.fills();
		const answer = await guard.sending(method, params, session.child, () =>
			session.client.send(method, params, session.child),
		);
		// A secret was filled in while it was under way.
		if (guard.filledSince(fills)) throw guard.lockedPage();
		return answer;
	}

	/**
	 * A drag that carries files, over a page: the person allows them at its
	 * first event, as they allow an input's, and what they allowed is what
	 * that page is handed until the drop: another page in the tab is asked
	 * for anew.
	 */
	private async dragFiles(
		session: PageSession,
		params: Record<string, unknown>,
		named: readonly string[],
	): Promise<void> {
		const { guard } = session.tab.mux;
		const drag = () =>
			JSON.stringify([session.tab.id, guard.document(), named]);
		const asked = drag();
		if (this.dragged?.asked !== asked) {
			const files = await this.browser.allowFiles(session.tab, named);
			if (drag() !== asked)
				throw new Refusal(
					"承認を待つあいだにページが変わったため、ファイルは渡していない。今のページに渡すなら、ドラッグを dragEnter から始め直す。",
				);
			this.dragged = { asked, files };
		}
		const files = await filesToHand(this.dragged.files).catch(
			(error: unknown) => {
				// Not the files allowed any more: the drag begins anew, asked for.
				this.dragged = undefined;
				throw error;
			},
		);
		if (params["type"] === "drop" || params["type"] === "dragCancel")
			this.dragged = undefined;
		await session.tab.mux.devhub(
			"Input.dispatchDragEvent",
			{ ...params, data: { ...(params["data"] as object), files } },
			session.child,
		);
	}

	private async browserCommand(
		method: string,
		params: Record<string, unknown>,
		doing: Doing,
	): Promise<unknown> {
		switch (method) {
			case "Browser.getVersion":
				return {
					protocolVersion: PROTOCOL_VERSION,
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
				return {};
			case "Browser.setDownloadBehavior":
				// Playwright sends it as it connects, and gives up on an error.
				doing.unheeded(DOWNLOADS_KEPT);
				return {};
			case "Browser.grantPermissions":
			case "Browser.resetPermissions":
				throw new PolicyRefusal(
					method,
					`${method} は使えない。${PERMISSIONS_KEPT}`,
				);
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
				const tab = await this.browser.openTab(url, {
					disposition: "foreground",
					unkept: doing.unkept,
				});
				doing.on(tab);
				// The tab's arrival attached it (`onTabAdded`) when auto-attach is on.
				return { targetId: await targetIdOf(tab) };
			}
			case "Target.closeTarget": {
				const tab = await this.tabByTarget(params["targetId"]);
				doing.about(tab);
				this.browser.closeTab(tab.id);
				return { success: true };
			}
			case "Target.activateTarget": {
				const tab = await this.tabByTarget(params["targetId"]);
				doing.about(tab);
				this.browser.activate(tab.id);
				return {};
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
				await this.browser.setCookies(cookies.map(electronCookie));
				return {};
			}
			case "Storage.clearCookies":
				await this.browser.clearCookies();
				return {};
			case "Target.createBrowserContext":
				throw new NotAllowed(
					"DevHub のブラウザのプロファイルはマスターのもの 1 つだけで、新しいコンテキストは作れない。",
				);
			case "Browser.close":
				throw new NotAllowed(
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
			// The page's own events carry the session made here; a child's (an
			// iframe of another site, a worker) the debugger's id, which the
			// client learned from its parent's `attachedToTarget`.
			this.out({ method, params, sessionId: child ?? sessionId });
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
	return {
		...outsideCookie(cookie),
		size: `${cookie.name}=${cookie.value}`.length,
		session: cookie.session ?? true,
	};
}
