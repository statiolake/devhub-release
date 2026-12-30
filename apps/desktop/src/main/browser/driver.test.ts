import type { PageId } from "../../model/ids.js";
import { anAgentId, aPageId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { FULL_SESSION } from "../../model/browserContainer.js";
import { browserCommand } from "./browserCommand.testKit.js";
import { BrowserDriver, navigatedWords } from "./driver.js";
import type { BrowserTab, WorkspaceBrowser } from "./types.js";
import { fromHere, noCredentials } from "./browserHost.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

vi.mock("../electron.js", () => ({ electron: {} }));

describe("what navigate says", () => {
	const there = {
		asked: "https://app.example.com/billing",
		url: "https://app.example.com/billing",
		arrived: true,
		loading: false,
	};

	it("names the page it is on", () => {
		expect(navigatedWords(there)).toBe(
			"https://app.example.com/billing に移動した。",
		);
		// One page, spelled as the person typed it.
		expect(
			navigatedWords({
				...there,
				asked: "https://app.example.com",
				url: "https://app.example.com/",
			}),
		).toBe("https://app.example.com/ に移動した。");
	});

	it("says the site sent it elsewhere", () => {
		expect(
			navigatedWords({ ...there, url: "https://app.example.com/login" }),
		).toBe(
			"https://app.example.com/billing を開いたら https://app.example.com/login に移った。",
		);
	});

	it("says to look again while it may still change", () => {
		expect(navigatedWords({ ...there, loading: true })).toMatch(
			/に移動した。.*別の URL に移ることもある: 'wait-for --load'/u,
		);
		// The page of before is still the tab's.
		const under = navigatedWords({
			...there,
			url: "https://other.example.com/",
			arrived: false,
		});
		expect(under).toMatch(/まだ切り替わっていない。.*'wait-for --load'/u);
		expect(under).not.toContain("https://other.example.com/");
		expect(under).not.toContain("に移った");
	});
});

describe("what closing a tab says", () => {
	it("is the number the list had it under, not how many are left", async () => {
		const tabs = [1, 2, 3].map((number) =>
			fakeOf<BrowserTab>("BrowserTab", {
				id: aPageId(`tab${String(number)}`),
				unloaded: undefined,
				container: FULL_SESSION,
				contents: {
					getURL: () => `https://${String(number)}.example.com/`,
					getTitle: () => `Page ${String(number)}`,
					isDestroyed: () => false,
				},
			}),
		);
		let closed: (tab: BrowserTab) => void = () => undefined;
		const browser = fakeOf<WorkspaceBrowser>("WorkspaceBrowser", {
			control: {
				act: (_what: string, run: () => unknown) => run(),
				offReason: () => undefined,
				takeWords: () => undefined,
			},
			audit: { record: () => undefined },
			tabs: () => [...tabs],
			isOnScreen: () => false,
			closeTab: (id: PageId) => {
				const [tab] = tabs.splice(
					tabs.findIndex((one) => one.id === id),
					1,
				);
				closed(tab!);
			},
			onTabClosed: (listener: typeof closed) => {
				closed = listener;
				return () => undefined;
			},
			onDialog: () => () => undefined,
			dialog: () => undefined,
			touch: () => undefined,
		});
		const driver = new BrowserDriver(browser, () => [], noCredentials);
		const answer = await driver.run(browserCommand(["tabs", "close", "1"]), {
			agentId: anAgentId("a1"),
			agentName: "Agent",
			...fromHere,
			local: false,
			cwd: "/home/user",
			folder: undefined,
		});
		expect(answer.message).toContain("タブ 1 を閉じた。");
		expect(answer.message).toContain("Page 3");
		expect(answer.message).not.toContain("Page 2");
	});
});
