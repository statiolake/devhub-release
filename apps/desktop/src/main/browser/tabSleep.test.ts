import type { PageId } from "../../model/ids.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { FULL_SESSION } from "../../model/browserContainer.js";
import { browser, fakePage } from "./containers.testKit.js";
import { TabSleep } from "./tabSleep.js";
import type { BrowserTab } from "./types.js";

const HOUR = 3_600_000;

/** Loaded, the first in front. `seen`: those on screen. */
async function twoTabs() {
	const { impl } = browser({
		prepare: (page) => {
			page.loadURL = (url: string) => {
				page.url = url;
				return Promise.resolve();
			};
		},
	});
	for (const url of ["https://a.example/", "https://b.example/"])
		await impl.openTab(url, { container: FULL_SESSION });
	impl.activate(impl.tabs()[0]!.id);
	const seen = new Set<PageId>();
	const sleep = new TabSleep({
		browsers: new Map([[aWorkspaceId("w1"), impl]]),
		onScreen: (tab) => seen.has(tab.id),
		after: () => HOUR,
	});
	const page = (at: number) => fakePage(impl.tabs()[at]!);
	return { impl, seen, sleep, page };
}

const asleep = (tabs: readonly BrowserTab[]) =>
	tabs.map((tab) => tab.unloaded?.url);

describe("a tab no one uses", () => {
	it("sleeps in its place, under its id, once the time is up, its page ended", async () => {
		const { impl, sleep, page } = await twoTabs();
		const ids = impl.tabs().map((tab) => tab.id);
		const pages = [page(0), page(1)];
		sleep.look(0);
		sleep.look(HOUR - 1);
		expect(asleep(impl.tabs())).toEqual([undefined, undefined]);
		sleep.look(HOUR);
		expect(asleep(impl.tabs())).toEqual([
			"https://a.example/",
			"https://b.example/",
		]);
		expect(impl.tabs().map((tab) => tab.id)).toEqual(ids);
		expect(impl.activeTab()?.id).toBe(ids[0]);
		expect(pages.map((one) => one.destroyed)).toEqual([true, true]);
	});

	it("is not closed by what its ended page says after", async () => {
		const { impl, sleep, page } = await twoTabs();
		const before = page(0);
		sleep.look(0);
		sleep.look(HOUR);
		before.emit("close");
		before.emit("destroyed");
		expect(impl.tabs()).toHaveLength(2);
	});

	it("stays muted", async () => {
		const { impl, sleep, page } = await twoTabs();
		const before = page(1);
		impl.toggleMute(impl.tabs()[1]!.id);
		sleep.look(0);
		sleep.look(HOUR);
		expect(page(1)).not.toBe(before);
		expect([page(0).muted, page(1).muted]).toEqual([false, true]);
		impl.toggleMute(impl.tabs()[1]!.id);
		expect(page(1).muted).toBe(false);
	});

	it("is loaded again when it is reached, and starts its time anew", async () => {
		const { impl, sleep } = await twoTabs();
		sleep.look(0);
		sleep.look(HOUR);
		await impl.ready(impl.tabs()[1]!);
		expect(asleep(impl.tabs())).toEqual(["https://a.example/", undefined]);
		sleep.look(HOUR + 1);
		expect(asleep(impl.tabs())[1]).toBeUndefined();
	});

	it("stays while it is on screen, sounds, or holds what the person typed", async () => {
		const { impl, seen, sleep, page } = await twoTabs();
		seen.add(impl.tabs()[0]!.id);
		page(1).isCurrentlyAudible = () => true;
		sleep.look(0);
		sleep.look(2 * HOUR);
		expect(asleep(impl.tabs())).toEqual([undefined, undefined]);

		page(1).isCurrentlyAudible = () => false;
		page(1).emit(
			"before-input-event",
			{ preventDefault: () => undefined },
			{ type: "keyDown", key: "a", modifiers: [] },
		);
		sleep.look(4 * HOUR);
		expect(asleep(impl.tabs())).toEqual([undefined, undefined]);
	});
});
