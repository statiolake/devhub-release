/**
 * A link clicked in DevHub brings forward the tab already showing its page
 * rather than opening another (`tabReuse.ts`, `docs/browser.md`): which
 * addresses are the same page, which tab answers, and what the browser does
 * with it. Chromium's views are stood in for.
 */

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

class FakeContents extends EventEmitter {
	destroyed = false;
	// Its element's own empty page, until a load commits.
	url = "about:blank";
	loads: string[] = [];
	reloads = 0;
	constructor(readonly session: unknown) {
		super();
	}
	isDestroyed = () => this.destroyed;
	getType = () => "webview";
	// Its element's own empty page has loaded: the tab may be sent on.
	isLoadingMainFrame = () => false;
	setWindowOpenHandler = () => undefined;
	getURL = () => this.url;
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

/**
 * The window's document, stood in for: it makes the guest of every tab
 * main asks for (`guests`) and says when it is there (`attachGuest`), in the
 * session of the partition main decided, as `shell/pageHost/webviewLayer.ts`
 * does.
 */
function attachEveryGuest(
	impl: InstanceType<typeof WorkspaceBrowserImpl>,
	sessions: Map<string, unknown>,
): void {
	queueMicrotask(() => {
		for (const guest of impl.guests()) {
			if (impl.tabs().some((tab) => tab.id === guest.tab)) continue;
			impl.attachGuest(
				guest.tab,
				new FakeContents(sessions.get(guest.partition)) as never,
			);
		}
	});
}

import { linkTabAction, samePageKey } from "./tabReuse.js";
import {
	FULL_SESSION,
	WorkspaceBrowserImpl,
	type BrowserFilePorts,
} from "./workspaceBrowser.js";

/** No file reaches a page in these tests. */
const NO_FILES: BrowserFilePorts = {
	approve: () => Promise.reject(new Error("not in this test")),
	personChooses: () => undefined,
};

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
				[{ id: 4, url: report, container: FULL_SESSION }],
				undefined,
				report,
				FULL_SESSION,
			),
		).toEqual({ kind: "activate", id: 4 });
	});
});

describe("which tab answers a link", () => {
	const tab = (id: number, url: string, container = FULL_SESSION) => ({
		id,
		url,
		container,
	});

	it("opens a tab when none shows the page", () => {
		expect(linkTabAction([tab(1, `${PR}/files`)], 1, PR, 0)).toEqual({
			kind: "open",
		});
		expect(linkTabAction([], undefined, PR, 0)).toEqual({ kind: "open" });
	});

	it("never matches across containers", () => {
		expect(linkTabAction([tab(1, PR, 2)], 1, PR, FULL_SESSION)).toEqual({
			kind: "open",
		});
		expect(linkTabAction([tab(1, PR), tab(2, PR, 1)], 1, PR, 1)).toEqual({
			kind: "activate",
			id: 2,
		});
	});

	it("prefers the tab in front, else the first in the strip", () => {
		const tabs = [tab(1, PR), tab(2, "https://example.com/"), tab(3, PR)];
		expect(linkTabAction(tabs, 3, PR, 0)).toEqual({ kind: "activate", id: 3 });
		expect(linkTabAction(tabs, 2, PR, 0)).toEqual({ kind: "activate", id: 1 });
	});

	it("goes to the link's fragment when it names another, and leaves the tab's place otherwise", () => {
		const there = `${PR}#issuecomment-1`;
		expect(linkTabAction([tab(1, PR)], 1, there, 0)).toEqual({
			kind: "activate",
			id: 1,
			navigate: there,
		});
		expect(linkTabAction([tab(1, there)], 1, there, 0)).toEqual({
			kind: "activate",
			id: 1,
		});
		expect(linkTabAction([tab(1, there)], 1, PR, 0)).toEqual({
			kind: "activate",
			id: 1,
		});
	});
});

function browser(
	attach: { now: boolean; sessions?: Map<string, unknown> } = { now: true },
) {
	const sessions = new Map<string, unknown>([["persist:w1", { name: "full" }]]);
	attach.sessions = sessions;
	const impl: InstanceType<typeof WorkspaceBrowserImpl> =
		new WorkspaceBrowserImpl({
			workspaceId: "w1",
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
			audit: {} as never,
			agentsOn: false,
			changed: () => {
				if (attach.now) attachEveryGuest(impl, sessions);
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
		expect(contentsOf(first).getURL()).toBe("about:blank");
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

describe("a tab gone with the document", () => {
	it("is still that tab, by its id and page, until it is made again", async () => {
		const attach: { now: boolean; sessions?: Map<string, unknown> } = {
			now: true,
		};
		const impl = browser(attach);
		const pr = await impl.openOrActivate(PR, FULL_SESSION);
		contentsOf(pr).url = PR;
		expect(impl.comingBack()).toEqual([]);
		// The document starts over; its new guests are not there yet.
		attach.now = false;
		impl.documentRestarted();
		expect(impl.tabs()).toEqual([]);
		expect(impl.comingBack()).toEqual([{ id: pr.id, url: PR }]);
		// Made again: a tab, no longer coming back.
		attachEveryGuest(impl, attach.sessions!);
		await vi.waitFor(() => {
			expect(impl.tabs().map((tab) => tab.id)).toEqual([pr.id]);
		});
		expect(impl.comingBack()).toEqual([]);
	});

	it("is still that tab when its page ends before the document starts over", async () => {
		const attach: { now: boolean; sessions?: Map<string, unknown> } = {
			now: true,
		};
		const impl = browser(attach);
		const pr = await impl.openOrActivate(PR, FULL_SESSION);
		contentsOf(pr).url = PR;
		// The document's renderer went: the guest's page ends first.
		attach.now = false;
		contentsOf(pr).destroyed = true;
		contentsOf(pr).emit("destroyed");
		expect(impl.tabs()).toEqual([]);
		expect(impl.comingBack()).toEqual([{ id: pr.id, url: PR }]);
		impl.documentRestarted();
		expect(impl.comingBack()).toEqual([{ id: pr.id, url: PR }]);
	});
});
