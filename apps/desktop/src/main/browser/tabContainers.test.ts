import { describe, expect, it } from "vitest";
import {
	FULL_SESSION,
	type BrowserContainer,
} from "../../model/browserContainer.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import { SiteZoom } from "./siteZoom.js";
import {
	TabContainers,
	type BrowserProfile,
	type TabContainersPorts,
} from "./tabContainers.js";
import type { BrowserTab } from "./types.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";

const KEPT = fakeOf<BrowserProfile>("BrowserProfile", {});

const containers = () =>
	new TabContainers(
		fakeOf<TabContainersPorts>("TabContainersPorts", {
			profile: KEPT,
			incognitoProfile: () => fakeOf<BrowserProfile>("BrowserProfile", {}),
		}),
	);

describe("a container's number that comes back", () => {
	it("is another container: the one gone reaches no profile", () => {
		const made = containers();
		const gone = made.fresh();
		const profile = made.profileOf(gone);
		made.release(gone);
		const next = made.fresh();
		expect(next.number).toBe(gone.number);
		expect(made.profileOf(next)).not.toBe(profile);
		expect(() => made.profileOf(gone)).toThrow(/is gone/u);
	});
});

describe("a site's zoom in a secret container", () => {
	it("is that container's alone: never the kept one's, nor written down", () => {
		const made = containers();
		const secret = made.fresh();
		const other = made.fresh();
		const url = "https://example.com/";
		const kept: unknown[] = [];
		const zoom = new SiteZoom({
			zoom: () => undefined,
			keepZoom: (...given) => kept.push(given),
		});
		const tabIn = (container: BrowserContainer) =>
			fakeOf<BrowserTab>("BrowserTab", {
				container,
				contents: { isDestroyed: () => false, getURL: () => url },
			});
		const tabs = [secret, other, FULL_SESSION].map(tabIn);
		const drawn: [BrowserTab, number][] = [];
		zoom.step(
			fakeOf<WorkspaceBrowserImpl>("WorkspaceBrowserImpl", {
				workspaceId: aWorkspaceId("w1"),
				tabs: () => tabs,
				setZoom: (tab: BrowserTab, factor: number) => drawn.push([tab, factor]),
			}),
			tabs[0]!,
			"in",
		);
		expect(drawn).toHaveLength(1);
		expect(drawn[0]?.[0]).toBe(tabs[0]);
		expect(kept).toEqual([]);
		expect(
			tabs.map((tab) => zoom.factor(aWorkspaceId("w1"), tab.container, url)),
		).toEqual([1.1, 1, 1]);
	});
});
