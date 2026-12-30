/**
 * `browser run`'s sandbox, against a made-up DevHub side. The run against a
 * real page (a sign-in, the switch, take-over) and the page as the script's
 * boundary are `test/browser`'s.
 */

import { aPageId } from "../../model/ids.testKit.js";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { LANGUAGE_GLOBALS } from "../../browserScript/language.js";
import { threadScriptPage } from "./scriptPage.testKit.js";
import { SCRIPT_MAX_TIMEOUT_MS } from "../../model/scriptLimits.js";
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
		tabs: () => [
			{ id: aPageId("tab1"), url: "https://example.test/", incognito: false },
		],
		current: () => aPageId("tab1"),
	};
}

const run = (source: string, given = port(), timeoutMs = 10_000) =>
	startScript(source, "/work/check.js", given, timeoutMs, threadScriptPage)
		.done;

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

	it("gives the script the language's own globals and its API, and nothing else", async () => {
		const outcome = await run(`return Object.getOwnPropertyNames(globalThis);`);
		expect(outcome.ok, outcome.message).toBe(true);
		const names = new Set(JSON.parse(outcome.value!) as string[]);
		expect(
			[...names].filter((name) => !LANGUAGE_GLOBALS.includes(name)).sort(),
		).toEqual(["browser", "console", "context", "page"]);
		// All of it: a name the language gains is added to the list.
		const own = runInNewContext(
			"Object.getOwnPropertyNames(globalThis)",
		) as string[];
		expect(
			own.filter((name) => name !== "console" && !names.has(name)),
		).toEqual([]);
	});

	it("reads what comes out of the page as the script's word", async () => {
		for (const said of [
			undefined,
			"done",
			{ kind: "call", id: "1", op: "title", args: "{}" },
			{ kind: "done", ok: false },
			{ kind: "other" },
		]) {
			const given = port();
			let closed = false;
			const outcome = await startScript(
				"return 1;",
				"x.js",
				given,
				5_000,
				() => ({
					run: (_start, hear) => hear(said),
					post: () => undefined,
					close: () => (closed = true),
				}),
			).done;
			expect(outcome.message).toMatch(/読めないものを送ったので止めた/u);
			expect(given.calls).toEqual([]);
			expect(closed).toBe(true);
		}
	});

	it("says where the script's text is wrong, before any page is made", async () => {
		const outcome = await startScript(
			`const a = 1;\nconst b = ;`,
			"/work/check.js",
			port(),
			5_000,
			() => {
				throw new Error("no page is made for it");
			},
		).done;
		expect(outcome.ok).toBe(false);
		expect(outcome.message).toBe("Unexpected token ';'");
		expect(outcome.stack).toContain("/work/check.js:2");
	});

	it("fails when a promise nobody waited for is rejected", async () => {
		const outcome = await run(
			`void page.locator("x").click(); await page.waitForTimeout(2000); return "went on";`,
			port((op) => {
				if (op === "locator") throw new Error("no element matches");
				return null;
			}),
		);
		expect(outcome).toMatchObject({
			ok: false,
			message: expect.stringContaining("no element matches") as string,
		});
	});

	it("says a member is not supported rather than leaving it undefined", async () => {
		const outcome = await run(`await page.keyboard.type("x");`);
		expect(outcome.ok).toBe(false);
		expect(outcome.message).toBe(
			`page.keyboard は DevHub のブラウザでは使えない (使えるものは docs/browser.md の "How Agents drive it: a script" にある)。`,
		);
		const locator = await run(
			`page.getByRole("button").dragTo(page.locator("b"));`,
		);
		expect(locator.message).toMatch(
			/^locator\.dragTo は DevHub のブラウザでは使えない/u,
		);
		const option = await run(`page.getByRole("tab", { selected: true });`);
		expect(option.message).toMatch(
			/^getByRole の selected は DevHub のブラウザでは使えない/u,
		);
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
		const spaced = await startScript(
			`throw new Error("boom");`,
			"/work/確認 1.js",
			port(),
			10_000,
			threadScriptPage,
		).done;
		expect(spaced.stack).toContain("/work/確認 1.js:1");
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
			tabs: () => [{ id: aPageId("tab1"), url, incognito: false }],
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
			page: "tab1",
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
		expect(outcome.message).toMatch(/400 ms を超えたので止めた/u);
		expect(Date.now() - started).toBeLessThan(5_000);
	});

	it("says how many of its first logs were dropped, however it ended", async () => {
		const logged = `for (let n = 1; n <= 1101; n += 1) console.log(n);`;
		for (const end of ["", `throw new Error("x");`]) {
			const { logs } = await run(logged + end);
			expect(logs.slice(0, 2)).toEqual([
				"(DevHub: ログが多いので、ここより前の 200 件は捨てた)",
				"201",
			]);
			expect(logs.at(-1)).toBe("1101");
		}
	});

	it("refuses a `timeout` that is no number, and waits no longer than the longest run", async () => {
		const given = port(() => "https://example.test/");
		for (const wait of [
			`page.waitForURL("https://other.test/", { timeout: "soon" })`,
			`page.waitForEvent("popup", { timeout: "soon" })`,
			`page.locator("p").waitFor({ timeout: "soon" })`,
		])
			expect(await run(`await ${wait};`, given)).toMatchObject({
				ok: false,
				message: expect.stringContaining(
					"timeout に渡された 'soon' は数ではない",
				) as string,
			});
		expect(given.calls).toEqual([]);
		await run(
			`await page.reload({ timeout: Infinity }); await page.reload({ timeout: "5000" });`,
			given,
		);
		expect(given.calls.map(([, args]) => args["timeout"])).toEqual([
			SCRIPT_MAX_TIMEOUT_MS,
			5000,
		]);
	});

	it("is stopped at once from outside, mid-wait", async () => {
		const handle = startScript(
			`await page.waitForTimeout(20000); return "finished";`,
			"x.js",
			port(),
			30_000,
			threadScriptPage,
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
