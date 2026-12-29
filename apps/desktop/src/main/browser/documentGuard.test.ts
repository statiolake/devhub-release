import { aBrowserTabId } from "../../model/ids.testKit.js";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { EVERY_SITE } from "../../model/site.js";
import { describe, expect, it } from "vitest";
import {
	askedFor,
	DocumentGuard,
	LockedPage,
	SiteTouches,
	STAYS_ON,
	touchedRefusal,
	type TouchedSite,
	type GuardedPage,
} from "./documentGuard.js";
import { effectOf, PAGE_METHODS } from "./pageMethods.js";

const NAVIGATED = { frame: { id: "main" } };

function page(
	url: () => string,
	certificates = false,
	sites = new SiteTouches(),
	frames: readonly string[] = [],
): GuardedPage {
	return {
		url,
		origins: () => frames,
		sites,
		certificates,
		cookieHosts: async () => [".a.example.com"],
	};
}

/** Everything standing taken off, as a refused fill does; the commands it takes. */
async function takeOff(guard: DocumentGuard) {
	const sent: [string, unknown][] = [];
	guard.on({
		devhub: async (method, params) => sent.push([method, params]),
		watchDocuments: async () => undefined,
	});
	await guard.takeOff();
	return sent;
}

/** A script for new documents answered with its identifier. */
async function script(guard: DocumentGuard, identifier: string) {
	await guard.sending(
		"Page.addScriptToEvaluateOnNewDocument",
		{},
		undefined,
		async () => ({ identifier }),
	);
}

/** Tabs of one group: the first opened the second, and that one the third. */
function group() {
	const guards = [1, 2, 3].map(() => new DocumentGuard(() => 0));
	guards.forEach((guard, at) => {
		guard.made(aBrowserTabId(at + 1), guards[at - 1]);
	});
	return guards as [DocumentGuard, DocumentGuard, DocumentGuard];
}

/** Every command of the protocol, as Playwright's own types list it. */
function protocol(): readonly string[] {
	const types = readFileSync(
		join(
			dirname(createRequire(import.meta.url).resolve("playwright-core")),
			"types/protocol.d.ts",
		),
		"utf8",
	);
	const map = types.slice(
		types.indexOf("interface CommandParameters"),
		types.indexOf("interface CommandReturnValues"),
	);
	return [...map.matchAll(/"(\w+\.\w+)":/gu)].map(([, name]) => name ?? "");
}

describe("what an Agent did to a tab's document", () => {
	it("is touched by a script the Agent names, not by a read", () => {
		const guard = new DocumentGuard(() => 0);
		guard.agentCommand("DOM.getDocument");
		guard.agentCommand("Accessibility.getFullAXTree");
		expect(guard.touched()).toBeUndefined();
		guard.agentCommand("Runtime.evaluate", { expression: "1" });
		guard.agentCommand("DOM.setOuterHTML");
		expect(guard.touched()).toEqual({ what: "Runtime.evaluate", at: 0 });
	});

	it("starts clean with the main frame's next document, not a frame's", () => {
		const guard = new DocumentGuard();
		guard.agentCommand("Runtime.evaluate");
		guard.hear(
			"Page.frameNavigated",
			{ frame: { id: "f", parentId: "main" } },
			undefined,
		);
		guard.hear("Page.frameNavigated", NAVIGATED, "child-session");
		expect(guard.touched()).toBeDefined();
		const before = guard.document();
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()).toBeUndefined();
		expect(guard.document()).toBe(before + 1);
	});

	it("keeps a script for new documents, and interception, across documents until taken", async () => {
		const guard = new DocumentGuard(() => 5);
		guard.agentCommand("Page.addScriptToEvaluateOnNewDocument");
		await script(guard, "7");
		guard.agentCommand("Fetch.enable");
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()?.what).toBe("Page.addScriptToEvaluateOnNewDocument");
		guard.agentCommand("Page.removeScriptToEvaluateOnNewDocument", {
			identifier: "7",
		});
		expect(guard.touched()?.what).toBe("Fetch.enable");
		guard.agentCommand("Page.addScriptToEvaluateOnNewDocument");
		await script(guard, "8");
		expect(await takeOff(guard)).toEqual([
			["Fetch.disable", {}],
			["Page.removeScriptToEvaluateOnNewDocument", { identifier: "8" }],
		]);
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()).toBeUndefined();
	});

	it("stays touched when the Agent turns a lasting touch off, or DevHub takes it, in the same document", async () => {
		// Interception on, a navigation rewritten, interception off.
		const fetch = new DocumentGuard(() => 1);
		fetch.agentCommand("Fetch.enable");
		fetch.hear("Page.frameNavigated", NAVIGATED, undefined);
		fetch.agentCommand("Fetch.disable");
		expect(fetch.touched()?.what).toBe("Fetch.enable");
		fetch.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(fetch.touched()).toBeUndefined();
		// A script for new documents, a navigation, the script removed.
		const scripted = new DocumentGuard(() => 2);
		scripted.agentCommand("Page.addScriptToEvaluateOnNewDocument");
		await script(scripted, "3");
		scripted.hear("Page.frameNavigated", NAVIGATED, undefined);
		scripted.agentCommand("Page.removeScriptToEvaluateOnNewDocument", {
			identifier: "3",
		});
		expect(scripted.touched()?.what).toBe(
			"Page.addScriptToEvaluateOnNewDocument",
		);
		// A refused fill takes the lasting touches off: a retry without a
		// reload is refused still.
		const retried = new DocumentGuard(() => 4);
		retried.agentCommand("Page.addScriptToEvaluateOnNewDocument");
		await script(retried, "9");
		retried.hear("Page.frameNavigated", NAVIGATED, undefined);
		await takeOff(retried);
		expect(retried.touched()).toBeDefined();
		retried.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(retried.touched()).toBeUndefined();
	});

	it("has a script off that is not found, and leaves on what failed otherwise", async () => {
		const guard = new DocumentGuard(() => 1);
		await script(guard, "7");
		guard.agentCommand("Fetch.enable");
		guard.on({
			devhub: async (method) => {
				throw new Error(
					method === "Fetch.disable" ? "closed" : "Script not found",
				);
			},
			watchDocuments: async () => undefined,
		});
		const { removed, left } = await guard.takeOff();
		expect(removed).toEqual(["新しいページで動くスクリプト 7"]);
		expect(left).toEqual([expect.stringContaining("(closed)")]);
		expect(await takeOff(guard)).toEqual([["Fetch.disable", {}]]);
	});

	it("is touched by certificates left unchecked, until a document after they are checked again", async () => {
		const guard = new DocumentGuard(
			() => 1,
			page(() => "https://example.com/", true),
		);
		guard.agentCommand("Runtime.evaluate");
		guard.agentCommand("Security.setIgnoreCertificateErrors", { ignore: true });
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()?.what).toBe("Security.setIgnoreCertificateErrors");
		expect(await takeOff(guard)).toEqual([
			["Security.setIgnoreCertificateErrors", { ignore: false }],
		]);
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()?.asks).toBe(true);
	});

	it("is locked once filled: every command an Agent names is refused until the document goes", () => {
		const guard = new DocumentGuard();
		guard.lock([12, 14]);
		expect(guard.locked()).toBe(true);
		expect(guard.filled()).toEqual([12, 14]);
		expect(() => guard.agentCommand("DOM.getDocument")).toThrow(LockedPage);
		expect(() => guard.agentCommand("Runtime.evaluate")).toThrow(
			/ページが変わるまで/u,
		);
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.locked()).toBe(false);
		expect(guard.filled()).toEqual([]);
		expect(() => guard.agentCommand("Runtime.evaluate")).not.toThrow();
	});

	it("is locked again when a page is shown as it was kept, once a secret was filled in the tab", () => {
		const guard = new DocumentGuard();
		const back = { ...NAVIGATED, type: "BackForwardCacheRestore" };
		guard.hear("Page.frameNavigated", back, undefined);
		expect(guard.locked()).toBe(false);
		guard.lock([12]);
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.locked()).toBe(false);
		guard.hear("Page.frameNavigated", back, undefined);
		expect(guard.locked()).toBe(true);
		// Which fields hold it is not known.
		expect(guard.filled()).toBeUndefined();
	});

	it("is touched again when a page is shown as it was kept, once an Agent wrote to one in the tab", () => {
		const guard = new DocumentGuard();
		const back = { ...NAVIGATED, type: "BackForwardCacheRestore" };
		guard.hear("Page.frameNavigated", back, undefined);
		expect(guard.touched()).toBeUndefined();
		guard.agentCommand("Runtime.evaluate", { expression: "1" });
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()).toBeUndefined();
		guard.hear("Page.frameNavigated", back, undefined);
		expect(guard.touched()?.what).toBe("Runtime.evaluate");
	});

	it("counts every command of the protocol nobody has read as writing to the document", () => {
		const all = protocol();
		expect(all.length).toBeGreaterThan(500);
		for (const method of [...all, "Page.somethingNew", "New.command"]) {
			if (PAGE_METHODS.has(method)) continue;
			expect(effectOf(method), method).toBe(
				// Answered by DevHub itself; no page is sent them.
				/^Page\.(?:bringToFront|setInterceptFileChooserDialog)$/u.test(method)
					? "leaves"
					: "writes",
			);
		}
	});

	it("says of every command that changes what a page is made of that it does", () => {
		// By name: a setter of the page's own domains leaves nothing as it was.
		// The few that do say so here.
		expect(
			[...PAGE_METHODS]
				.filter((method) =>
					/^(?:Animation|CSS|CacheStorage|DOM|DOMStorage|Debugger|Fetch|IndexedDB|Network|Runtime|Security|WebAuthn)\.(?:add|clear|continue|copy|create|delete|force|fulfill|fail|move|remove|replay|set|undo|redo|evaluate|call|run|compile)/u.test(
						method,
					),
				)
				.filter((method) => effectOf(method) === "leaves")
				.sort(),
		).toEqual(LEAVES_BY_NAME_ALONE);
		expect(
			[...PAGE_METHODS].filter((method) => effectOf(method) === "lasts").sort(),
		).toEqual(Object.keys(STAYS_ON).sort());
	});

	it("takes off all that an Agent left on, each in the session it was set in", async () => {
		const guard = new DocumentGuard(
			() => 0,
			page(() => "https://example.com/", true),
		);
		guard.agentCommand("Page.setBypassCSP", { enabled: true });
		guard.agentCommand("Network.setExtraHTTPHeaders", { headers: { a: "b" } });
		guard.agentCommand("Fetch.enable", {}, "frame");
		guard.agentCommand("Debugger.setBreakpointByUrl", { url: "https://a/" });
		guard.agentCommand("Debugger.pause");
		// Turned off in another session, it is on still.
		guard.agentCommand("Fetch.disable");
		guard.agentCommand("Page.setBypassCSP", { enabled: false });
		const sent: unknown[] = [];
		guard.on({
			devhub: async (method, _params, session) => sent.push([session, method]),
			watchDocuments: async () => undefined,
		});
		await guard.takeOff();
		expect(sent).toEqual([
			[undefined, "Network.setExtraHTTPHeaders"],
			["frame", "Fetch.disable"],
			[undefined, "Debugger.disable"],
		]);
		expect(guard.touched()).toBeDefined();
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()?.asks).toBe(true);
		// Turned off when it was not on, nothing is done.
		guard.agentCommand("Page.setBypassCSP", { enabled: false });
		guard.agentCommand("Network.setExtraHTTPHeaders", { headers: {} });
		expect(guard.touched()?.asks).toBe(true);
	});

	it("asks about a clean document of a site an Agent touched, in every tab of the profile", async () => {
		const sites = new SiteTouches();
		let at = "https://app.example.com/form";
		const tabs = [0, 1].map(
			() =>
				new DocumentGuard(
					() => 0,
					page(() => at, false, sites),
				),
		) as [DocumentGuard, DocumentGuard];
		const asked = (url: string) => {
			at = url;
			return tabs.map((one) => {
				const touch = one.touched();
				return touch?.asks === true ? touch.what : touch;
			});
		};
		tabs[0].agentCommand("DOM.getDocument");
		expect(asked("https://app.example.com/")).toEqual([undefined, undefined]);
		tabs[0].agentCommand("Runtime.evaluate", { expression: "1" });
		// This document is refused; another tab's is asked about.
		expect(tabs[0].touched()).toEqual({ what: "Runtime.evaluate", at: 0 });
		tabs[0].hear("Page.frameNavigated", NAVIGATED, undefined);
		for (const url of ["https://app.example.com/", "https://example.com/"])
			expect(asked(url)).toEqual(["Runtime.evaluate", "Runtime.evaluate"]);
		expect(asked("https://example.net/")).toEqual([undefined, undefined]);
		// What a command names is touched, wherever it was sent.
		tabs[0].agentCommand("Network.setCookie", {
			name: "a",
			value: "b",
			domain: ".example.org",
		});
		tabs[0].agentCommand("DOMStorage.setDOMStorageItem", {
			storageId: { storageKey: "https://shop.example/^0" },
		});
		await tabs[0].sending("Network.clearBrowserCookies", {}, undefined, () =>
			Promise.resolve({}),
		);
		tabs[0].hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(asked("https://www.example.org/")[1]).toBe("Network.setCookie");
		expect(asked("https://shop.example/")[1]).toBe(
			"DOMStorage.setDOMStorageItem",
		);
		expect(asked("blob:https://shop.example/1")[1]).toBe(
			"DOMStorage.setDOMStorageItem",
		);
	});

	it("touches the site of each document that starts while something is on, or not answered yet", async () => {
		const sites = new SiteTouches();
		let at = "https://a.example/";
		const guard = new DocumentGuard(
			() => 0,
			page(() => at, false, sites),
		);
		const goes = (url: string, frame: object = {}) => {
			guard.hear("Page.frameNavigated", { frame: { url, ...frame } }, "");
		};
		// Sent while the page goes, it runs in the one that comes.
		let answer = (): void => undefined;
		guard.agentCommand("Runtime.evaluate");
		const sent = guard.sending(
			"Runtime.evaluate",
			{},
			undefined,
			() => new Promise<void>((done) => (answer = done)),
		);
		at = "https://b.example/";
		goes(at);
		expect(guard.touched()).toEqual({ what: "Runtime.evaluate", at: 0 });
		answer();
		await sent;
		goes(at);
		expect(guard.touched()?.asks).toBe(true);
		guard.agentCommand("Page.setBypassCSP", { enabled: true });
		goes("https://frame.example/", { parentId: "main" });
		goes("about:blank", { securityOrigin: "https://c.example" });
		expect(sites.of("frame.example")?.what).toBe("Page.setBypassCSP");
		expect(sites.of("c.example")?.what).toBe("Page.setBypassCSP");
		expect(sites.of("d.example")).toBeUndefined();
	});

	it("is not touched by a script for new documents with nothing in it", async () => {
		const sites = new SiteTouches();
		const guard = new DocumentGuard(
			() => 0,
			page(() => "https://example.com/", false, sites),
		);
		const params = { source: "", worldName: "utility" };
		guard.agentCommand("Page.addScriptToEvaluateOnNewDocument", params);
		await guard.sending(
			"Page.addScriptToEvaluateOnNewDocument",
			params,
			undefined,
			async () => ({ identifier: "1" }),
		);
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()).toBeUndefined();
		expect(await takeOff(guard)).toEqual([]);
	});

	it("touches the site a frame's or a worker's session is of, not the page's", () => {
		for (const type of ["service_worker", "iframe"]) {
			const sites = new SiteTouches();
			const guard = new DocumentGuard(
				() => 0,
				page(() => "https://example.com/", false, sites),
			);
			guard.hear(
				"Target.attachedToTarget",
				{ sessionId: "S", targetInfo: { type, url: "https://example.org/x" } },
				"",
			);
			guard.agentCommand("Runtime.getProperties", {}, "S");
			expect(sites.of("example.org"), type).toBeUndefined();
			guard.agentCommand("Runtime.evaluate", { expression: "1" }, "S");
			expect(sites.of("example.org")?.what, type).toBe("Runtime.evaluate");
			expect(sites.of("example.com"), type).toBeUndefined();
		}
	});

	it("records the origins a page's command reached: its frames of the site, an empty page's own", () => {
		const sites = new SiteTouches();
		const command = (url: string, frames: readonly string[]) => {
			const guard = new DocumentGuard(
				() => 0,
				page(() => url, false, sites, frames),
			);
			guard.agentCommand("Runtime.evaluate");
		};
		command("https://example.com/a?b", [
			"https://example.com",
			"https://app.example.com",
			"https://example.org",
			"null",
		]);
		command("about:blank", ["https://example.net:8443"]);
		expect(sites.of("example.com")?.origins).toEqual([
			"https://example.com",
			"https://app.example.com",
		]);
		expect(sites.of("example.net")?.origins).toEqual([
			"https://example.net:8443",
		]);
		expect(sites.of("example.org")).toBeUndefined();
	});

	it("remembers a kept profile's sites with it, a known one's new origins too", () => {
		const kept: Record<string, TouchedSite> = {};
		const file = {
			touchedSites: () => kept,
			keepTouchedSite: (site: string, touched: TouchedSite) => {
				kept[site] = touched;
			},
			touchesUnread: () => undefined,
			touchesCleared: () => undefined,
		};
		const first = new SiteTouches();
		first.rememberedIn(file);
		first.keep(["a.example.com", "example.com", ""], { what: "x", at: 1 });
		const next = new SiteTouches();
		next.rememberedIn(file);
		expect(next.of("b.example.com")).toEqual({ what: "x", at: 1, origins: [] });
		next.keep(["https://b.example.com"], { what: "y", at: 2 });
		expect(kept).toEqual({
			"example.com": { what: "x", at: 1, origins: ["https://b.example.com"] },
		});
	});

	it("is any site's once what was remembered does not read", () => {
		const sites = new SiteTouches();
		sites.rememberedIn({
			touchedSites: () => ({}),
			keepTouchedSite: () => undefined,
			touchesUnread: () => 7,
			touchesCleared: () => undefined,
		});
		const touch = new DocumentGuard(
			() => 0,
			page(() => "https://example.com/", false, sites),
		).touched();
		expect(touch).toEqual({
			what: "unread",
			at: 7,
			asks: true,
			clears: EVERY_SITE,
		});
		expect(askedFor(touch!)).toContain("記録を DevHub が読めなくなった");
	});

	it("is of every host of the site, and of no stranger's under the same suffix", () => {
		const sites = new SiteTouches();
		sites.keep(["https://a.co.de", "https://a.glitch.me"], {
			what: "x",
			at: 1,
		});
		const touched = (url: string) =>
			new DocumentGuard(
				() => 0,
				page(() => url, false, sites),
			).touched();
		expect(touched("https://b.co.de/")).toMatchObject({
			asks: true,
			clears: "co.de",
		});
		expect(touched("https://b.glitch.me/")).toBeUndefined();
		// A cookie of the suffix itself reaches them all.
		sites.keep(["glitch.me"], { what: "y", at: 2 });
		expect(touched("https://b.glitch.me/")).toEqual({
			what: "y",
			at: 2,
			asks: true,
			clears: EVERY_SITE,
		});
	});

	it("reads a touch kept under a name that is no site as the wider of the two", () => {
		const kept: Record<string, TouchedSite> = {
			"a.co.de": { what: "x", at: 1, origins: ["https://a.co.de"] },
			"c.co.de": { what: "y", at: 2, origins: ["https://c.co.de"] },
			"glitch.me": { what: "z", at: 3, origins: ["https://a.glitch.me"] },
		};
		const sites = new SiteTouches();
		sites.rememberedIn({
			touchedSites: () => ({ ...kept }),
			keepTouchedSite: (site, touched) => {
				if (touched === undefined) delete kept[site];
				else kept[site] = touched;
			},
			touchesUnread: () => undefined,
			touchesCleared: () => undefined,
		});
		expect(sites.of("b.co.de")).toEqual({
			what: "x",
			at: 1,
			origins: ["https://a.co.de", "https://c.co.de"],
		});
		expect(sites.above("https://b.glitch.me")?.what).toBe("z");
		expect(Object.keys(kept).sort()).toEqual(["co.de", "glitch.me"]);
		expect(sites.cleared("co.de", 0)).toBe(true);
		expect(Object.keys(kept)).toEqual(["glitch.me"]);
	});

	it("forgets a site once it was cleared, unless an Agent touched it meanwhile", () => {
		const sites = new SiteTouches();
		let at = "https://example.com/";
		const guard = new DocumentGuard(
			() => 0,
			page(() => at, false, sites),
		);
		const goes = (url: string, type = "Navigation") => {
			at = url;
			guard.hear("Page.frameNavigated", { frame: { url }, type }, "");
		};
		guard.agentCommand("Runtime.evaluate");
		const before = sites.times("example.com");
		guard.agentCommand("Runtime.evaluate");
		expect(sites.cleared("example.com", before)).toBe(false);
		goes("https://example.com/");
		expect(guard.touched()).toMatchObject({
			asks: true,
			clears: "example.com",
		});
		// A page kept whole from before goes on with what was in it.
		goes("about:blank");
		expect(sites.cleared("example.com", sites.times("example.com"))).toBe(true);
		goes("https://example.com/", "BackForwardCacheRestore");
		expect(sites.of("example.com")).toBeDefined();
		goes("about:blank");
		guard.historyCleared();
		guard.emptied();
		expect(sites.cleared("example.com", sites.times("example.com"))).toBe(true);
		goes("https://example.com/", "BackForwardCacheRestore");
		expect(guard.touched()).toBeUndefined();
	});

	it("leaves certificates checked where the person's sign-ins are, and that touches nothing", () => {
		const guard = new DocumentGuard();
		expect(() =>
			guard.agentCommand("Security.setIgnoreCertificateErrors", {
				ignore: true,
			}),
		).toThrow(/証明書/u);
		expect(guard.touched()).toBeUndefined();
	});

	it("asks both questions of the whole group: who opened whom, all through", () => {
		for (const from of [0, 1, 2]) {
			const tabs = group();
			tabs[from]!.agentCommand("Runtime.evaluate");
			for (const at of [0, 1, 2])
				expect(tabs[at]!.touched()).toEqual({
					what: "Runtime.evaluate",
					at: 0,
					...(at === from ? {} : { tab: from + 1 }),
				});
			const filled = group();
			const before = filled[0].fills();
			filled[from]!.lock([1]);
			for (const one of filled) {
				expect(one.locked()).toBe(true);
				expect(one.filledSince(before)).toBe(true);
				expect(() => one.agentCommand("DOM.getDocument")).toThrow(LockedPage);
				expect(one.told("Network.requestWillBeSent", {})).toBeUndefined();
				expect(one.where().includes(`タブ ${String(from + 1)} `)).toBe(
					one !== filled[from],
				);
			}
			// Another's document coming does not end it, and is told.
			const beside = filled[(from + 1) % 3]!;
			beside.hear("Page.frameNavigated", NAVIGATED, undefined);
			expect(beside.told("Page.frameNavigated", NAVIGATED)).toBe(NAVIGATED);
			expect(beside.locked()).toBe(true);
			filled[from]!.hear("Page.frameNavigated", NAVIGATED, undefined);
			expect(filled.some((one) => one.locked())).toBe(false);
		}
	});

	it("is of the tabs there are: one opened meanwhile joins, one gone counts no more", () => {
		const [first, second, third] = group();
		third.lock([1]);
		const late = new DocumentGuard();
		late.made(aBrowserTabId(4), first);
		expect(late.locked()).toBe(true);
		second.gone();
		expect(first.locked()).toBe(true);
		third.gone();
		expect(first.locked()).toBe(false);
		const alone = new DocumentGuard();
		alone.made(aBrowserTabId(5), undefined);
		first.agentCommand("Runtime.evaluate");
		expect(late.touched()?.tab).toBe(1);
		expect(alone.touched()).toBeUndefined();
	});

	it("hands what touched a document that goes to the group's others, which it may have reached", () => {
		for (const goes of [
			(one: DocumentGuard) => {
				one.gone();
			},
			(one: DocumentGuard) => {
				one.hear("Page.frameNavigated", NAVIGATED, undefined);
			},
		]) {
			const [first, second] = group();
			first.agentCommand("Runtime.evaluate");
			goes(first);
			expect(second.touched()).toEqual({
				what: "Runtime.evaluate",
				at: 0,
				beside: true,
			});
			// The third was beside it too.
			second.hear("Page.frameNavigated", NAVIGATED, undefined);
			expect(second.touched()?.tab).toBe(3);
		}
	});

	it("asks the person, and refuses nothing, once every document that was beside a touched one has gone", () => {
		const goes = (one: DocumentGuard) => {
			one.hear("Page.frameNavigated", NAVIGATED, undefined);
		};
		const [opener, popup] = [
			new DocumentGuard(() => 0),
			new DocumentGuard(() => 0),
		];
		opener.made(aBrowserTabId(1));
		popup.made(aBrowserTabId(2), opener);
		opener.agentCommand("Runtime.evaluate");
		goes(opener);
		expect(opener.touched()?.tab).toBe(2);
		goes(popup);
		const doubt = {
			what: "Runtime.evaluate",
			at: 0,
			beside: true,
			asks: true,
		};
		for (const one of [opener, popup]) expect(one.touched()).toEqual(doubt);
		// No reload of either tells more, while both are there.
		goes(opener);
		goes(popup);
		expect(popup.touched()).toEqual(doubt);
		popup.gone();
		expect(opener.touched()).toEqual(doubt);
		goes(opener);
		expect(opener.touched()).toBeUndefined();
	});

	it("takes off what stays on in every tab of the group, each through its own", async () => {
		const tabs = group();
		const sent: string[] = [];
		tabs.forEach((guard, at) => {
			guard.on({
				devhub: async (method) => sent.push(`${String(at + 1)} ${method}`),
				watchDocuments: async () => undefined,
			});
			guard.agentCommand("Page.setBypassCSP", { enabled: true });
		});
		const { removed, left } = await tabs[1].takeOff();
		expect(sent).toEqual([
			"1 Page.setBypassCSP",
			"2 Page.setBypassCSP",
			"3 Page.setBypassCSP",
		]);
		expect(removed).toHaveLength(3);
		expect(left).toEqual([]);
	});

	it("tells and gives no body of a request a filled form may have sent, in any tab of the group", () => {
		const [first, second] = group();
		first.lock([1]);
		// Its form went to the other's window.
		second.hear(
			"Page.frameNavigated",
			{ frame: { id: "b", loaderId: "L" } },
			undefined,
		);
		first.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(
			second.told("Network.requestWillBeSent", {
				type: "Document",
				request: { url: "https://example.com/", postData: "x" },
			}),
		).toEqual({ type: "Document", request: { url: "https://example.com/" } });
		const body = (requestId: string) => () => {
			second.agentCommand("Network.getRequestPostData", { requestId });
		};
		expect(body("L")).toThrow(/本文は渡しません/u);
		expect(body("other")).not.toThrow();
		// One whose document was not heard come: which request it was is not known.
		const late = new DocumentGuard();
		late.made(aBrowserTabId(4), first);
		expect(() => {
			late.agentCommand("Network.getRequestPostData", { requestId: "other" });
		}).toThrow(/本文は渡しません/u);
	});

	it("says which tab stands in a fill's way, and to open the page in a tab of its own", () => {
		const said = touchedRefusal(
			{ what: "Runtime.evaluate", at: 0, tab: aBrowserTabId(7) },
			"fill-login",
			[],
		);
		expect(said).toContain("タブ 7");
		expect(said).toContain("tabs new <url>");
		expect(said).toContain("もう一度 fill-login");
	});

	it("says why a fill is refused and how the page becomes clean", () => {
		const said = touchedRefusal({ what: "Fetch.enable", at: 0 }, "fill-login", [
			"リクエストの横取り",
		]);
		expect(said).toContain("リクエストを横取りする設定をした");
		expect(said).toContain("ログイン情報を入力しません");
		expect(said).toContain("devhub --tell browser navigate");
		expect(said).toContain("リクエストの横取り");
	});

	it("says what could not be taken off", () => {
		expect(
			touchedRefusal(
				{ what: "CSS.addRule", at: 0 },
				"fill-secret",
				[],
				["足したヘッダー (だめ)"],
			),
		).toMatch(
			/スタイルを書き換えた.*外せなかったもの: 足したヘッダー \(だめ\)/u,
		);
	});
});

/** Named as a setter, they are about the debugger, the log or the speed, or take off what an Agent put there. */
const LEAVES_BY_NAME_ALONE = [
	"DOM.setInspectedNode",
	"DOM.setNodeStackTracesEnabled",
	"Debugger.removeBreakpoint",
	"Debugger.setAsyncCallStackDepth",
	"Debugger.setBlackboxExecutionContexts",
	"Debugger.setBlackboxPatterns",
	"Debugger.setBlackboxedRanges",
	"Debugger.setBreakpointsActive",
	"Debugger.setSkipAllPauses",
	"Network.clearAcceptedEncodingsOverride",
	"Network.clearBrowserCache",
	"Network.setAcceptedEncodings",
	"Network.setAttachDebugStack",
	"Network.setBypassServiceWorker",
	"Network.setCacheDisabled",
	"Network.setCookieControls",
	"Runtime.removeBinding",
	"Runtime.runIfWaitingForDebugger",
	"Runtime.setAsyncCallStackDepth",
	"Runtime.setCustomObjectFormatterEnabled",
	"Runtime.setMaxCallStackSizeToCapture",
];
