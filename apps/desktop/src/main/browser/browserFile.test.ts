import { aKeptTab } from "./browserFile.testKit.js";
import { isId } from "../../model/ids.js";
import {
	aNumberedWorkspaceId,
	aNumberedPageId,
} from "../../model/ids.testKit.js";
import {
	FULL_SESSION,
	type BrowserContainer,
} from "../../model/browserContainer.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { BrowserFile, keptTabs, type KeptTab } from "./browserFile.js";
import { hostFor } from "./browserHost.testKit.js";

vi.mock("../electron.js", () => ({ electron: {} }));

const W1 = aNumberedWorkspaceId(1);
const W2 = aNumberedWorkspaceId(2);
const W3 = aNumberedWorkspaceId(3);

describe("the tabs kept across a restart", () => {
	const open = (
		tab: KeptTab,
		more: { container?: BrowserContainer; front?: boolean } = {},
	) => ({ ...tab, container: FULL_SESSION, front: false, ...more });

	it("are the full-session pages in the strip's order with their ids, numbers and titles, no blank tab, and which is in front", () => {
		const a = aKeptTab(1, "https://a.test/", "A", {
			trail: { urls: ["https://z.test/", "https://a.test/"], at: 1 },
		});
		const b = aKeptTab(7, "https://b.test/");
		expect(
			keptTabs([
				open(a),
				open(aKeptTab(2, "https://secret.test/", "Secret"), {
					container: { kind: "secret", number: 1 },
				}),
				open(aKeptTab(3, "about:blank")),
				open(b, { front: true }),
			]),
		).toEqual({ tabs: [a, b], frontId: b.id });
	});

	it("keep no secret container's page, and no front when a secret tab was in front", () => {
		const a = aKeptTab(1, "https://a.test/", "A");
		expect(
			keptTabs([
				open(a),
				open(aKeptTab(2, "https://secret.test/", "Secret"), {
					container: { kind: "secret", number: 2 },
					front: true,
				}),
			]),
		).toEqual({ tabs: [a] });
	});

	const tabsIn = (tabs: Readonly<Record<string, unknown>>) => {
		const userData = makeTempDir("devhub-kept-");
		writeFileSync(join(userData, "browser.json"), JSON.stringify({ tabs }));
		const file = new BrowserFile(userData);
		return Object.fromEntries(
			[...file.workspaces()].map((id) => [id, file.tabs(id)]),
		);
	};

	const PAGE_A = aNumberedPageId(1);
	const PAGE_B = aNumberedPageId(2);

	it("are read back per Workspace, and anything else in the file is dropped", () => {
		const a = { id: PAGE_A, number: 1, url: "https://a.test/", title: "" };
		const c = { id: PAGE_B, number: 1, url: "https://c.test/", title: "" };
		expect(
			tabsIn({
				[W1]: {
					tabs: [a, { ...a, url: "file:///etc/passwd" }, 3],
					frontId: PAGE_A,
				},
				[W2]: { tabs: "nope" },
				[W3]: { tabs: [c], frontId: aNumberedPageId(5) },
			}),
		).toEqual({ [W1]: { tabs: [a], frontId: PAGE_A }, [W3]: { tabs: [c] } });
	});

	it("keep each page's title and its Back and Forward by its page, and none for a file that kept none or not as they are", () => {
		const trail = { urls: ["https://a.test/", "https://z.test/"], at: 0 };
		const a = {
			id: PAGE_A,
			number: 1,
			url: "https://a.test/",
			title: "A",
			trail,
		};
		const b = { id: PAGE_B, number: 3, url: "https://b.test/" };
		expect(
			tabsIn({
				[W1]: {
					tabs: [
						a,
						{
							...b,
							title: 7,
							trail: { urls: ["file:///etc/passwd", "https://b.test/"], at: 1 },
						},
					],
				},
			}),
		).toEqual({ [W1]: { tabs: [a, { ...b, title: "" }] } });
	});

	it("keep each page's id, so the panes showing them find them again, and its number; a missing or taken number is given the next free one, a missing id a new one", () => {
		const read = tabsIn({
			[W1]: {
				tabs: [
					{ id: PAGE_A, number: 4, url: "https://a.test/" },
					{ id: PAGE_B, number: 4, url: "https://b.test/" },
					{ number: "x", url: "https://c.test/" },
				],
				frontId: PAGE_B,
			},
		})[W1]!;
		expect(read.tabs.map((one) => one.number)).toEqual([4, 5, 6]);
		const [a, b, c] = read.tabs.map((one) => one.id);
		expect([a, b, read.frontId]).toEqual([PAGE_A, PAGE_B, PAGE_B]);
		expect(isId(c)).toBe(true);
	});

	it("are read of a DevHub that knew a tab by its number alone, each given an id", () => {
		const trail = { urls: ["https://a.test/", "https://z.test/"], at: 0 };
		const read = tabsIn({
			[W1]: {
				urls: [
					"https://a.test/",
					"file:///etc/passwd",
					"https://b.test/",
					"https://c.test/",
				],
				ids: [4, 2, 4, "x"],
				titles: ["A", "Files", 7],
				trails: [trail, null, null],
				front: 2,
			},
			[W2]: { urls: ["https://d.test/"], front: 5 },
		});
		const { tabs, frontId } = read[W1]!;
		expect(tabs.map(({ id: _id, ...rest }) => rest)).toEqual([
			{ number: 4, url: "https://a.test/", title: "A", trail },
			{ number: 5, url: "https://b.test/", title: "" },
			{ number: 6, url: "https://c.test/", title: "" },
		]);
		expect(tabs.every((one) => isId(one.id))).toBe(true);
		expect(new Set(tabs.map((one) => one.id)).size).toBe(3);
		expect(frontId).toBe(tabs[1]!.id);
		expect(read[W2]!.tabs).toHaveLength(1);
		expect(read[W2]!.frontId).toBeUndefined();
	});

	it("are dropped for a Workspace seen open this run and then closed, never for one not yet seen", () => {
		const userData = makeTempDir("devhub-kept-");
		const kept = {
			tabs: [{ id: PAGE_A, number: 1, url: "https://a.test/", title: "" }],
			frontId: PAGE_A,
		};
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({ tabs: { [W1]: kept, [W3]: kept } }),
		);
		const host = hostFor(userData);
		const file = host["file"];
		host.prune(new Set([W1, W2]), new Set());
		expect([...file.workspaces()]).toEqual([W1, W3]);
		host.prune(new Set([W2]), new Set());
		expect([...file.workspaces()]).toEqual([W3]);
		flushUnwrittenFiles();
		expect(
			JSON.parse(readFileSync(join(userData, "browser.json"), "utf8")).tabs,
		).toEqual({ [W3]: kept });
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
