/**
 * A link clicked in DevHub brings forward the tab already showing its page
 * rather than opening another (`tabReuse.ts`, `docs/browser.md`): which
 * addresses are the same page, which tab answers, and what the browser does
 * with it. Chromium's views are stood in for.
 */

import type { BrowserTabId } from "../../model/browserTabId.js";
import {
	aWorkspaceId,
	anAgentId,
	aBrowserTabId,
} from "../../model/ids.testKit.js";
import { aKeptTabs } from "./browserFile.testKit.js";
import { NO_FILES } from "./containers.testKit.js";
import { questionsFor } from "../questions/questions.testKit.js";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

class FakeContents extends EventEmitter {
	destroyed = false;
	// No page until a load commits.
	url = "";
	loads: string[] = [];
	reloads = 0;
	constructor(readonly session: unknown) {
		super();
	}
	isDestroyed = () => this.destroyed;
	isLoadingMainFrame = () => false;
	zoom = 1;
	getZoomFactor = () => this.zoom;
	setZoomFactor = (factor: number) => {
		this.zoom = factor;
	};
	/** What its page's `window.open` and links with a target meet. */
	openHandler: ((details: unknown) => unknown) | undefined;
	setWindowOpenHandler = (handler: (details: unknown) => unknown) => {
		this.openHandler = handler;
	};
	getURL = () => this.url;
	/** The histories it was given, its page loaded from each (Chromium's own loads it). */
	readonly restored: unknown[] = [];
	navigationHistory = {
		restore: (given: unknown) => {
			this.restored.push(given);
			return Promise.resolve();
		},
	};
	loadURL = (url: string) => {
		this.loads.push(url);
		return Promise.resolve();
	};
	reload = () => {
		this.reloads += 1;
	};
	close = () => {
		this.destroyed = true;
	};
	debugger = { on: () => undefined, isAttached: () => false };
	ipc = new EventEmitter();
}

vi.mock("../electron.js", () => ({ electron: {} }));

import { AgentBrowser } from "./agentBrowser.js";
import {
	FULL_SESSION,
	type BrowserContainer,
} from "../../model/browserContainer.js";
import { linkTabAction, samePageKey } from "./tabReuse.js";
import { pageOf } from "./types.js";
import { WorkspaceBrowserImpl } from "./workspaceBrowser.js";
import { fakeOf } from "../../model/fake.testKit.js";

/** No file reaches a page in these tests. */
const PR = "https://github.com/acme/app/pull/12";

describe("the same page", () => {
	it("sets aside a trailing slash, a default port, the host's case and the fragment", () => {
		for (const same of [
			`${PR}/`,
			"https://github.com:443/acme/app/pull/12",
			"https://GitHub.com/acme/app/pull/12",
			`${PR}#issuecomment-1`,
			`${PR}/#top`,
		])
			expect(samePageKey(same), same).toBe(samePageKey(PR));
		expect(samePageKey("http://example.com:80/")).toBe(
			samePageKey("http://example.com"),
		);
	});

	it("keeps the query, the path, the scheme and a port that is not the default", () => {
		for (const other of [
			`${PR}/files`,
			`${PR}?tab=files`,
			"http://github.com/acme/app/pull/12",
			"https://github.com:8443/acme/app/pull/12",
			"https://github.com/acme/app/pull/13",
		])
			expect(samePageKey(other), other).not.toBe(samePageKey(PR));
	});

	it("is no page for what is not a web address", () => {
		expect(samePageKey("about:blank")).toBeUndefined();
		expect(samePageKey("")).toBeUndefined();
		expect(samePageKey("mailto:a@example.com")).toBeUndefined();
	});

	it("is a page for a local file DevHub opened, so opening it again brings its tab forward", () => {
		const report = "file:///w/report.html";
		expect(samePageKey(report)).toBe(report);
		expect(samePageKey(`${report}#summary`)).toBe(report);
		expect(samePageKey("file:///w/other.html")).not.toBe(report);
		expect(
			linkTabAction(
				[{ id: aBrowserTabId(4), url: report, container: FULL_SESSION }],
				undefined,
				report,
				FULL_SESSION,
			),
		).toEqual({ kind: "activate", id: 4 });
	});
});

describe("which tab answers a link", () => {
	const SECRET: BrowserContainer = { kind: "secret", number: 1 };
	const tab = (
		id: BrowserTabId,
		url: string,
		container: BrowserContainer = FULL_SESSION,
	) => ({
		id,
		url,
		container,
	});

	it("opens a tab when none shows the page", () => {
		expect(
			linkTabAction(
				[tab(aBrowserTabId(1), `${PR}/files`)],
				aBrowserTabId(1),
				PR,
				FULL_SESSION,
			),
		).toEqual({
			kind: "open",
		});
		expect(linkTabAction([], undefined, PR, FULL_SESSION)).toEqual({
			kind: "open",
		});
	});

	it("never matches across containers", () => {
		expect(
			linkTabAction(
				[tab(aBrowserTabId(1), PR, { kind: "secret", number: 2 })],
				aBrowserTabId(1),
				PR,
				FULL_SESSION,
			),
		).toEqual({
			kind: "open",
		});
		expect(
			linkTabAction(
				[tab(aBrowserTabId(1), PR), tab(aBrowserTabId(2), PR, SECRET)],
				aBrowserTabId(1),
				PR,
				SECRET,
			),
		).toEqual({
			kind: "activate",
			id: 2,
		});
	});

	it("prefers the tab in front, else the first in the strip", () => {
		const tabs = [
			tab(aBrowserTabId(1), PR),
			tab(aBrowserTabId(2), "https://example.com/"),
			tab(aBrowserTabId(3), PR),
		];
		expect(linkTabAction(tabs, aBrowserTabId(3), PR, FULL_SESSION)).toEqual({
			kind: "activate",
			id: 3,
		});
		expect(linkTabAction(tabs, aBrowserTabId(2), PR, FULL_SESSION)).toEqual({
			kind: "activate",
			id: 1,
		});
	});

	it("goes to the link's fragment when it names another, and leaves the tab's place otherwise", () => {
		const there = `${PR}#issuecomment-1`;
		expect(
			linkTabAction(
				[tab(aBrowserTabId(1), PR)],
				aBrowserTabId(1),
				there,
				FULL_SESSION,
			),
		).toEqual({
			kind: "activate",
			id: 1,
			navigate: there,
		});
		expect(
			linkTabAction(
				[tab(aBrowserTabId(1), there)],
				aBrowserTabId(1),
				there,
				FULL_SESSION,
			),
		).toEqual({
			kind: "activate",
			id: 1,
		});
		expect(
			linkTabAction(
				[tab(aBrowserTabId(1), there)],
				aBrowserTabId(1),
				PR,
				FULL_SESSION,
			),
		).toEqual({
			kind: "activate",
			id: 1,
		});
	});
});

interface Attach {
	sessions?: Map<string, unknown>;
	/** The tabs that came forward for the person (`cameForward`), by id. */
	forward?: number[];
}

function browser(attach: Attach = {}) {
	const sessions = new Map<string, unknown>([["persist:w1", { name: "full" }]]);
	attach.sessions = sessions;
	const impl: InstanceType<typeof WorkspaceBrowserImpl> =
		new WorkspaceBrowserImpl({
			clearSite: () => Promise.reject(new Error("not in this test")),
			workspaceId: aWorkspaceId("w1"),
			profile: {
				session: sessions.get("persist:w1") as Electron.Session,
				partition: "persist:w1",
			},
			localProfile: () => {
				throw new Error("no local folder here");
			},
			incognitoProfile: (container) => {
				const partition = `w1-secret-${String(container)}`;
				const session = {
					clearStorageData: () => Promise.resolve(),
					clearCache: () => Promise.resolve(),
				};
				sessions.set(partition, session);
				return { session: session as unknown as Electron.Session, partition };
			},
			audit: fakeOf("AuditLog", {}),
			// Where the tabs' pages are made (`tabViews.ts`), stood in for.
			pages: {
				make: (partition) => new FakeContents(sessions.get(partition)) as never,
				end: (contents) => {
					(contents as unknown as FakeContents).close();
				},
				preferences: () => ({}),
			},
			targetUrl: () => undefined,
			changed: () => undefined,
			isOnScreen: () => true,
			onScreen: () => false,
			pageOnScreen: () => false,
			overlay: () => undefined,
			popupParent: () => undefined,
			external: () => undefined,
			keys: () => undefined,
			history: () => undefined,
			personInput: () => undefined,
			pressing: () => undefined,
			cameForward: (tab) => {
				attach.forward?.push(tab.id);
			},
			touched: () => undefined,
			operator: () => undefined,
			zoomFor: () => 1,
			zoomStep: () => undefined,
			files: NO_FILES,
			dialogs: { ask: () => () => undefined },
			handover: {
				questions: questionsFor().questions,
				agentName: (id) => id,
			},
		});
	return impl;
}

const contentsOf = (tab: { contents: unknown }) => tab.contents as FakeContents;

describe("a link in the Workspace's browser", () => {
	it("brings forward the tab showing the page instead of opening another", async () => {
		const impl = browser();
		const pr = await impl.openOrActivate(PR, FULL_SESSION);
		contentsOf(pr).url = PR;
		await impl.openTab("https://example.com/");
		expect(impl.activeTab()).not.toBe(pr);
		expect(await impl.openOrActivate(`${PR}/`, FULL_SESSION)).toBe(pr);
		expect(impl.tabs()).toHaveLength(2);
		expect(impl.activeTab()).toBe(pr);
		expect(contentsOf(pr).loads).toEqual([PR]);
	});

	it("finds the tab a click just opened, before Chromium names its page", async () => {
		const impl = browser();
		const first = await impl.openOrActivate(PR, FULL_SESSION);
		// A new view's contents is at no URL until its first load commits.
		expect(contentsOf(first).getURL()).toBe("");
		expect(await impl.openOrActivate(PR, FULL_SESSION)).toBe(first);
		expect(impl.tabs()).toHaveLength(1);
	});

	it("goes to the fragment the link names", async () => {
		const impl = browser();
		const pr = await impl.openOrActivate(PR, FULL_SESSION);
		contentsOf(pr).url = PR;
		await impl.openOrActivate(`${PR}#issuecomment-1`, FULL_SESSION);
		expect(contentsOf(pr).loads).toEqual([PR, `${PR}#issuecomment-1`]);
	});

	it("loads again a tab whose page failed, as it comes forward", async () => {
		const impl = browser();
		const pr = await impl.openOrActivate(PR, FULL_SESSION);
		contentsOf(pr).url = PR;
		pr.problem = { kind: "failed" } as never;
		await impl.openOrActivate(PR, FULL_SESSION);
		expect(contentsOf(pr).reloads).toBe(1);
	});

	it("does not take a secret container's tab for the full session's", async () => {
		const impl = browser();
		const secret = await impl.openTab(PR, { incognito: true });
		contentsOf(secret).url = PR;
		const opened = await impl.openOrActivate(PR, FULL_SESSION);
		expect(opened).not.toBe(secret);
		expect(opened.container).toBe(FULL_SESSION);
		expect(impl.tabs()).toHaveLength(2);
	});

	it("leaves an explicit new tab a new tab", async () => {
		const impl = browser();
		const pr = await impl.openOrActivate(PR, FULL_SESSION);
		contentsOf(pr).url = PR;
		expect(await impl.openTab(PR)).not.toBe(pr);
		expect(impl.tabs()).toHaveLength(2);
	});
});

describe("a link to a tab not in the strip yet", () => {
	it("is the tab a click just decided, before its page has committed", async () => {
		const impl = browser();
		const first = impl.openOrActivate(PR, FULL_SESSION);
		const again = impl.openOrActivate(PR, FULL_SESSION);
		expect(await again).toBe(await first);
		expect(impl.tabs()).toHaveLength(1);
	});

	it("is a kept tab of the last run not loaded yet, which the link loads", async () => {
		const impl = browser();
		impl.reopen(
			aKeptTabs({ urls: [PR], ids: [aBrowserTabId(7)], titles: ["PR 12"] }),
		);
		const opened = await impl.openOrActivate(`${PR}/`, FULL_SESSION);
		expect(opened.id).toBe(7);
		expect(impl.tabs()).toHaveLength(1);
		expect(opened.unloaded).toBeUndefined();
		expect(contentsOf(opened).loads).toEqual([PR]);
	});
});

describe("the tabs kept from the last run", () => {
	const A = "https://example.com/a";
	const B = "https://example.com/b";

	it("are made at once, in their order under their ids with their kept titles, the one in front in front, and load nothing", () => {
		const impl = browser();
		impl.reopen(
			aKeptTabs({
				urls: [A, B],
				ids: [aBrowserTabId(3), aBrowserTabId(5)],
				titles: ["A", "B"],
				front: 1,
			}),
		);
		expect(impl.tabs().map((tab) => tab.id)).toEqual([3, 5]);
		expect(impl.activeTab()?.id).toBe(5);
		expect(impl.tabs().map((tab) => contentsOf(tab).loads)).toEqual([[], []]);
		expect(impl.tabs().map((tab) => impl.shownPage(tab))).toEqual([
			{ url: A, title: "A" },
			{ url: B, title: "B" },
		]);
		// Nothing of a page is in the area's place: the pane says it is not
		// loaded yet.
		expect(impl.pageShown()).toBeUndefined();
	});

	it("are listed to an Agent as they were kept, load nothing listed, and reach its listeners once loaded by its access", async () => {
		const impl = browser();
		const agent = new AgentBrowser(impl, () => ["full_session"], {
			id: anAgentId("a1"),
			label: "agent",
		});
		const added: number[] = [];
		agent.onTabAdded((tab) => added.push(tab.id));
		impl.reopen(
			aKeptTabs({ urls: [A], ids: [aBrowserTabId(3)], titles: ["A"] }),
		);
		const [tab] = agent.tabs();
		expect(agent.tabs().map(pageOf)).toEqual([{ url: A, title: "A" }]);
		expect(tab!.unloaded).toEqual({ url: A, title: "A" });
		expect(contentsOf(tab!).loads).toEqual([]);
		expect(added).toEqual([]);
		// The gate: loaded first, once, however many roads ask meanwhile.
		const first = agent.ready(tab!);
		const second = agent.ready(tab!);
		await Promise.all([first, second]);
		expect(contentsOf(tab!).loads).toEqual([A]);
		expect(tab!.unloaded).toBeUndefined();
		expect(added).toEqual([3]);
		// Loaded, the gate is open at once and loads nothing again.
		await agent.ready(tab!);
		expect(contentsOf(tab!).loads).toEqual([A]);
	});

	it("are refused to an Agent whose grants do not reach them, and not loaded", async () => {
		const impl = browser();
		const agent = new AgentBrowser(impl, () => ["private"], {
			id: anAgentId("a1"),
			label: "agent",
		});
		impl.reopen(
			aKeptTabs({ urls: [A], ids: [aBrowserTabId(3)], titles: ["A"] }),
		);
		const tab = impl.tabs()[0]!;
		expect(agent.tabs()).toEqual([]);
		await expect(agent.ready(tab)).rejects.toThrow();
		expect(contentsOf(tab).loads).toEqual([]);
	});

	it("load their kept page once shown, or the person's address or reload in their toolbar", () => {
		const impl = browser();
		impl.reopen(
			aKeptTabs({
				urls: [A, B, PR],
				ids: [aBrowserTabId(1), aBrowserTabId(2), aBrowserTabId(3)],
				titles: ["A", "B", "PR"],
			}),
		);
		const [a, b, pr] = impl.tabs();
		impl.shown(a!);
		impl.navigate(b!, "https://example.com/elsewhere");
		impl.reload(pr!);
		expect(contentsOf(a!).loads).toEqual([A]);
		// Its first page is the address entered, not the kept one too.
		// The kept one is behind it.
		expect(contentsOf(b!).loads).toEqual([]);
		expect(contentsOf(b!).restored).toEqual([
			{
				entries: [
					{ url: B, title: "" },
					{ url: "https://example.com/elsewhere", title: "" },
				],
				index: 1,
			},
		]);
		expect(contentsOf(pr!).loads).toEqual([PR]);
		expect(contentsOf(pr!).reloads).toBe(0);
		// Shown again once loaded: nothing more.
		impl.shown(a!);
		expect(contentsOf(a!).loads).toEqual([A]);
	});
});

describe("where a new tab goes", () => {
	it("comes forward for the person when they open it, or a link of theirs brings it", async () => {
		const attach: Attach = { forward: [] };
		const impl = browser(attach);
		const pr = await impl.openOrActivate(PR, FULL_SESSION);
		contentsOf(pr).url = PR;
		expect(attach.forward).toEqual([pr.id]);
		const other = await impl.openTab("https://example.com/", { person: true });
		expect(impl.activeTab()).toBe(other);
		expect(attach.forward).toEqual([pr.id, other.id]);
		await impl.openOrActivate(PR, FULL_SESSION);
		expect(attach.forward).toEqual([pr.id, other.id, pr.id]);
	});

	it("is in front but not brought to a pane when an Agent opens it, and behind when asked", async () => {
		const attach: Attach = { forward: [] };
		const impl = browser(attach);
		const agents = await impl.openTab(PR);
		expect(impl.activeTab()).toBe(agents);
		const behind = await impl.openTab("https://example.com/", {
			person: true,
			disposition: "background",
		});
		expect(impl.activeTab()).toBe(agents);
		expect(impl.tabs()).toContain(behind);
		expect(attach.forward).toEqual([]);
	});

	it("follows the disposition of a page's own open", async () => {
		const attach: Attach = { forward: [] };
		const impl = browser(attach);
		const opener = await impl.openTab(PR, { person: true });
		attach.forward = [];
		const open = (disposition: string, url: string) =>
			contentsOf(opener).openHandler!({
				url,
				disposition,
				features: "",
				frameName: "",
				referrer: { url: PR, policy: "default" },
			});
		expect(open("background-tab", "https://example.com/behind")).toEqual({
			action: "deny",
		});
		await vi.waitFor(() => {
			expect(impl.tabs()).toHaveLength(2);
		});
		expect(impl.activeTab()).toBe(opener);
		expect(attach.forward).toEqual([]);
		open("foreground-tab", "https://example.com/front");
		await vi.waitFor(() => {
			expect(impl.tabs()).toHaveLength(3);
		});
		const front = impl.tabs().find((tab) => tab.id === attach.forward?.[0]);
		expect(front).toBeDefined();
		expect(impl.activeTab()).toBe(front);
	});
});
