/**
 * Containers (`docs/browser.md`): which a new tab goes in, when a secret
 * one is made and unmade, and what an off kind refuses. The tabs' pages
 * are stood in for; the real profiles are `test/browser`'s.
 */

import type { BrowserGrant } from "../../model/browserAccess.js";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

class FakeContents extends EventEmitter {
	destroyed = false;
	constructor(readonly session: unknown) {
		super();
	}
	isDestroyed = () => this.destroyed;
	isLoadingMainFrame = () => false;
	getURL = () => "";
	zoom = 1;
	getZoomFactor = () => this.zoom;
	setZoomFactor = (factor: number) => {
		this.zoom = factor;
	};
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
 * Where the tabs' pages are made (`tabViews.ts`), stood in for: a page in
 * the session of the partition main decided, `prepare`d first when a test
 * says how its loads go.
 */
function fakePages(
	sessions: (partition: string) => unknown,
	made: FakeContents[] = [],
	prepare: (page: FakeContents) => void = () => undefined,
) {
	return {
		make: (partition: string) => {
			const page = new FakeContents(sessions(partition));
			prepare(page);
			made.push(page);
			return page as never;
		},
		end: (contents: Electron.WebContents) => {
			(contents as unknown as FakeContents).close();
		},
		preferences: () => ({}),
	};
}

import {
	AgentBrowser,
	linkMenuTemplate,
	WorkspaceBrowserImpl,
	type BrowserFilePorts,
} from "./workspaceBrowser.js";

const PRIVATE: readonly BrowserGrant[] = ["private"];
const BOTH: readonly BrowserGrant[] = ["full_session", "private"];

/** No file reaches a page in these tests. */
const NO_FILES: BrowserFilePorts = {
	approve: () => Promise.reject(new Error("not in this test")),
	personChooses: () => undefined,
};

function browser() {
	const state: { grants: readonly BrowserGrant[] } = { grants: PRIVATE };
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
			pages: fakePages((partition) => sessions.get(partition)),
			changed: () => undefined,
			onScreen: () => false,
			pageOnScreen: () => false,
			overlay: () => undefined,
			popupParent: () => undefined,
			external: () => undefined,
			keys: () => undefined,
			history: () => undefined,
			personInput: () => undefined,
			cameForward: () => undefined,
			touched: () => undefined,
			operator: () => undefined,
			zoomFor: () => 1,
			zoomStep: () => undefined,
			files: NO_FILES,
			dialogs: { ask: () => () => undefined },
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
		state.grants = PRIVATE;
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

		it("with プライベート alone: the full session is out of reach, and a new tab goes in a container of its own", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			const mine = await impl.openTab("about:blank"); // the person's, full session
			expect(view.tabs()).toEqual([]);
			expect(view.activeTab()).toBeUndefined();
			await expect(
				view.openTab("about:blank", { named: "full" }),
			).rejects.toThrow(/full_session/);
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

		it("with フルセッション too: the full session is in reach, by its name", async () => {
			const { impl, state } = browser();
			state.grants = BOTH;
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			const mine = await impl.openTab("about:blank");
			expect(view.tabs().map((tab) => tab.id)).toEqual([mine.id]);
			expect(
				(await view.openTab("about:blank", { named: "full" })).container,
			).toBe(0);
		});

		it("with フルセッション alone: the full session only — no container of its own, and a new tab goes in the full session", async () => {
			const { impl, state } = browser();
			state.grants = ["full_session"];
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			const opened = await view.openTab("about:blank");
			expect(opened.container).toBe(0);
			await expect(
				view.openTab("about:blank", { named: "admin" }),
			).rejects.toThrow(/private/);
			await expect(
				view.openTab("about:blank", { incognito: true }),
			).rejects.toThrow(/private/);
			expect(view.control.isOff()).toBe(false);
		});

		it("with no container grant: nothing in reach, and its control says it may not act", async () => {
			const { impl, state } = browser();
			state.grants = ["send_files"];
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			await impl.openTab("about:blank");
			expect(view.tabs()).toEqual([]);
			expect(view.control.isOff()).toBe(true);
			await expect(view.openTab("about:blank")).rejects.toThrow(/not granted/);
		});

		it("follows the grants as they change", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.grants, ONE);
			await impl.openTab("about:blank");
			state.grants = BOTH;
			expect(view.tabs()).toHaveLength(1);
			state.grants = PRIVATE;
			expect(view.tabs()).toHaveLength(0);
		});

		it("names several containers of its own: one name is one container, `--incognito` a fresh one, and its own name before the colon is the same", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.grants, ONE);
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

		it("never sees another Agent's containers nor the person's secret ones, even with フルセッション; the person sees every tab, each saying whose it is", async () => {
			const { impl, state } = browser();
			state.grants = BOTH;
			const one = new AgentBrowser(impl, () => state.grants, ONE);
			const two = new AgentBrowser(impl, () => state.grants, TWO);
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
			const one = new AgentBrowser(impl, () => state.grants, ONE);
			const two = new AgentBrowser(impl, () => state.grants, TWO);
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
	/**
	 * A browser whose pages are made as asked, each `prepare`d first (how
	 * its loads go), and what was handed outside DevHub, to be asked
	 * (`external`).
	 */
	function pages(prepare: (page: FakeContents) => void = () => undefined) {
		const full = { name: "full" };
		const made: FakeContents[] = [];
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
				pages: fakePages(
					() => full,
					made,
					(page) => {
						prepare(page);
					},
				),
				changed: () => undefined,
				onScreen: () => false,
				pageOnScreen: () => false,
				overlay: () => undefined,
				popupParent: () => undefined,
				external: (url) => {
					handed.push(url);
				},
				keys: () => undefined,
				history: () => undefined,
				personInput: () => undefined,
				cameForward: () => undefined,
				touched: () => undefined,
				operator: () => undefined,
				zoomFor: () => 1,
				zoomStep: () => undefined,
				files: NO_FILES,
				dialogs: { ask: () => () => undefined },
			});
		return { impl, made, handed };
	}

	it("is loaded at once in the page made for it: a tab from the start", async () => {
		const loads: string[] = [];
		const { impl, made } = pages((page) => {
			page.loadURL = (url: string) => {
				loads.push(url);
				return Promise.resolve();
			};
		});
		const tab = impl.openTab("https://example.com/");
		expect(made).toHaveLength(1);
		expect(impl.tabs()).toHaveLength(1);
		expect(loads).toEqual(["https://example.com/"]);
		await expect(tab).resolves.toBe(impl.tabs()[0]);
	});

	it("ends its page when it closes", async () => {
		const { impl, made } = pages();
		const tab = await impl.openTab("https://example.com/");
		impl.closeTab(tab.id);
		expect([impl.tabs(), made[0]!.destroyed]).toEqual([[], true]);
	});

	it("is the person's tab, in front with the address it loads at once: handed to Agents once its first page has committed (#330)", async () => {
		let finish = () => undefined as void;
		const loads: string[] = [];
		const { impl, made } = pages((page) => {
			page.loadURL = (url: string) => {
				loads.push(url);
				return new Promise<void>((done) => {
					finish = done;
				});
			};
		});
		const heard: number[] = [];
		impl.onTabAdded((one) => heard.push(one.id));
		const agent = new AgentBrowser(impl, () => BOTH, {
			id: "a1",
			label: "%1",
		});
		const shown = await impl.openTab("https://example.com/", {
			until: "shown",
		});
		expect(loads).toEqual(["https://example.com/"]);
		// The person waits for no server: the tab is there, in front, saying
		// the address it loads before its first page commits.
		expect(impl.tabs()).toEqual([shown]);
		expect(impl.activeTab()).toBe(shown);
		expect(impl.shownPage(shown)).toEqual({
			url: "https://example.com/",
			title: "",
		});
		// No Agent's while its first page loads.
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
		let finish = () => undefined as void;
		const { impl, made } = pages((page) => {
			page.loadURL = () =>
				new Promise<void>((done) => {
					finish = done;
				});
		});
		const agent = new AgentBrowser(impl, () => BOTH, {
			id: "a1",
			label: "%1",
		});
		const tab = agent.openTab("https://example.com/");
		let opened = false;
		void tab.then(() => {
			opened = true;
		});
		await new Promise((done) => setTimeout(done, 10));
		made[0]!.emit("did-navigate");
		await new Promise((done) => setTimeout(done, 10));
		expect(opened).toBe(false);
		finish();
		const one = await tab;
		expect(agent.tabs()).toEqual([one]);
	});

	it("is handed to Agents when its first page's load ends without committing (superseded, stopped): nothing failed", async () => {
		const { impl } = pages((page) => {
			page.loadURL = () =>
				Promise.reject(
					Object.assign(new Error("ERR_ABORTED (-3)"), {
						errno: -3,
						code: "ERR_ABORTED",
					}),
				);
		});
		const heard: number[] = [];
		impl.onTabAdded((one) => heard.push(one.id));
		const one = await impl.openTab("https://example.com/");
		expect([impl.handedOut(one), heard, one.problem]).toEqual([
			true,
			[1],
			undefined,
		]);
	});

	it("is a tab with its first page's failure as its problem when that page fails before it commits", async () => {
		const { impl } = pages((page) => {
			// As Chromium does: the page says it failed, then the load's promise.
			page.loadURL = (url: string) => {
				page.emit(
					"did-fail-load",
					{},
					-105,
					"ERR_NAME_NOT_RESOLVED",
					url,
					true,
				);
				return Promise.reject(
					Object.assign(new Error("ERR_NAME_NOT_RESOLVED (-105)"), {
						errno: -105,
						code: "ERR_NAME_NOT_RESOLVED",
					}),
				);
			};
		});
		const one = await impl.openTab("https://nowhere.invalid/");
		expect(one.problem).toEqual({
			kind: "failed",
			url: "https://nowhere.invalid/",
			code: -105,
			error: "ERR_NAME_NOT_RESOLVED",
		});
	});

	it("is no tab at all when its only navigation leaves the web: a link's page redirected to another app closes, and the app is asked about", async () => {
		const tick = () => new Promise((done) => setTimeout(done, 10));
		let openWindow:
			| ((details: unknown) => { readonly action: string })
			| undefined;
		let abort = (_error: unknown) => undefined as void;
		let count = 0;
		const { impl, made, handed } = pages((page) => {
			count += 1;
			if (count === 1)
				// The page with the link.
				Object.assign(page, {
					setWindowOpenHandler: (handler: typeof openWindow) => {
						openWindow = handler;
					},
				});
			else
				// The link's own tab: its load never commits.
				page.loadURL = () =>
					new Promise<void>((_done, fail) => {
						abort = fail;
					});
		});
		const page = impl.openTab("https://example.com/");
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
		expect(link.destroyed).toBe(true);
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

	it("keeps a tab opened again from the last run whose first page redirects to another app: stopped at once, asked, still the person's tab (#370)", async () => {
		const { impl, made, handed } = pages((page) => {
			page.loadURL = () => new Promise<void>(() => undefined);
		});
		impl.reopen({
			urls: ["https://team.slack.example/archives/C1"],
			ids: [4],
			titles: ["Slack"],
			front: 0,
		});
		// Not loaded until it is shown (#389): shown, its first page loads.
		impl.shown(impl.tabs()[0]!);
		await new Promise((done) => setTimeout(done, 10));
		let prevented = false;
		made[0]!.emit(
			"will-redirect",
			{
				preventDefault: () => {
					prevented = true;
				},
			},
			"slack://channel?id=C1",
		);
		expect([prevented, handed]).toEqual([true, ["slack://channel?id=C1"]]);
		expect(impl.tabs().map((one) => one.id)).toEqual([4]);
		expect(made[0]!.destroyed).not.toBe(true);
	});
});
