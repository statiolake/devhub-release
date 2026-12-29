/** What `browser.json` keeps of the tabs, and gives back. */

import { aWorkspaceId, aBrowserTabId } from "../../model/ids.testKit.js";
import { FULL_SESSION } from "../../model/browserContainer.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { BrowserFile, keptTabs } from "./browserFile.js";
import { hostFor } from "./browserHost.testKit.js";

vi.mock("../electron.js", () => ({ electron: {} }));

describe("the tabs kept across a restart", () => {
	it("are the full-session pages in the strip's order with their ids and titles, no blank tab, the one in front by its place", () => {
		expect(
			keptTabs([
				{
					id: aBrowserTabId(1),
					container: FULL_SESSION,
					url: "https://a.test/",
					title: "A",
					trail: { urls: ["https://z.test/", "https://a.test/"], at: 1 },
					front: false,
				},
				{
					id: aBrowserTabId(2),
					container: { kind: "secret", number: 1 },
					url: "https://secret.test/",
					title: "Secret",
					front: false,
				},
				{
					id: aBrowserTabId(3),
					container: FULL_SESSION,
					url: "about:blank",
					title: "",
					front: false,
				},
				{
					id: aBrowserTabId(7),
					container: FULL_SESSION,
					url: "https://b.test/",
					title: "",
					front: true,
				},
			]),
		).toEqual({
			urls: ["https://a.test/", "https://b.test/"],
			ids: [1, 7],
			titles: ["A", ""],
			trails: [{ urls: ["https://z.test/", "https://a.test/"], at: 1 }, null],
			front: 1,
		});
	});

	it("keep no secret container's page, and no front when a secret tab was in front", () => {
		expect(
			keptTabs([
				{
					id: aBrowserTabId(1),
					container: FULL_SESSION,
					url: "https://a.test/",
					title: "A",
					front: false,
				},
				{
					id: aBrowserTabId(2),
					container: { kind: "secret", number: 2 },
					url: "https://secret.test/",
					title: "Secret",
					front: true,
				},
			]),
		).toEqual({
			urls: ["https://a.test/"],
			ids: [1],
			titles: ["A"],
			trails: [null],
			front: -1,
		});
	});

	/** The tabs `browser.json` gives back, by Workspace. */
	const tabsIn = (userData: string) => {
		const file = new BrowserFile(userData);
		return Object.fromEntries(
			[...file.workspaces()].map((id) => [id, file.tabs(id)]),
		);
	};

	it("are read back per Workspace, and anything else in the file is dropped", () => {
		const userData = makeTempDir("devhub-kept-");
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({
				tabs: {
					w1: { urls: ["https://a.test/", "file:///etc/passwd", 3], front: 0 },
					w2: { urls: "nope", front: 0 },
					w3: { urls: ["https://c.test/"], front: 5 },
				},
			}),
		);
		expect(tabsIn(userData)).toEqual({
			w1: {
				urls: ["https://a.test/"],
				ids: [1],
				titles: [""],
				trails: [null],
				front: 0,
			},
			w3: {
				urls: ["https://c.test/"],
				ids: [1],
				titles: [""],
				trails: [null],
				front: -1,
			},
		});
	});

	it("keep each page's title and its Back and Forward by its page, and none for a file that kept none or not as they are", () => {
		const userData = makeTempDir("devhub-kept-");
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({
				tabs: {
					w1: {
						urls: ["https://a.test/", "file:///etc/passwd", "https://b.test/"],
						ids: [1, 2, 3],
						titles: ["A", "Files", 7],
						trails: [
							{ urls: ["https://a.test/", "https://z.test/"], at: 0 },
							null,
							{ urls: ["file:///etc/passwd", "https://b.test/"], at: 1 },
						],
						front: 0,
					},
				},
			}),
		);
		expect(tabsIn(userData)).toEqual({
			w1: {
				urls: ["https://a.test/", "https://b.test/"],
				ids: [1, 3],
				titles: ["A", ""],
				trails: [{ urls: ["https://a.test/", "https://z.test/"], at: 0 }, null],
				front: 0,
			},
		});
	});

	it("keep each page's id, so the panes showing them find them again; a missing or taken id is given the next free one", () => {
		const userData = makeTempDir("devhub-kept-");
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({
				tabs: {
					w1: {
						urls: ["https://a.test/", "https://b.test/", "https://c.test/"],
						ids: [4, 4, "x"],
						front: 1,
					},
				},
			}),
		);
		expect(tabsIn(userData)).toEqual({
			w1: {
				urls: ["https://a.test/", "https://b.test/", "https://c.test/"],
				ids: [4, 5, 6],
				titles: ["", "", ""],
				trails: [null, null, null],
				front: 1,
			},
		});
	});

	it("are dropped for a Workspace seen open this run and then closed, never for one not yet seen", () => {
		const userData = makeTempDir("devhub-kept-");
		const kept = { urls: ["https://a.test/"], front: 0 };
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({ tabs: { w1: kept, w3: kept } }),
		);
		const host = hostFor(userData);
		const file = host["file"];
		host.prune(new Set([aWorkspaceId("w1"), aWorkspaceId("w2")]), new Set());
		expect([...file.workspaces()]).toEqual(["w1", "w3"]);
		host.prune(new Set([aWorkspaceId("w2")]), new Set());
		expect([...file.workspaces()]).toEqual(["w3"]);
		flushUnwrittenFiles();
		expect(
			JSON.parse(readFileSync(join(userData, "browser.json"), "utf8")).tabs,
		).toEqual({ w3: { ...kept, ids: [1], titles: [""], trails: [null] } });
	});
});

describe("the sites an Agent touched", () => {
	it("are in the file at once, and read back by the next start, one that does not read included", () => {
		const userData = makeTempDir("devhub-touched-");
		new BrowserFile(userData).keepTouchedSite("example.com", {
			what: "Runtime.evaluate",
			at: 5,
			origins: ["https://example.com"],
		});
		const path = join(userData, "browser.json");
		expect(new BrowserFile(userData).touchedSites()).toEqual({
			"example.com": {
				what: "Runtime.evaluate",
				at: 5,
				origins: ["https://example.com"],
			},
		});
		new BrowserFile(userData).keepTouchedSite("example.com", undefined);
		expect(new BrowserFile(userData).touchedSites()).toEqual({});
		writeFileSync(path, JSON.stringify({ touchedSites: { "a.test": null } }));
		expect(new BrowserFile(userData).touchedSites()).toEqual({
			"a.test": { what: "?", at: 0, origins: [] },
		});
	});

	it("are not known to be none once their record does not read, in the starts after too", () => {
		for (const broken of ["{", JSON.stringify({ touchedSites: 3 })]) {
			const userData = makeTempDir("devhub-touched-");
			expect(new BrowserFile(userData).touchesUnread()).toBeUndefined();
			writeFileSync(join(userData, "browser.json"), broken);
			const at = new BrowserFile(userData).touchesUnread();
			expect(at).toEqual(expect.any(Number));
			expect(new BrowserFile(userData).touchesUnread()).toBe(at);
		}
	});
});
