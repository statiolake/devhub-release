/*
 * A browser tab's preload (`tabPage.ts`), run against a fake `electron`:
 * it hands the page's main world a `prompt` that calls Chromium's own,
 * borrowed from a world Electron never sets up, and gives the page nothing
 * else. That Chromium's `prompt` is whole in that world, and that its
 * dialog is DevHub's question, is held under Electron
 * (`test/browser/browser-under-electron.mjs`, "a page's dialogs").
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { PROMPT_WORLD_ID, PROMPT_WORLD_NAME } from "../ipc/tabPage.js";
import { wrong } from "../model/fake.testKit.js";

type Prompt = (message: string, defaultText: string) => string | null;

const calls: {
	isolated: { world: number; key: string; api: unknown }[];
	main: { func: (...args: unknown[]) => void; args: unknown[] }[];
	scripts: { world: number; code: string }[];
	worldInfo: { world: number; info: unknown }[];
	exposedInMain: string[];
} = { isolated: [], main: [], scripts: [], worldInfo: [], exposedInMain: [] };

vi.mock("electron", () => ({
	contextBridge: {
		exposeInIsolatedWorld: (world: number, key: string, api: unknown) => {
			calls.isolated.push({ world, key, api });
		},
		exposeInMainWorld: (key: string) => {
			calls.exposedInMain.push(key);
		},
		executeInMainWorld: (script: {
			func: (...args: unknown[]) => void;
			args: unknown[];
		}) => {
			calls.main.push(script);
		},
	},
	webFrame: {
		setIsolatedWorldInfo: (world: number, info: unknown) => {
			calls.worldInfo.push({ world, info });
		},
		executeJavaScriptInIsolatedWorld: (
			world: number,
			scripts: { code: string }[],
		) => {
			for (const { code } of scripts) calls.scripts.push({ world, code });
			return Promise.resolve();
		},
	},
}));

afterEach(() => {
	calls.isolated.length = 0;
	calls.main.length = 0;
	calls.scripts.length = 0;
	calls.worldInfo.length = 0;
	calls.exposedInMain.length = 0;
	vi.resetModules();
});

/** The preload, run: the handover it offers, and the page's `prompt` it makes. */
async function preload(): Promise<{
	give: (prompt: Prompt) => void;
	pagePrompt: (...args: unknown[]) => unknown;
}> {
	await import("./tabPage.js");
	expect(calls.isolated).toHaveLength(1);
	const [handover] = calls.isolated;
	const give = (handover?.api as { give: (prompt: Prompt) => void }).give;
	expect(calls.main).toHaveLength(1);
	const [script] = calls.main;
	// The function crosses into the page's world serialized: run it on a
	// window of its own, as the page's world would.
	const page: { prompt?: (...args: unknown[]) => unknown } = {};
	const run = new Function(
		"window",
		`return (${String(script?.func)})(...arguments[1]);`,
	) as (window: unknown, args: unknown[]) => void;
	run(page, script?.args ?? []);
	expect(typeof page.prompt).toBe("function");
	return {
		give,
		pagePrompt: page.prompt as (...args: unknown[]) => unknown,
	};
}

describe("a browser tab's preload", () => {
	it("borrows Chromium's prompt from a world of its own, named so the Agents are kept from it", async () => {
		await preload();
		expect(calls.worldInfo).toEqual([
			{ world: PROMPT_WORLD_ID, info: { name: PROMPT_WORLD_NAME } },
		]);
		expect(calls.isolated.map(({ world, key }) => [world, key])).toEqual([
			[PROMPT_WORLD_ID, "devhubPromptHandover"],
		]);
		expect(calls.scripts).toHaveLength(1);
		expect(calls.scripts[0]?.world).toBe(PROMPT_WORLD_ID);
		expect(calls.scripts[0]?.code).toContain("devhubPromptHandover.give(");
		expect(calls.scripts[0]?.code).toContain("window.prompt(");
		// Not Electron's world (999), nor the main world (0).
		expect(PROMPT_WORLD_ID).not.toBe(0);
		expect(PROMPT_WORLD_ID).not.toBe(999);
	});

	it("gives the page a prompt that asks Chromium's with two strings and answers a string or null", async () => {
		const { give, pagePrompt } = await preload();
		const chromium = vi.fn<Prompt>(() => "bob");
		give(chromium);
		expect(pagePrompt("Name?", "alice")).toBe("bob");
		expect(chromium).toHaveBeenLastCalledWith("Name?", "alice");
		// As WebIDL converts `DOMString message = ""`.
		pagePrompt();
		expect(chromium).toHaveBeenLastCalledWith("", "");
		pagePrompt(null, 3);
		expect(chromium).toHaveBeenLastCalledWith("null", "3");
		expect(() => pagePrompt(Symbol("x"))).toThrow(TypeError);
		chromium.mockReturnValue(null);
		expect(pagePrompt("Name?")).toBeNull();
		// Whatever comes back that is not a string is no answer.
		chromium.mockReturnValue(wrong({ not: "a string" }));
		expect(pagePrompt("Name?")).toBeNull();
	});

	it("keeps the first prompt handed over: a later handover changes nothing", async () => {
		const { give, pagePrompt } = await preload();
		give(() => "first");
		give(() => "second");
		expect(pagePrompt("?")).toBe("first");
	});

	it("says why, where the page looks, when Chromium's prompt never came", async () => {
		const { pagePrompt } = await preload();
		expect(() => pagePrompt("Name?")).toThrow(/DevHub's tab preload/u);
	});

	it("exposes nothing in the page's main world beside its prompt, and uses no IPC", async () => {
		await preload();
		expect(calls.exposedInMain).toEqual([]);
		const { readFileSync } = await import("node:fs");
		const { fileURLToPath } = await import("node:url");
		const source = readFileSync(
			fileURLToPath(new URL("./tabPage.ts", import.meta.url)),
			"utf8",
		);
		expect(source).not.toMatch(/ipcRenderer\s*[.,}]/u);
		expect(source).toMatch(
			/import \{ contextBridge, webFrame \} from "electron";/u,
		);
	});
});
