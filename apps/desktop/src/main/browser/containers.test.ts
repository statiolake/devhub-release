/**
 * Containers (`docs/browser.md`): which a new tab goes in, when a secret
 * one is made and unmade, and what an off kind refuses. Chromium's views are
 * stood in for; the real profiles are `test/browser`'s.
 */

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

class FakeContents extends EventEmitter {
	destroyed = false;
	constructor(readonly session: unknown) {
		super();
	}
	isDestroyed = () => this.destroyed;
	setWindowOpenHandler = () => undefined;
	loadURL = () => Promise.resolve();
	close = () => {
		this.destroyed = true;
	};
	debugger = { on: () => undefined, isAttached: () => false };
	ipc = new EventEmitter();
}

vi.mock("../electron.js", () => ({
	electron: {
		WebContentsView: class {
			webContents: FakeContents;
			constructor(options: { webPreferences: { session: unknown } }) {
				this.webContents = new FakeContents(options.webPreferences.session);
			}
			setBounds = () => undefined;
			setVisible = () => undefined;
		},
	},
}));

import {
	AgentBrowser,
	linkMenuTemplate,
	WorkspaceBrowserImpl,
} from "./workspaceBrowser.js";

function browser() {
	const state = { full: false };
	const cleared: unknown[] = [];
	const full = { name: "full" };
	const made: number[] = [];
	const impl = new WorkspaceBrowserImpl({
		workspaceId: "w1",
		session: full as unknown as Electron.Session,
		incognitoSession: (container) => {
			made.push(container);
			return {
				name: `secret-${String(container)}`,
				clearStorageData: () => {
					cleared.push(container);
					return Promise.resolve();
				},
				clearCache: () => Promise.resolve(),
			} as unknown as Electron.Session;
		},
		audit: {} as never,
		agentsOn: false,
		parkIn: () => undefined,
		relayout: () => undefined,
		changed: () => undefined,
		external: () => undefined,
		keys: () => undefined,
		personInput: () => undefined,
		zoomFor: () => 1,
		zoomStep: () => undefined,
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
		it("in Secret Containers Only: the full session is out of reach, and a new tab is a secret one", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.full);
			const mine = await impl.openTab("about:blank"); // the person's, full session
			expect(view.tabs()).toEqual([]);
			expect(view.activeTab()).toBeUndefined();
			await expect(
				view.openTab("about:blank", { container: 0 }),
			).rejects.toThrow(/needs Full Access/);
			const opened = await view.openTab("about:blank");
			expect(opened.container).toBe(1);
			expect(view.tabs().map((tab) => tab.id)).toEqual([opened.id]);
			// It cannot select or close what it cannot see.
			view.closeTab(mine.id);
			expect(impl.tabs().some((tab) => tab.id === mine.id)).toBe(true);
			expect(await view.cookies()).toEqual([]);
		});

		it("in Full Access: nothing is held back", async () => {
			const { impl, state } = browser();
			state.full = true;
			const view = new AgentBrowser(impl, () => state.full);
			const mine = await impl.openTab("about:blank");
			expect(view.tabs().map((tab) => tab.id)).toEqual([mine.id]);
			expect(
				(await view.openTab("about:blank", { container: 0 })).container,
			).toBe(0);
		});

		it("follows the mode as it changes", async () => {
			const { impl, state } = browser();
			const view = new AgentBrowser(impl, () => state.full);
			await impl.openTab("about:blank");
			state.full = true;
			expect(view.tabs()).toHaveLength(1);
			state.full = false;
			expect(view.tabs()).toHaveLength(0);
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
