import { aBrowserTabId } from "../../model/ids.testKit.js";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { DocumentGuard, siteTouches } from "./documentGuard.js";
import { clearSite, type SitePage } from "./siteData.js";

const SITE = "example.com";
const PAGE = "https://app.example.com";

/** A profile with one tab at `PAGE`, whose site an Agent touched. */
function profile(
	given: {
		/** What happens as the data is cleared, by how often it was. */
		readonly clearing?: (times: number) => void;
		readonly stays?: boolean;
		readonly keepsCookie?: boolean;
	} = {},
) {
	const did: string[] = [];
	let at = PAGE;
	let times = 0;
	let cookies = [{ domain: ".example.com" }, { domain: "example.org" }];
	const session = {
		cookies: { get: async () => cookies },
		clearData: async ({ origins }: { origins: string[] }) => {
			did.push("clear");
			expect(origins).toEqual(
				expect.arrayContaining([
					PAGE,
					`https://${SITE}`,
					"https://b.example.com:8443",
				]),
			);
			times += 1;
			if (given.keepsCookie !== true)
				cookies = cookies.filter((one) => one.domain === "example.org");
			given.clearing?.(times);
		},
	} as unknown as Electron.Session;
	const contents = Object.assign(new EventEmitter(), {
		isDestroyed: () => false,
		navigationHistory: { getAllEntries: () => [], clear: () => undefined },
	}) as unknown as Electron.WebContents;
	const page: SitePage = {
		id: aBrowserTabId(4),
		contents,
		guard: new DocumentGuard(),
		origins: () => [at],
		leave: async () => {
			did.push("leave");
			if (given.stays !== true) at = "null";
		},
		back: () => {
			did.push("back");
			at = PAGE;
		},
	};
	const touches = siteTouches(session);
	touches.keep(["https://b.example.com:8443"], { what: "x", at: 1 });
	return {
		did,
		touches,
		comes: () => {
			at = PAGE;
		},
		clear: () => clearSite(session, SITE, () => [page]),
	};
}

describe("clearing a site's data", () => {
	it("clears twice with no page of the site there, then ends its touch", async () => {
		const { clear, did, touches } = profile();
		await clear();
		expect(did).toEqual(["leave", "clear", "clear", "back"]);
		expect(touches.of(SITE)).toBeUndefined();
	});

	it("clears nothing of a stranger's under the same suffix", async () => {
		const cleared = new Set<string>();
		const session = {
			cookies: {
				get: async () =>
					cleared.size === 0
						? [{ domain: "www.a.glitch.me" }, { domain: "b.glitch.me" }]
						: [{ domain: "b.glitch.me" }],
			},
			clearData: async ({ origins }: { origins: string[] }) =>
				origins.forEach((one) => cleared.add(one)),
		} as unknown as Electron.Session;
		await clearSite(session, "a.glitch.me", () => []);
		expect([...cleared]).toEqual([
			"https://a.glitch.me",
			"http://a.glitch.me",
			"https://www.a.glitch.me",
			"http://www.a.glitch.me",
		]);
	});

	it("counts no clearing a page of the site came after", async () => {
		const one = profile({
			clearing: (times) => {
				if (times === 2) one.comes();
			},
		});
		await one.clear();
		expect(one.did).toEqual([
			"leave",
			"clear",
			"clear",
			"leave",
			"clear",
			"clear",
			"back",
		]);
	});

	it("says why it is not known to have worked, and the touch stands", async () => {
		const again = profile({
			clearing: () => {
				again.touches.keep([PAGE], { what: "y", at: 2 });
			},
		});
		for (const [one, why] of [
			[profile({ stays: true }), /タブ 4 がこのサイトのページを離れません/u],
			[profile({ keepsCookie: true }), /Cookie が.*残っています/u],
			[again, /エージェントがまたこのサイトに触れました/u],
		] as const) {
			await expect(one.clear()).rejects.toThrow(why);
			expect(one.touches.of(SITE)).toBeDefined();
			expect(one.did.at(-1)).toBe("back");
		}
	});
});
