/**
 * Containers (`docs/browser.md`): which a new tab goes in, when a secret
 * one is made and unmade, and what an off kind refuses. The document's
 * webviews are stood in for; the real profiles are `test/browser`'s.
 */

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

class FakeContents extends EventEmitter {
	destroyed = false;
	constructor(readonly session: unknown) {
		super();
	}
	isDestroyed = () => this.destroyed;
	getType = () => "webview";
	// Its element's own empty page has loaded: the tab may be sent on.
	isLoadingMainFrame = () => false;
	getURL = () => "about:blank";
	setWindowOpenHandler = () => undefined;
	loadURL = (_url: string) => Promise.resolve();
	stop = () => undefined;
	navigationHistory = {
		clear: () => undefined,
		getActiveIndex: () => 0,
		getEntryAtIndex: () => undefined,
		removeEntryAtIndex: () => undefined,
	};
	getTitle = () => "";
	close = () => {
		this.destroyed = true;
	};
	debugger = { on: () => undefined, isAttached: () => false };
	ipc = new EventEmitter();
}

vi.mock("../electron.js", () => ({ electron: {} }));

/**
 * The window's document, stood in for: it makes the guest of every tab
 * main asks for (`guests`) and says when it is there (`attachGuest`), in the
 * session of the partition main decided, as `shell/pageHost/webviewLayer.ts`
 * does.
 */
const madeGuests = new WeakMap<object, Set<number>>();
function attachEveryGuest(
	impl: InstanceType<typeof WorkspaceBrowserImpl>,
	sessions: Map<string, unknown>,
): void {
	queueMicrotask(() => {
		// Each element's guest is made once, as the document makes it.
		const made = madeGuests.get(impl) ?? new Set<number>();
		madeGuests.set(impl, made);
		for (const guest of impl.guests()) {
			if (made.has(guest.tab)) continue;
			made.add(guest.tab);
			impl.attachGuest(
				guest.tab,
				new FakeContents(sessions.get(guest.partition)) as never,
			);
		}
	});
}

import {
	AgentBrowser,
	linkMenuTemplate,
	WorkspaceBrowserImpl,
	type BrowserFilePorts,
} from "./workspaceBrowser.js";

/** No file reaches a page in these tests. */
const NO_FILES: BrowserFilePorts = {
	approve: () => Promise.reject(new Error("not in this test")),
	personChooses: () => undefined,
};

function browser() {
	const state = { full: false };
	const cleared: unknown[] = [];
	const full = { name: "full" };
	const made: number[] = [];
	const sessions = new Map<string, unknown>([["persist:w1", full]]);
	const impl: InstanceType<typeof WorkspaceBrowserImpl> =
		new WorkspaceBrowserImpl({
			workspaceId: "w1",
			profile: {
				session: full as unknown as Electron.Session,
				partition: "persist:w1",
			},
			localProfile: () => {
				throw new Error("no local folder here");
			},
			incognitoProfile: (container) => {
				made.push(container);
				const session = {
					name: `secret-${String(container)}`,
					clearStorageData: () => {
						cleared.push(container);
						return Promise.resolve();
					},
					clearCache: () => Promise.resolve(),
				};
				const partition = `w1-secret-${String(container)}`;
				sessions.set(partition, session);
				return { session: session as unknown as Electron.Session, partition };
			},
			audit: {} as never,
			agentsOn: false,
			changed: () => attachEveryGuest(impl, sessions),
			onScreen: () => false,
			overlay: () => undefined,
			popupParent: () => undefined,
			external: () => undefined,
			keys: () => undefined,
			history: () => undefined,
			personInput: () => undefined,
			touched: () => undefined,
			operator: () => undefined,
			zoomFor: () => 1,
			zoomStep: () => undefined,
			files: NO_FILES,
		});
	return { impl, state, cleared, made };
}

describe("containers", () => {
	it("opens a tab in the full session when nothing else is asked", async () => {
		const { impl } = browser();
		expect((await impl.openTab("about:blank")).container).toBe(0);
	});

	it("gives each new secret container the smallest free number", async () => {
		const { impl } = browser();
		const one = await impl.openTab("about:blank", { incognito: true });
		const two = await impl.openTab("about:blank", { incognito: true });
		expect([one.container, two.container]).toEqual([1, 2]);
		impl.closeTab(one.id);
		const again = await impl.openTab("about:blank", { incognito: true });
		expect(again.container).toBe(1);
	});

	it("opens a new tab in the front tab's container, sharing its profile", async () => {
		const { impl, made } = browser();
		await impl.openTab("about:blank", { incognito: true });
		await impl.openTab("about:blank", { incognito: true });
		const front = await impl.openTab("about:blank", { container: 2 });
		const beside = await impl.openTab("about:blank");
		expect(beside.container).toBe(2);
		expect(beside.contents.session).toBe(front.contents.session);
		expect(made).toEqual([1, 2]);
	});

	it("destroys a secret container with its last tab only", async () => {
		const { impl, cleared } = browser();
		const a = await impl.openTab("about:blank", { incognito: true });
		const b = await impl.openTab("about:blank", { container: 1 });
		impl.closeTab(a.id);
		expect(cleared).toEqual([]);
		impl.closeTab(b.id);
		expect(cleared).toEqual([1]);
	});

	it("lets the person open any container, whatever the Agents' mode", async () => {
		const { impl, state } = browser();
		state.full = false;
		expect(
			(await impl.openTab("about:blank", { container: 0 })).container,
		).toBe(0);
		expect(
			(await impl.openTab("about:blank", { incognito: true })).container,
		).toBe(1);
	});

	describe("as an Agent sees it", () => {
		const ONE = { id: "agent-1", label: "Claude" };
		const TWO = { id: "agent-2", label: "Codex" };

		it("in Secret Only: the full session is out of reach, and a new tab goes in a container of its own", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.full, ONE);
			const mine = await impl.openTab("about:blank"); // the person's, full session
			expect(view.tabs()).toEqual([]);
			expect(view.activeTab()).toBeUndefined();
			await expect(
				view.openTab("about:blank", { named: "full" }),
			).rejects.toThrow(/ブラウザのモードが Full である必要がある/);
			const opened = await view.openTab("about:blank");
			expect(opened).toMatchObject({
				container: 1,
				owner: "Claude",
				containerName: "1",
			});
			expect(view.tabs().map((tab) => tab.id)).toEqual([opened.id]);
			// It cannot select or close what it cannot see.
			view.closeTab(mine.id);
			expect(impl.tabs().some((tab) => tab.id === mine.id)).toBe(true);
			expect(await view.cookies()).toEqual([]);
		});

		it("in Full: the full session is in reach, by its name", async () => {
			const { impl, state } = browser();
			state.full = true;
			const view = new AgentBrowser(impl, () => state.full, ONE);
			const mine = await impl.openTab("about:blank");
			expect(view.tabs().map((tab) => tab.id)).toEqual([mine.id]);
			expect(
				(await view.openTab("about:blank", { named: "full" })).container,
			).toBe(0);
		});

		it("follows the mode as it changes", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.full, ONE);
			await impl.openTab("about:blank");
			state.full = true;
			expect(view.tabs()).toHaveLength(1);
			state.full = false;
			expect(view.tabs()).toHaveLength(0);
		});

		it("names several containers of its own: one name is one container, `--incognito` a fresh one, and its own name before the colon is the same", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.full, ONE);
			const admin = await view.openTab("about:blank", { named: "admin" });
			const again = await view.openTab("about:blank", {
				named: "Claude:admin",
			});
			const guest = await view.openTab("about:blank", { named: "guest" });
			expect(again.container).toBe(admin.container);
			expect(guest.container).not.toBe(admin.container);
			const fresh = await view.openTab("about:blank", { incognito: true });
			expect(fresh.containerName).toBe("1");
			expect(
				new Set([admin, guest, fresh].map((tab) => tab.container)).size,
			).toBe(3);
			await expect(
				view.openTab("about:blank", { named: "Codex:admin" }),
			).rejects.toThrow(/はあなたのコンテナではない/);
			await expect(
				view.openTab("about:blank", { named: "a b" }),
			).rejects.toThrow(/コンテナの名前に使えるのは/);
		});

		it("never sees another Agent's containers nor the person's secret ones, even in Full; the person sees every tab, each saying whose it is", async () => {
			const { impl, state } = browser();
			state.full = true;
			const one = new AgentBrowser(impl, () => state.full, ONE);
			const two = new AgentBrowser(impl, () => state.full, TWO);
			const a = await one.openTab("about:blank", { named: "x" });
			const b = await two.openTab("about:blank", { named: "x" });
			const secret = await impl.openTab("about:blank", { incognito: true });
			expect(a.container).not.toBe(b.container);
			expect(one.tabs().map((tab) => tab.id)).toEqual([a.id]);
			expect(two.tabs().map((tab) => tab.id)).toEqual([b.id]);
			two.closeTab(a.id);
			two.activate(a.id);
			expect(impl.tabs().map((tab) => [tab.id, tab.owner])).toEqual([
				[a.id, "Claude"],
				[b.id, "Codex"],
				[secret.id, undefined],
			]);
			// The person's next secret container is none of theirs.
			expect(new Set([a, b, secret].map((tab) => tab.container)).size).toBe(3);
		});

		it("an Agent ended: its containers' tabs close and what they held is wiped; the others stay", async () => {
			const { impl, state, cleared } = browser();
			const one = new AgentBrowser(impl, () => state.full, ONE);
			const two = new AgentBrowser(impl, () => state.full, TWO);
			const a = await one.openTab("about:blank", { named: "x" });
			await one.openTab("about:blank", { named: "y" });
			const b = await two.openTab("about:blank");
			impl.closeOwned("agent-1");
			expect(impl.tabs().map((tab) => tab.id)).toEqual([b.id]);
			expect(cleared).toContain(a.container);
			// The name is free again, and a new container.
			expect(impl.ownerOf(a.container)).toBeUndefined();
		});
	});
});

describe("a right click on a link", () => {
	it("offers Open in System Browser for an http or https link, and opens exactly it", () => {
		const opened: string[] = [];
		const items = linkMenuTemplate("https://example.com/a?b=1", (url) =>
			opened.push(url),
		);
		expect(items).toHaveLength(1);
		(items[0]!.click as () => void)();
		expect(opened).toEqual(["https://example.com/a?b=1"]);
		expect(
			linkMenuTemplate("http://example.com", () => undefined),
		).toHaveLength(1);
	});

	it("offers nothing for any other scheme, or no link", () => {
		for (const url of [
			"",
			"mailto:a@b.c",
			"file:///etc/passwd",
			"javascript:alert(1)",
			"not a url",
		])
			expect(linkMenuTemplate(url, () => undefined)).toEqual([]);
	});
});

describe("a tab's first page", () => {
	it("is loaded once its element's own empty page has, never before that commits or while it loads", async () => {
		const full = { name: "full" };
		const loads: string[] = [];
		let guest: FakeContents | undefined;
		const impl: InstanceType<typeof WorkspaceBrowserImpl> =
			new WorkspaceBrowserImpl({
				workspaceId: "w1",
				profile: {
					session: full as unknown as Electron.Session,
					partition: "persist:w1",
				},
				localProfile: () => {
					throw new Error("no local folder here");
				},
				incognitoProfile: () => {
					throw new Error("no secret container here");
				},
				audit: {} as never,
				agentsOn: false,
				changed: () => {
					queueMicrotask(() => {
						const waiting = impl
							.guests()
							.find((one) => !impl.tabs().some((tab) => tab.id === one.tab));
						if (waiting === undefined || guest !== undefined) return;
						guest = new FakeContents(full);
						// Attached before its element sends it to `about:blank`
						// (measured: a load sent now is aborted by that one).
						guest.getURL = () => "";
						guest.isLoadingMainFrame = () => false;
						guest.loadURL = (url: string) => {
							loads.push(url);
							return Promise.resolve();
						};
						impl.attachGuest(waiting.tab, guest as never);
					});
				},
				onScreen: () => false,
				overlay: () => undefined,
				popupParent: () => undefined,
				external: () => undefined,
				keys: () => undefined,
				history: () => undefined,
				personInput: () => undefined,
				touched: () => undefined,
				operator: () => undefined,
				zoomFor: () => 1,
				zoomStep: () => undefined,
				files: NO_FILES,
			});
		let opened = false;
		const tab = impl.openTab("https://example.com/").then((one) => {
			opened = true;
			return one;
		});
		await new Promise((done) => setTimeout(done, 10));
		expect(guest).toBeDefined();
		// Not a tab yet: in no list, so nothing can touch it.
		expect(impl.tabs()).toHaveLength(0);
		expect([opened, loads]).toEqual([false, []]);
		// Committed, still loading (measured: sent on now, it crashes).
		guest!.getURL = () => "about:blank";
		guest!.isLoadingMainFrame = () => true;
		guest!.emit("did-stop-loading");
		await new Promise((done) => setTimeout(done, 10));
		expect([opened, loads]).toEqual([false, []]);
		expect(impl.tabs()).toHaveLength(0);
		guest!.isLoadingMainFrame = () => false;
		guest!.emit("did-stop-loading");
		await tab;
		expect(impl.tabs()).toHaveLength(1);
		expect(loads).toEqual(["https://example.com/"]);
	});

	/** A browser whose document makes each guest as asked, still on its first empty page. */
	function settling() {
		const full = { name: "full" };
		const made: (FakeContents & { tab: number })[] = [];
		/** What was handed outside DevHub, to be asked (`external`). */
		const handed: string[] = [];
		const impl: InstanceType<typeof WorkspaceBrowserImpl> =
			new WorkspaceBrowserImpl({
				workspaceId: "w1",
				profile: {
					session: full as unknown as Electron.Session,
					partition: "persist:w1",
				},
				localProfile: () => {
					throw new Error("no local folder here");
				},
				incognitoProfile: () => {
					throw new Error("no secret container here");
				},
				audit: {} as never,
				agentsOn: false,
				changed: () => {
					queueMicrotask(document);
				},
				onScreen: () => false,
				overlay: () => undefined,
				popupParent: () => undefined,
				external: (url) => {
					handed.push(url);
				},
				keys: () => undefined,
				history: () => undefined,
				personInput: () => undefined,
				touched: () => undefined,
				operator: () => undefined,
				zoomFor: () => 1,
				zoomStep: () => undefined,
				files: NO_FILES,
			});
		/** The document: a guest for every tab still to be made that has none. */
		function document() {
			for (const one of impl.guests()) {
				if (made.some((guest) => guest.tab === one.tab && !guest.destroyed))
					continue;
				if (impl.tabs().some((tab) => tab.id === one.tab)) continue;
				const guest = Object.assign(new FakeContents(full), { tab: one.tab });
				guest.getURL = () => "about:blank";
				guest.isLoadingMainFrame = () => true;
				made.push(guest);
				impl.attachGuest(one.tab, guest as never);
			}
		}
		return { impl, made, handed, document };
	}

	it("is given up by name when its guest's renderer goes before it settles: never a tab", async () => {
		const { impl, made } = settling();
		const tab = impl.openTab("https://example.com/");
		await new Promise((done) => setTimeout(done, 10));
		expect(made).toHaveLength(1);
		made[0]!.emit("render-process-gone", {}, { reason: "crashed" });
		await expect(tab).rejects.toThrow(
			/のページは最初のページが出る前にクラッシュした/u,
		);
		expect([impl.tabs(), impl.guests()]).toEqual([[], []]);
	});

	it("is waited for again when its guest goes as it settles (the document went), and made then", async () => {
		const { impl, made, document } = settling();
		const tab = impl.openTab("https://example.com/");
		await new Promise((done) => setTimeout(done, 10));
		made[0]!.destroyed = true;
		made[0]!.emit("destroyed");
		// Still to be made: the next document makes its guest again.
		expect(impl.guests()).toHaveLength(1);
		document();
		expect(made).toHaveLength(2);
		made[1]!.isLoadingMainFrame = () => false;
		made[1]!.emit("did-stop-loading");
		await expect(tab).resolves.toMatchObject({ id: 1 });
		expect(impl.tabs()).toHaveLength(1);
	});

	it("is the person's tab, in front with the address it loads, as soon as its empty page settles: handed to Agents once its first page has committed (#330)", async () => {
		const { impl, made } = settling();
		const heard: number[] = [];
		impl.onTabAdded((one) => heard.push(one.id));
		const agent = new AgentBrowser(impl, () => true, {
			id: "a1",
			label: "%1",
		});
		const tab = impl.openTab("https://example.com/", { until: "shown" });
		await new Promise((done) => setTimeout(done, 10));
		let finish = () => undefined as void;
		const loads: string[] = [];
		made[0]!.loadURL = (url: string) => {
			loads.push(url);
			return new Promise<void>((done) => {
				finish = done;
			});
		};
		made[0]!.isLoadingMainFrame = () => false;
		made[0]!.emit("did-stop-loading");
		expect(loads).toEqual(["https://example.com/"]);
		// The person waits for no server: the tab is there, in front, saying
		// the address it loads while its element's empty page still stands.
		const shown = await tab;
		expect(impl.tabs()).toEqual([shown]);
		expect(impl.activeTab()).toBe(shown);
		expect(impl.shownPage(shown)).toEqual({
			url: "https://example.com/",
			title: "",
		});
		// No Agent's while its first page loads (measured: a debugger
		// attached now crashes the guest).
		expect([impl.handedOut(shown), heard, agent.tabs()]).toEqual([
			false,
			[],
			[],
		]);
		made[0]!.emit("did-navigate");
		expect([impl.handedOut(shown), heard]).toEqual([true, [1]]);
		expect(agent.tabs()).toEqual([shown]);
		finish();
	});

	it("waits, opened for an Agent, until its first page has loaded: by then it is the Agent's", async () => {
		const { impl, made } = settling();
		const agent = new AgentBrowser(impl, () => true, {
			id: "a1",
			label: "%1",
		});
		const tab = agent.openTab("https://example.com/");
		await new Promise((done) => setTimeout(done, 10));
		let finish = () => undefined as void;
		made[0]!.loadURL = () =>
			new Promise<void>((done) => {
				finish = done;
			});
		made[0]!.isLoadingMainFrame = () => false;
		made[0]!.emit("did-stop-loading");
		let opened = false;
		void tab.then(() => {
			opened = true;
		});
		made[0]!.emit("did-navigate");
		await new Promise((done) => setTimeout(done, 10));
		expect(opened).toBe(false);
		finish();
		const one = await tab;
		expect(agent.tabs()).toEqual([one]);
	});

	it("is handed to Agents when its first page's load ends without committing (superseded, stopped): nothing failed", async () => {
		const { impl, made } = settling();
		const heard: number[] = [];
		impl.onTabAdded((one) => heard.push(one.id));
		const tab = impl.openTab("https://example.com/");
		await new Promise((done) => setTimeout(done, 10));
		made[0]!.loadURL = () =>
			Promise.reject(
				Object.assign(new Error("ERR_ABORTED (-3)"), {
					errno: -3,
					code: "ERR_ABORTED",
				}),
			);
		made[0]!.isLoadingMainFrame = () => false;
		made[0]!.emit("did-stop-loading");
		const one = await tab;
		expect([impl.handedOut(one), heard, one.problem]).toEqual([
			true,
			[1],
			undefined,
		]);
	});

	it("is a tab with its first page's failure as its problem when that page fails before it commits", async () => {
		const { impl, made } = settling();
		const tab = impl.openTab("https://nowhere.invalid/");
		await new Promise((done) => setTimeout(done, 10));
		const guest = made[0]!;
		// As Chromium does: the page says it failed, then the load's promise.
		guest.loadURL = (url: string) => {
			guest.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", url, true);
			return Promise.reject(
				Object.assign(new Error("ERR_NAME_NOT_RESOLVED (-105)"), {
					errno: -105,
					code: "ERR_NAME_NOT_RESOLVED",
				}),
			);
		};
		guest.isLoadingMainFrame = () => false;
		guest.emit("did-stop-loading");
		const one = await tab;
		expect(one.problem).toEqual({
			kind: "failed",
			url: "https://nowhere.invalid/",
			code: -105,
			error: "ERR_NAME_NOT_RESOLVED",
		});
	});

	it("is no tab at all when its only navigation leaves the web: a link's page redirected to another app closes, and the app is asked about", async () => {
		const { impl, made, handed } = settling();
		const tick = () => new Promise((done) => setTimeout(done, 10));
		// The page with the link, on its page.
		const page = impl.openTab("https://example.com/");
		await tick();
		let openWindow:
			| ((details: unknown) => { readonly action: string })
			| undefined;
		Object.assign(made[0]!, {
			setWindowOpenHandler: (handler: typeof openWindow) => {
				openWindow = handler;
			},
		});
		made[0]!.isLoadingMainFrame = () => false;
		made[0]!.emit("did-stop-loading");
		made[0]!.emit("did-navigate");
		const opener = await page;
		// Its `target=_blank` link: a tab made for that link's page.
		expect(
			openWindow!({
				url: "https://slack.example/app_redirect?channel=C1",
				disposition: "foreground-tab",
				features: "",
				frameName: "",
				referrer: { url: "https://example.com/", policy: "default" },
			}),
		).toEqual({ action: "deny" });
		await tick();
		expect(made).toHaveLength(2);
		const link = made[1]!;
		let abort = (_error: unknown) => undefined as void;
		link.loadURL = () =>
			new Promise<void>((_done, fail) => {
				abort = fail;
			});
		link.isLoadingMainFrame = () => false;
		link.emit("did-stop-loading");
		// The site sends it to the app: not followed by the page, and asked.
		let prevented = false;
		link.emit(
			"will-redirect",
			{
				preventDefault: () => {
					prevented = true;
				},
			},
			"slack://channel?id=C1",
		);
		expect([prevented, handed]).toEqual([true, ["slack://channel?id=C1"]]);
		abort(
			Object.assign(new Error("ERR_ABORTED (-3)"), {
				errno: -3,
				code: "ERR_ABORTED",
			}),
		);
		await tick();
		// Asked once; the link's empty tab is gone, whatever the answer, and
		// its opener is in front again.
		expect(handed).toEqual(["slack://channel?id=C1"]);
		expect(impl.tabs().map((one) => one.id)).toEqual([opener.id]);
		expect(impl.activeTab()?.id).toBe(opener.id);
		expect(impl.guests().map((one) => one.tab)).toEqual([opener.id]);
		// A page of its own that then goes to another app stays: asked, kept.
		made[0]!.emit(
			"will-navigate",
			{ preventDefault: () => undefined },
			"mailto:someone@example.com",
		);
		expect(handed).toEqual([
			"slack://channel?id=C1",
			"mailto:someone@example.com",
		]);
		expect(impl.tabs().map((one) => one.id)).toEqual([opener.id]);
	});
});
