/**
 * DevHub's browser, as the app holds it: one `WorkspaceBrowser` per
 * Workspace, made the first time it is needed; the profile they share; the
 * on/off switch for Agents' access; the audit log; each Agent's CLI driver;
 * the CDP endpoint; and the right area's page for each (`docs/browser.md`).
 *
 * **On and off.** One switch per Workspace, off when DevHub starts and for a
 * new Workspace, and kept nowhere: on in one Workspace gives no Agent of
 * another one anything. Off stops that Workspace's Agents at once — a command in flight
 * is refused at its next step, a held CDP command is refused, every CDP
 * connection is closed, an `ask` is answered — and nothing else changes:
 * every tab, page, session and incognito tab stays exactly as it is, and the
 * person goes on using them. On again, Agents find the same tabs.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
	CHANNELS,
	type BrowserChromeWire,
	type SideAction,
	type SideWire,
} from "../../ipc/contract.js";
import type { SideTab } from "../../model/sideArea.js";
import { electron } from "../electron.js";
import { AuditLog } from "./audit.js";
import { CdpEndpoint } from "./cdpEndpoint.js";
import { NotTheAgentsTurn, OFF_MESSAGE } from "./control.js";
import {
	BrowserDriver,
	type BrowserCommand,
	type DriverAnswer,
} from "./driver.js";
import { browserSession, handlePermissions, originOf } from "./session.js";
import type { BrowserTab } from "./types.js";
import { WorkspaceBrowserImpl } from "./workspaceBrowser.js";

export interface BrowserHostPorts {
	readonly userData: string;
	/** The window, to lay pages into and to tell the right area's pages. */
	shell(): BrowserHostShell | undefined;
	/** Which tab a Workspace's right area is on (the model's). */
	sideTab(workspaceId: string): SideTab;
	/** Show a Workspace's right area on a tab, the keys in it on `focus`. */
	showSide(workspaceId: string, tab: SideTab, focus: boolean): void;
	/** The keys into the browser's page (`chrome` false) or its toolbar. */
	keysTo(workspaceId: string, part: "page" | "chrome"): void;
	/** The right area's chrome measured: lay the page under it. */
	chromeMeasured(workspaceId: string, height: number): void;
	workspaceExists(workspaceId: string): boolean;
	agentName(agentId: string): string;
	workspaceOfAgent(agentId: string): string | undefined;
	/** Something the person asked for by a key failed: say it to them. */
	failed(error: unknown): void;
}

/** What the host needs of the window. */
export interface BrowserHostShell {
	readonly window: Electron.BrowserWindow;
	sideContents(workspaceId: string): Electron.WebContents | undefined;
	/** The Workspaces whose right area has a page, a browser of theirs or not. */
	sideWorkspaces(): readonly string[];
	sideOf(contents: Electron.WebContents): string | undefined;
	browserPageFocused(workspaceId: string): void;
}

interface Prompt {
	readonly id: number;
	readonly kind: "permission" | "external";
	readonly origin: string;
	readonly permission?: string;
	readonly url?: string;
	readonly answer: (allow: boolean, remember: boolean) => void;
}

interface Stored {
	permissions?: Record<string, Record<string, boolean>>;
}

export class BrowserHost {
	private readonly ports: BrowserHostPorts;
	private readonly browsers = new Map<string, WorkspaceBrowserImpl>();
	private readonly drivers = new Map<string, BrowserDriver>();
	private readonly prompts = new Map<string, Prompt[]>();
	private readonly audit: AuditLog;
	private readonly storePath: string;
	private stored: Stored;
	/** The Workspaces whose Agents may use their browser: this run only. */
	private readonly agentsOnIn = new Set<string>();
	private nextPrompt = 1;
	private nextIncognito = 1;
	private session: Electron.Session | undefined;
	readonly endpoint: CdpEndpoint;

	constructor(ports: BrowserHostPorts) {
		this.ports = ports;
		this.storePath = join(ports.userData, "browser.json");
		this.stored = this.read();
		this.audit = new AuditLog(join(ports.userData, "browser-audit.jsonl"));
		this.endpoint = new CdpEndpoint({
			browserFor: (agentId) => {
				const workspaceId = ports.workspaceOfAgent(agentId);
				return workspaceId === undefined
					? undefined
					: this.browser(workspaceId);
			},
			version: {
				product: `Chrome/${process.versions.chrome ?? "0"}`,
				jsVersion: process.versions.v8,
			},
		});
	}

	// ------------------------------------------------------------- on and off

	/** Whether a Workspace's Agents may use its browser. */
	agentsOn(workspaceId: string): boolean {
		return this.agentsOnIn.has(workspaceId);
	}

	/**
	 * A Workspace's Agents' access, on or off. Off: that browser's control
	 * switches off (in-flight commands and scripts stop at their next step,
	 * held ones are refused, an ask is answered) and that Workspace's Agents'
	 * CDP connections close. Other Workspaces and the tabs are not touched.
	 */
	setAgentsOn(workspaceId: string, on: boolean): void {
		if (this.agentsOn(workspaceId) === on) return;
		if (on) this.agentsOnIn.add(workspaceId);
		else this.agentsOnIn.delete(workspaceId);
		const browser = this.browsers.get(workspaceId);
		if (on) browser?.control.switchOn();
		else browser?.control.switchOff();
		if (!on) {
			for (const agentId of this.endpoint.agents()) {
				if (this.ports.workspaceOfAgent(agentId) === workspaceId)
					this.endpoint.revoke(agentId);
			}
		}
		this.publish(workspaceId);
	}

	/** `Cmd+Q Cmd+T`: take over a Workspace's browser, or hand it back. */
	toggleTakeOver(workspaceId: string): void {
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined) return;
		browser.control.toggle();
	}

	// ------------------------------------------------------------ browsers

	/** A Workspace's browser, made the first time it is asked for. */
	browser(workspaceId: string): WorkspaceBrowserImpl {
		const known = this.browsers.get(workspaceId);
		if (known !== undefined) return known;
		const browser = new WorkspaceBrowserImpl({
			workspaceId,
			session: this.profile(),
			incognitoSession: () => {
				const name = `devhub-incognito-${String(this.nextIncognito)}`;
				this.nextIncognito += 1;
				const session = electron.session.fromPartition(name);
				this.configureIncognito(session);
				return session;
			},
			audit: this.audit,
			agentsOn: this.agentsOn(workspaceId),
			parkIn: () => this.ports.shell()?.window,
			changed: () => this.publish(workspaceId),
			external: (tab, url) => this.external(workspaceId, tab, url),
			keys: (tab, event, input) => this.keys(workspaceId, tab, event, input),
			personInput: () => {
				browser.control.personInput();
			},
		});
		this.browsers.set(workspaceId, browser);
		browser.onTabAdded((tab) => {
			tab.contents.on("focus", () => {
				this.ports.shell()?.browserPageFocused(workspaceId);
			});
		});
		return browser;
	}

	/** A Workspace closed: its tabs go with it. */
	forget(workspaceId: string): void {
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined) return;
		this.browsers.delete(workspaceId);
		this.agentsOnIn.delete(workspaceId);
		const window = this.ports.shell()?.window;
		if (window !== undefined) browser.unplace(window);
		browser.dispose();
	}

	private profile(): Electron.Session {
		this.session ??= browserSession({
			askPermission: (contents, permission, origin) =>
				this.askPermission(contents, permission, origin),
			rememberedPermission: (origin, permission) =>
				this.stored.permissions?.[origin]?.[permission],
			download: (contents, item, path) => {
				for (const browser of this.browsers.values()) {
					if (browser.tabs().some((tab) => tab.contents === contents)) {
						browser.trackDownload(item, path);
					}
				}
			},
		});
		return this.session;
	}

	/** An incognito profile asks and downloads as the kept one does, and remembers nothing. */
	private configureIncognito(session: Electron.Session): void {
		session.setUserAgent(this.profile().getUserAgent());
		// The kept profile's fixed answers; nothing remembered, since nothing
		// of an incognito profile is kept.
		handlePermissions(
			session,
			(contents, permission, origin) =>
				this.askPermission(contents, permission, origin),
			() => undefined,
		);
	}

	// -------------------------------------------------------- the window

	/** What the window lays out: each Workspace's tab in front. */
	pages(): {
		place(
			workspaceId: string,
			window: Electron.BrowserWindow,
			rect: Electron.Rectangle,
			visible: boolean,
		): void;
		contents(workspaceId: string): Electron.WebContents | undefined;
		unplace(workspaceId: string, window: Electron.BrowserWindow): void;
	} {
		return {
			place: (workspaceId, window, rect, visible) => {
				this.browsers.get(workspaceId)?.place(window, rect, visible);
			},
			contents: (workspaceId) =>
				this.browsers.get(workspaceId)?.activeTab()?.contents,
			unplace: (workspaceId, window) => {
				this.browsers.get(workspaceId)?.unplace(window);
			},
		};
	}

	/** The right area's pages: what they draw, and what they do. */
	install(
		handle: (
			channel: string,
			listener: (
				event: Electron.IpcMainInvokeEvent,
				...args: never[]
			) => unknown,
		) => void,
		receive: (
			channel: string,
			listener: (event: Electron.IpcMainEvent, ...args: never[]) => void,
		) => void,
	): void {
		handle(CHANNELS.getSide, (event) => {
			const workspaceId = this.ports.shell()?.sideOf(event.sender);
			if (workspaceId === undefined)
				throw new Error("this page is not a right area's");
			return this.side(workspaceId);
		});
		handle(CHANNELS.sideAct, async (event, action: SideAction) => {
			const workspaceId = this.ports.shell()?.sideOf(event.sender);
			if (workspaceId === undefined)
				throw new Error("this page is not a right area's");
			await this.act(workspaceId, action);
		});
		receive(CHANNELS.sideChromeHeight, (event, height: number) => {
			const workspaceId = this.ports.shell()?.sideOf(event.sender);
			if (workspaceId === undefined || typeof height !== "number") return;
			this.ports.chromeMeasured(workspaceId, height);
		});
	}

	/**
	 * Tell every right area's page what it draws: each that has a page, not
	 * only each whose browser has been made — a Workspace with no tab open
	 * yet has no browser, and its switch must still say on once switched on.
	 */
	publishAll(): void {
		for (const workspaceId of new Set([
			...this.browsers.keys(),
			...(this.ports.shell()?.sideWorkspaces() ?? []),
		]))
			this.publish(workspaceId);
	}

	/** Tell one right area's page what it draws, if it has a page. */
	publish(workspaceId: string): void {
		const contents = this.ports.shell()?.sideContents(workspaceId);
		if (contents === undefined || contents.isDestroyed()) return;
		contents.send(CHANNELS.sideChanged, this.side(workspaceId));
	}

	/** What a right area's page draws. */
	side(workspaceId: string): SideWire {
		return {
			workspaceId,
			tab: this.ports.sideTab(workspaceId),
			terminal: true,
			browser: this.chrome(workspaceId),
		};
	}

	private chrome(workspaceId: string): BrowserChromeWire {
		const browser = this.browsers.get(workspaceId);
		const agentsOn = this.agentsOn(workspaceId);
		if (browser === undefined) {
			return {
				agentsOn,
				holder: "agent",
				driving: false,
				connections: 0,
				tabs: [],
				url: "",
				title: "",
				loading: false,
				canGoBack: false,
				canGoForward: false,
				downloads: [],
			};
		}
		const state = browser.control.state();
		const active = browser.activeTab();
		const actor = browser.tabs().find((tab) => tab.actor !== undefined)?.actor;
		const prompt = this.prompts.get(workspaceId)?.[0];
		return {
			agentsOn,
			holder: state.holder,
			driving: state.driving,
			...(actor === undefined ? {} : { actor }),
			...(state.lastAction === undefined
				? {}
				: { lastAction: state.lastAction }),
			...(state.ask === undefined ? {} : { ask: state.ask.text }),
			connections: state.connections,
			tabs: browser.tabs().map((tab) => ({
				id: tab.id,
				title: tab.contents.isDestroyed() ? "" : tab.contents.getTitle(),
				url: tab.contents.isDestroyed() ? "" : tab.contents.getURL(),
				loading: !tab.contents.isDestroyed() && tab.contents.isLoading(),
				incognito: tab.incognito,
				...(tab.actor === undefined || !state.driving
					? {}
					: { actor: tab.actor }),
			})),
			...(active === undefined ? {} : { activeTab: active.id }),
			url: active?.contents.getURL() ?? "",
			title: active?.contents.getTitle() ?? "",
			loading: active?.contents.isLoading() ?? false,
			canGoBack: active?.contents.navigationHistory.canGoBack() ?? false,
			canGoForward: active?.contents.navigationHistory.canGoForward() ?? false,
			...(prompt === undefined
				? {}
				: {
						prompt:
							prompt.kind === "permission"
								? {
										id: prompt.id,
										kind: "permission" as const,
										origin: prompt.origin,
										permission: prompt.permission ?? "",
									}
								: {
										id: prompt.id,
										kind: "external" as const,
										url: prompt.url ?? "",
									},
					}),
			downloads: browser.downloads().map((one) => ({
				id: one.id,
				name: basename(one.path),
				state: one.state,
				received: one.received,
				total: one.total,
			})),
		};
	}

	// ----------------------------------------------------------- the person

	/** Something the person did in a right area's page. */
	async act(workspaceId: string, action: SideAction): Promise<void> {
		if (action.kind === "show-tab") {
			this.ports.showSide(workspaceId, action.tab, true);
			if (action.tab === "browser") this.browser(workspaceId);
			this.publish(workspaceId);
			return;
		}
		if (action.kind === "start-terminal") {
			this.ports.showSide(workspaceId, "terminal", true);
			return;
		}
		if (action.kind === "agents-on") {
			this.setAgentsOn(workspaceId, action.on);
			return;
		}
		const browser = this.browser(workspaceId);
		const tab = browser.activeTab();
		switch (action.kind) {
			case "navigate": {
				const url = personUrl(action.url);
				if (url === undefined)
					throw new Error(
						`${action.url} is not an address DevHub's browser can open.`,
					);
				if (tab === undefined) await browser.openTab(url);
				else void tab.contents.loadURL(url).catch(() => undefined);
				return;
			}
			case "back":
				tab?.contents.navigationHistory.goBack();
				return;
			case "forward":
				tab?.contents.navigationHistory.goForward();
				return;
			case "reload":
				tab?.contents.reload();
				return;
			case "stop":
				tab?.contents.stop();
				return;
			case "select-tab":
				browser.activate(action.id);
				return;
			case "close-tab":
				browser.closeTab(action.id);
				return;
			case "new-tab":
				await browser.openTab("about:blank", { incognito: action.incognito });
				this.ports.keysTo(workspaceId, "chrome");
				this.focusAddress(workspaceId);
				return;
			case "move-tab":
				browser.move(action.id, action.index);
				return;
			case "take-over":
				browser.control.takeOver();
				return;
			case "hand-back":
				browser.control.handBack();
				return;
			case "decline":
				browser.control.decline(action.words);
				return;
			case "answer-prompt": {
				const queue = this.prompts.get(workspaceId) ?? [];
				const index = queue.findIndex((one) => one.id === action.id);
				if (index < 0) return;
				const [prompt] = queue.splice(index, 1);
				prompt!.answer(action.allow, action.remember);
				this.publish(workspaceId);
				return;
			}
			case "show-download": {
				const download = browser
					.downloads()
					.find((one) => one.id === action.id);
				if (download !== undefined)
					electron.shell.showItemInFolder(download.path);
				return;
			}
			case "focus-page":
				this.ports.keysTo(workspaceId, "page");
				return;
			case "open-in-system-browser":
				await this.toSystemBrowser(tab);
				return;
		}
	}

	/**
	 * A link clicked somewhere in DevHub, opened in this Workspace's browser:
	 * a new tab, in front, on the full session (`docs/browser.md`). Only a
	 * web page: any other scheme is the system's (`opensInTheBrowser`).
	 */
	async openLink(workspaceId: string, url: string): Promise<void> {
		if (!opensInTheBrowser(url))
			throw new Error(`${url} is not a web page DevHub's browser can open.`);
		await this.browser(workspaceId).openTab(url);
		this.publish(workspaceId);
	}

	/**
	 * システムブラウザで開く: the page on screen handed to the system browser.
	 * A blank tab, or none, has nothing to hand over: said, not ignored.
	 */
	private async toSystemBrowser(tab: BrowserTab | undefined): Promise<void> {
		const url =
			tab === undefined || tab.contents.isDestroyed()
				? ""
				: tab.contents.getURL();
		if (url === "" || url.startsWith("about:"))
			throw new Error("This tab shows no page to open in the system browser.");
		await electron.shell.openExternal(url);
	}

	private focusAddress(workspaceId: string): void {
		this.ports
			.shell()
			?.sideContents(workspaceId)
			?.send(CHANNELS.sideFocusAddress);
	}

	/** A site asks for a permission: the person answers, in the pane of the tab that asked. */
	private askPermission(
		contents: Electron.WebContents,
		permission: string,
		origin: string,
	): Promise<boolean> {
		const workspaceId = [...this.browsers].find(([, browser]) =>
			browser.tabs().some((tab) => tab.contents === contents),
		)?.[0];
		if (workspaceId === undefined) return Promise.resolve(false);
		return new Promise((resolve) => {
			const queue = this.prompts.get(workspaceId) ?? [];
			queue.push({
				id: this.nextPrompt++,
				kind: "permission",
				origin,
				permission,
				answer: (allow, remember) => {
					if (remember && contents.session === this.session) {
						const permissions = { ...(this.stored.permissions ?? {}) };
						permissions[origin] = {
							...(permissions[origin] ?? {}),
							[permission]: allow,
						};
						this.stored = { ...this.stored, permissions };
						this.write();
					}
					resolve(allow);
				},
			});
			this.prompts.set(workspaceId, queue);
			this.publish(workspaceId);
		});
	}

	/**
	 * A page asks to leave for another scheme. Followed by an Agent (one is
	 * driving): refused, and the Agent's next answer says nothing of it; by
	 * the person: asked.
	 */
	private external(workspaceId: string, _tab: BrowserTab, url: string): void {
		const browser = this.browsers.get(workspaceId);
		if (browser !== undefined && browser.control.state().driving) return;
		const queue = this.prompts.get(workspaceId) ?? [];
		queue.push({
			id: this.nextPrompt++,
			kind: "external",
			origin: originOf(url),
			url,
			answer: (allow) => {
				if (allow) void electron.shell.openExternal(url);
			},
		});
		this.prompts.set(workspaceId, queue);
		this.publish(workspaceId);
	}

	/**
	 * The keys the pane answers over a page, as a browser does: the address,
	 * reload, stop, history, tabs, and the Mac's editing keys (DevHub's menu
	 * registers none, `menu.ts`). A key the chord layer took is not seen.
	 */
	private keys(
		workspaceId: string,
		tab: BrowserTab,
		event: Electron.Event,
		input: Electron.Input,
	): void {
		if (input.type !== "keyDown") return;
		if ((event as { defaultPrevented?: boolean }).defaultPrevented) return;
		const mac = process.platform === "darwin";
		const command = mac ? input.meta : input.control;
		const key = input.key.toLowerCase();
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined) return;
		const take = (run: () => void): void => {
			event.preventDefault();
			run();
		};
		if (command && !input.shift && !input.alt && key === "l") {
			return take(() => {
				this.ports.keysTo(workspaceId, "chrome");
				this.focusAddress(workspaceId);
			});
		}
		if (command && !input.alt && key === "r")
			return take(() => tab.contents.reload());
		if (input.key === "Escape" && tab.contents.isLoading())
			return take(() => tab.contents.stop());
		if (command && input.shift && !input.alt && key === "o")
			return take(() => {
				void this.toSystemBrowser(tab).catch((error: unknown) => {
					this.ports.failed(error);
				});
			});
		if (command && !input.shift && !input.alt && key === "w")
			return take(() => browser.closeTab(tab.id));
		if (command && !input.shift && !input.alt && key === "t")
			return take(
				() => void this.act(workspaceId, { kind: "new-tab", incognito: false }),
			);
		if (command && input.shift && !input.alt && key === "n")
			return take(
				() => void this.act(workspaceId, { kind: "new-tab", incognito: true }),
			);
		if (input.control && input.key === "Tab") {
			const tabs = browser.tabs();
			const index = tabs.indexOf(tab);
			const next =
				tabs[(index + (input.shift ? tabs.length - 1 : 1)) % tabs.length];
			if (next !== undefined) return take(() => browser.activate(next.id));
		}
		const back = mac
			? input.meta && input.key === "["
			: input.alt && input.key === "ArrowLeft";
		const forward = mac
			? input.meta && input.key === "]"
			: input.alt && input.key === "ArrowRight";
		if (back) return take(() => tab.contents.navigationHistory.goBack());
		if (forward) return take(() => tab.contents.navigationHistory.goForward());
		if (mac && input.meta && !input.alt && !input.control) {
			const editing: Record<string, () => void> = {
				c: () => tab.contents.copy(),
				x: () => tab.contents.cut(),
				v: () => tab.contents.paste(),
				a: () => tab.contents.selectAll(),
				z: () => (input.shift ? tab.contents.redo() : tab.contents.undo()),
			};
			const run = editing[key];
			if (run !== undefined) return take(run);
		}
	}

	// ------------------------------------------------------------ the Agents

	/**
	 * One `devhub --tell browser` verb, for an Agent: on its Workspace's
	 * browser, through its own driver. Refused while the browser is switched
	 * off for Agents.
	 */
	async run(
		agentId: string,
		command: BrowserCommand,
		caller: { readonly local: boolean; readonly cwd: string },
	): Promise<DriverAnswer> {
		const workspaceId = this.ports.workspaceOfAgent(agentId);
		if (workspaceId === undefined)
			throw new NotTheAgentsTurn(
				`agent ${agentId} is in no workspace: DevHub's browser belongs to a workspace, and only that workspace's agents may use it, once the person switches it on there.`,
			);
		if (!this.ports.workspaceExists(workspaceId))
			throw new NotTheAgentsTurn(
				`workspace ${workspaceId} has no browser: it is gone. DevHub's browser belongs to a workspace, and only that workspace's agents may use it.`,
			);
		const browser = this.browser(workspaceId);
		if (command.verb === "cdp-endpoint") {
			if (!caller.local)
				throw new Error(
					"the CDP endpoint is on this Mac only, and you run on a host: use the 'devhub --tell browser' verbs, which work everywhere.",
				);
			if (!this.agentsOn(workspaceId)) throw new NotTheAgentsTurn(OFF_MESSAGE);
			const url = await this.endpoint.endpointFor(agentId);
			return {
				message: `### Result\n${url}\nYour own endpoint: give it to Playwright's connectOverCDP (or Playwright MCP's --cdp-endpoint). It drives this workspace's browser only, and closes when the person switches this workspace's browser off for agents (each workspace has its own switch, off whenever DevHub starts).`,
				data: { endpoint: url },
			};
		}
		if (command.verb === "ask") {
			if (!this.agentsOn(workspaceId)) throw new NotTheAgentsTurn(OFF_MESSAGE);
			// The person is asked where they will see it: the right area, on ブラウザ.
			this.ports.showSide(workspaceId, "browser", false);
		}
		const passive = command.verb === "status" || command.verb === "log";
		if (!passive && browser.control.isOff()) {
			this.audit.record({
				agentId,
				road: "cli",
				action: command.verb,
				outcome: "refused",
				detail: "switched off",
			});
			throw new NotTheAgentsTurn(OFF_MESSAGE);
		}
		let driver = this.drivers.get(agentId);
		if (driver === undefined) {
			driver = new BrowserDriver(browser, () =>
				browser.control.isOff() ? OFF_MESSAGE : undefined,
			);
			this.drivers.set(agentId, driver);
		}
		try {
			return await driver.run(command, {
				agentId,
				agentName: this.ports.agentName(agentId),
				local: caller.local,
				cwd: caller.cwd,
			});
		} finally {
			setTimeout(() => {
				for (const tab of browser.tabs()) {
					if (!browser.control.state().driving)
						browser.setActor(tab, undefined);
				}
			}, 2_100).unref?.();
		}
	}

	/**
	 * What is still open: a Workspace's browser whose Workspace closed goes
	 * with its tabs; an Agent that went takes its driver and its CDP token.
	 */
	prune(workspaces: ReadonlySet<string>, agents: ReadonlySet<string>): void {
		for (const workspaceId of [...this.browsers.keys()]) {
			if (!workspaces.has(workspaceId)) this.forget(workspaceId);
		}
		for (const agentId of [...this.drivers.keys()]) {
			if (!agents.has(agentId)) this.agentGone(agentId);
		}
	}

	/** An Agent went: its driver and its CDP token go too. */
	agentGone(agentId: string): void {
		this.drivers.get(agentId)?.dispose();
		this.drivers.delete(agentId);
		this.endpoint.revoke(agentId);
	}

	// ------------------------------------------------------------ the file

	private read(): Stored {
		if (!existsSync(this.storePath)) return {};
		try {
			const value = JSON.parse(readFileSync(this.storePath, "utf8")) as unknown;
			if (typeof value !== "object" || value === null) return {};
			// Only what is kept: an old `agentsOn` is dropped, since Agents'
			// access is per Workspace and off at every start.
			const { permissions } = value as Stored;
			return permissions === undefined ? {} : { permissions };
		} catch {
			return {};
		}
	}

	private write(): void {
		try {
			mkdirSync(this.ports.userData, { recursive: true });
			writeFileSync(
				this.storePath,
				`${JSON.stringify(this.stored, null, 2)}\n`,
				{ mode: 0o600 },
			);
		} catch {
			// The switch still holds for this run.
		}
	}
}

/** Whether a clicked link is a web page, for DevHub's browser to open. */
export function opensInTheBrowser(url: string): boolean {
	return /^https?:\/\//iu.test(url);
}

/**
 * What the person typed in the address, as a URL: one with a scheme as it
 * is, a host (a dot, no spaces) as https. Nothing else: DevHub's browser has
 * no search engine of its own to send words to.
 */
export function personUrl(typed: string): string | undefined {
	const text = typed.trim();
	if (text.length === 0) return undefined;
	if (/^(https?:\/\/|about:)/iu.test(text)) return text;
	if (
		/^localhost(:\d+)?(\/|$)/iu.test(text) ||
		/^127\.0\.0\.1(:\d+)?(\/|$)/u.test(text)
	)
		return `http://${text}`;
	if (!/\s/u.test(text) && /^[^/]+\.[^/]+/u.test(text))
		return `https://${text}`;
	return undefined;
}
