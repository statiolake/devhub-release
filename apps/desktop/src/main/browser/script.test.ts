/**
 * `browser run`'s sandbox, against a made-up DevHub side: what a script
 * gets back, that nothing of Node is in reach, that a member DevHub does not
 * offer says so, that the waits are the script's own, and that the timeout
 * and a stop end a run mid-statement. The run against a real page — a
 * sign-in, the switch, take-over — is `test/browser`.
 */

import { describe, expect, it } from "vitest";
import { DocumentLoads, startScript, type ScriptPort } from "./script.js";

function port(
	answer: (op: string, args: Record<string, unknown>) => unknown = () => null,
): ScriptPort & { calls: [string, Record<string, unknown>][] } {
	const calls: [string, Record<string, unknown>][] = [];
	return {
		calls,
		call: async (op, args) => {
			calls.push([op, args]);
			if (op === "sleep") {
				await new Promise((done) => setTimeout(done, Number(args["ms"])));
				return null;
			}
			return answer(op, args);
		},
		tabs: () => [{ id: 1, url: "https://example.test/", incognito: false }],
		current: () => 1,
	};
}

const run = (source: string, given = port(), timeoutMs = 10_000) =>
	startScript(source, "/work/check.js", given, timeoutMs).done;

describe("browser run", () => {
	it("gives back what the script returns, and what it logged", async () => {
		const outcome = await run(
			`console.log("at", page.url()); console.warn({ n: 1 }); return { title: await page.title() };`,
			port((op) => (op === "title" ? "Example" : null)),
		);
		expect(outcome.ok).toBe(true);
		expect(JSON.parse(outcome.value!)).toEqual({ title: "Example" });
		expect(outcome.logs).toEqual([
			"at https://example.test/",
			'[warn] {"n":1}',
		]);
	});

	it("leaves nothing of Node in the script's reach", async () => {
		const outcome = await run(
			`const seen = {
				require: typeof require, process: typeof process, Buffer: typeof Buffer,
				setTimeout: typeof setTimeout, fetch: typeof fetch, module: typeof module,
				viaPage: page.constructor.constructor("return typeof process")(),
				viaLocator: page.locator("a").constructor.constructor("return typeof require")(),
				viaGlobal: Object.getPrototypeOf(globalThis).constructor.constructor("return typeof process")(),
			};
			try { await page.locator("x").click(); } catch (error) {
				seen.viaError = error.constructor.constructor("return typeof process")();
			}
			try { await import("node:fs"); seen.import = "imported"; } catch (error) { seen.import = "refused"; }
			return seen;`,
			port((op) => {
				if (op === "locator") throw new Error("no element matches");
				return null;
			}),
		);
		expect(outcome.ok, outcome.message).toBe(true);
		expect(JSON.parse(outcome.value!)).toEqual({
			require: "undefined",
			process: "undefined",
			Buffer: "undefined",
			setTimeout: "undefined",
			fetch: "undefined",
			module: "undefined",
			viaPage: "undefined",
			viaLocator: "undefined",
			viaGlobal: "undefined",
			viaError: "undefined",
			import: "refused",
		});
	});

	it("says a member is not supported rather than leaving it undefined", async () => {
		const outcome = await run(`await page.keyboard.type("x");`);
		expect(outcome.ok).toBe(false);
		expect(outcome.message).toBe(
			`page.keyboard is not supported in DevHub's browser (docs/browser.md, "How Agents drive it: a script", lists what is).`,
		);
		const locator = await run(
			`page.getByRole("button").dragTo(page.locator("b"));`,
		);
		expect(locator.message).toMatch(/^locator\.dragTo is not supported/u);
		// Awaiting a page is not a thenable's call.
		expect((await run(`const p = await page; return p === page;`)).value).toBe(
			"true",
		);
	});

	it("fails with the error and its line in the script", async () => {
		const outcome = await run(
			`const a = 1;\nconst b = 2;\nthrow new Error("boom " + (a + b));`,
		);
		expect(outcome.ok).toBe(false);
		expect(outcome.message).toBe("boom 3");
		expect(outcome.stack).toContain("/work/check.js:3");
	});

	it("sends a locator as its steps and waits only where the script waits", async () => {
		let url = "https://example.test/";
		const given = {
			...port((op, args) => {
				if (op === "url") return url;
				if (op === "locator" && args["action"] === "click") {
					url = "https://example.test/app";
					return null;
				}
				return null;
			}),
			tabs: () => [{ id: 1, url, incognito: false }],
		};
		const outcome = await run(
			`await page.getByRole("button", { name: "Sign in" }).click();
			await page.waitForURL("**/app", { timeout: 2000 });
			return page.url();`,
			given,
		);
		expect(outcome.ok, outcome.message).toBe(true);
		expect(JSON.parse(outcome.value!)).toBe("https://example.test/app");
		const [, click] = given.calls.find(([op]) => op === "locator")!;
		expect(click).toMatchObject({
			page: 1,
			action: "click",
			steps: [{ kind: "role", role: "button", name: "Sign in", exact: false }],
			description: "getByRole('button', { name: \"Sign in\" })",
		});
		// The click itself asked nothing of the page between it and the next call.
		expect(given.calls.map(([op]) => op)).toEqual(["locator", "url"]);
		const late = await run(
			`await page.waitForURL(/never/, { timeout: 300 });`,
			port((op) => (op === "url" ? "https://example.test/" : null)),
		);
		expect(late.message).toMatch(/^page\.waitForURL: Timeout 300ms exceeded/u);
	});

	it("stops a script that runs past its timeout, even one that never yields", async () => {
		const started = Date.now();
		const outcome = await run(`for (;;) {}`, port(), 400);
		expect(outcome.ok).toBe(false);
		expect(outcome.message).toMatch(/ran past its 400 ms/u);
		expect(Date.now() - started).toBeLessThan(5_000);
	});

	it("is stopped at once from outside, mid-wait", async () => {
		const handle = startScript(
			`await page.waitForTimeout(20000); return "finished";`,
			"x.js",
			port(),
			30_000,
		);
		setTimeout(() => handle.stop("stopped: switched off"), 100);
		const outcome = await handle.done;
		expect(outcome).toMatchObject({
			ok: false,
			message: "stopped: switched off",
		});
	});
});

describe("page.goto's wait", () => {
	const commit = (loaderId: string, parentId?: string) =>
		[
			"Page.frameNavigated",
			{
				frame: {
					id: parentId === undefined ? "main" : "child",
					loaderId,
					...(parentId === undefined ? {} : { parentId }),
				},
			},
		] as const;
	const load = ["Page.loadEventFired", { timestamp: 1 }] as const;

	it("is for the document the navigation made, not a load still finishing (a new tab's about:blank)", () => {
		const loads = new DocumentLoads("Page.loadEventFired");
		// about:blank committed before the wait began; its load comes after.
		loads.hear(...load, undefined);
		expect(loads.loaded("nav")).toBe(false);
		expect(loads.loaded(undefined)).toBe(false);
		loads.hear(...commit("blank-again"), undefined);
		loads.hear(...load, undefined);
		expect(loads.loaded("nav")).toBe(false);
		loads.hear(...commit("nav"), undefined);
		expect(loads.loaded("nav")).toBe(false);
		loads.hear(...load, undefined);
		expect(loads.loaded("nav")).toBe(true);
	});

	it("leaves out a frame's commits and another session's loads", () => {
		const loads = new DocumentLoads("Page.loadEventFired");
		loads.hear(...commit("nav"), undefined);
		loads.hear(...commit("frame", "main"), undefined);
		loads.hear(...load, "oopif-session");
		expect(loads.loaded("nav")).toBe(false);
		loads.hear(...commit("other"), "oopif-session");
		loads.hear(...load, undefined);
		expect(loads.loaded("nav")).toBe(true);
		expect(loads.loaded("other")).toBe(false);
	});

	it("for a reload, any document committed since it began", () => {
		const loads = new DocumentLoads("Page.domContentEventFired");
		loads.hear(...load, undefined);
		loads.hear(...commit("again"), undefined);
		loads.hear(...load, undefined);
		expect(loads.loaded(undefined)).toBe(false);
		loads.hear("Page.domContentEventFired", {}, undefined);
		expect(loads.loaded(undefined)).toBe(true);
	});
});
