/** What a tab's address offers while one is typed (`BrowserHost.knownAddresses`). */

import { aBrowserTabId, aWorkspaceId } from "../../model/ids.testKit.js";
import type { BrowserTabId } from "../../model/browserTabId.js";
import { FULL_SESSION } from "../../model/browserContainer.js";
import { describe, expect, it, vi } from "vitest";
import { PAGE_HOST_CALLS } from "../../ipc/pageHost.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { hostFor, holding } from "./browserHost.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";

vi.mock("../electron.js", () => ({ electron: {} }));

const SECRET = { kind: "secret", number: 1 } as const;

const page = (url: string) => ({ url, title: url.slice(8, 9).toUpperCase() });

describe("the pages an address offers", () => {
	const host = hostFor(makeTempDir("devhub-known-"));
	const tabs = [
		{
			id: 1,
			container: FULL_SESSION,
			at: "https://a.test/",
			went: ["https://b.test/"],
		},
		{
			id: 2,
			container: FULL_SESSION,
			at: "https://c.test/",
			went: ["about:blank"],
		},
		{
			id: 3,
			container: SECRET,
			at: "https://s.test/",
			went: ["https://t.test/"],
		},
		{ id: 4, container: SECRET, at: "https://u.test/", went: [] },
	];
	holding(
		host,
		fakeOf<WorkspaceBrowserImpl>("WorkspaceBrowserImpl", {
			tabs: () => tabs,
			tab: (id: BrowserTabId) => tabs.find((one) => one.id === id),
			shownPage: (tab: (typeof tabs)[number]) => page(tab.at),
			wentThrough: (tab: (typeof tabs)[number]) =>
				[tab.at, ...tab.went].map(page),
		}),
	);
	vi.spyOn(host["ports"], "closedPages").mockReturnValue(
		["https://d.test/", "https://b.test/"].map(page),
	);
	const offered = (tab: BrowserTabId) =>
		host["knownAddresses"](aWorkspaceId("w1"), tab).map((one) => [
			one.url,
			one.from,
		]);

	it("are its browser's other tabs, what its tabs went through and what was closed, each once, not where it is", () => {
		expect(offered(aBrowserTabId(1))).toEqual([
			["https://c.test/", "open"],
			["https://b.test/", "trail"],
			["https://d.test/", "closed"],
		]);
	});

	it("are its own container's alone: a secret tab's are told nowhere else, nor it of others", () => {
		expect(offered(aBrowserTabId(3))).toEqual([
			["https://u.test/", "open"],
			["https://t.test/", "trail"],
		]);
	});

	it("are asked for by a tab's number", () => {
		expect(() => PAGE_HOST_CALLS.getKnownAddresses.heard(["1"])).toThrow();
	});
});
