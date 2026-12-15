/*
 * The Electron suites' hand-written stand-ins for the window's preload
 * expose exactly what the real one does, for the part of the window they
 * draw.
 *
 * A suite that loads a real part of the window's document alone (the
 * Editor, a page host) with a stand-in preload (`test/editor/preload.cjs`,
 * `test/extensionHost/page-host-preload.cjs`) answers on its own main. A member
 * the real bridge gained and the stand-in lacks makes the page throw where
 * it calls it — only under Electron, which the light gate does not run
 * (`onEditorOpenInBrowser`, 7afe1d72). So the real bridge is the one fact:
 * the window's preload is run here against a fake `electron`, the object it
 * exposes is read, and each stand-in, run the same way, must expose the
 * same names for its part (`editor(instance)`, `pageHost(instance)`: nested
 * objects such as `frames` by their own names too), and of the window's
 * own members only ones the real bridge has. A member a test does not
 * exercise is still spelled in its stand-in, as a stub that says so.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "../ipc/contract.js";

/** What a preload hands `contextBridge.exposeInMainWorld`, by world key. */
const exposed = new Map<string, unknown>();

/** Enough of Electron's renderer side for a preload to run to its end. */
function fakeElectron(sendSync: () => unknown) {
	return {
		contextBridge: {
			exposeInMainWorld: (key: string, api: unknown) => {
				exposed.set(key, api);
			},
		},
		ipcRenderer: {
			on: () => undefined,
			removeListener: () => undefined,
			send: () => undefined,
			invoke: () => new Promise(() => undefined),
			sendSync,
		},
		webFrame: { getZoomFactor: () => 1, setZoomFactor: () => undefined },
		webUtils: { getPathForFile: () => "" },
	};
}

vi.mock("electron", () => fakeElectron(() => undefined));

afterEach(() => {
	exposed.clear();
	vi.resetModules();
});

/**
 * Every name a bridge spells: its own keys, and a nested plain object's
 * (`frames`) as `frames.register`. Functions are leaves.
 */
function names(api: unknown, prefix = ""): string[] {
	if (typeof api !== "object" || api === null) return [];
	return Object.entries(api)
		.flatMap(([key, value]) =>
			typeof value === "object" && value !== null && !Array.isArray(value)
				? names(value, `${prefix}${key}.`)
				: [`${prefix}${key}`],
		)
		.sort();
}

/** What a bridge's `part` member (`editor`, `pageHost`) answers for an instance. */
function partOf(api: unknown, part: string): unknown {
	const made = (api as Record<string, unknown>)[part];
	expect(typeof made, `the bridge has no ${part}(instance)`).toBe("function");
	return (made as (instance: number) => unknown)(1);
}

/** The window's preload, run: its bridge. */
async function real(): Promise<unknown> {
	exposed.clear();
	await import("./shell.js");
	expect(exposed.has("devhub")).toBe(true);
	return exposed.get("devhub");
}

/**
 * A stand-in (a sandboxed CommonJS preload with only `electron` to
 * require), run with `sendSync` answering what its test's main answers.
 */
function standIn(relative: string, sendSync: () => unknown): unknown {
	exposed.clear();
	const source = readFileSync(
		fileURLToPath(new URL(relative, import.meta.url)),
		"utf8",
	);
	const electron = fakeElectron(sendSync);
	const require = (name: string) => {
		if (name !== "electron")
			throw new Error(`a sandboxed preload cannot require ${name}`);
		return electron;
	};
	new Function("require", "window", "globalThis", source)(
		require,
		{ postMessage: () => undefined },
		{ postMessage: () => undefined },
	);
	expect(exposed.has("devhub")).toBe(true);
	return exposed.get("devhub");
}

/** Each Electron suite's stand-in, the part it draws, and its main's channel answer. */
const STAND_INS = [
	{
		suite: "the Editor under Electron",
		// Literal paths, so `scripts/related-tests.mjs` sees both ends.
		standIn: "../../test/editor/preload.cjs",
		part: "editor",
		sendSync: () => CHANNELS,
	},
	{
		suite: "the extension host's right area under Electron",
		standIn: "../../test/extensionHost/page-host-preload.cjs",
		part: "pageHost",
		sendSync: () => ({ channels: CHANNELS, portMessage: "test" }),
	},
] as const;

describe("a suite's stand-in preload is the window's bridge, name for name", () => {
	for (const one of STAND_INS)
		it(`${one.suite}: ${one.standIn} exposes what ./shell.ts's ${one.part}(instance) does`, async () => {
			const window_ = await real();
			const stand = standIn(one.standIn, one.sendSync);
			const realPart = names(partOf(window_, one.part));
			const standPart = names(partOf(stand, one.part));
			expect(realPart.length).toBeGreaterThan(5);
			expect({
				missing: realPart.filter((name) => !standPart.includes(name)),
				extra: standPart.filter((name) => !realPart.includes(name)),
			}).toEqual({ missing: [], extra: [] });
			// The window's own members it spells are the window's.
			const realOwn = names(window_);
			expect(names(stand).filter((name) => !realOwn.includes(name))).toEqual(
				[],
			);
		});
});

/**
 * Stand-ins for the suites that draw only a few of the window's members
 * (the browsers' layer and overlay, the focus rules): every name they
 * spell, the window's own and their part's, is the real bridge's.
 */
const PARTIAL_STAND_INS = [
	{
		suite: "the browser under Electron",
		standIn: "../../test/browser/preload.cjs",
		part: undefined,
		sendSync: () => CHANNELS,
	},
	{
		suite: "the window's focus under Electron",
		standIn: "../../test/shellFocus/preload.cjs",
		part: undefined,
		sendSync: () => undefined,
	},
] as const;

describe("a suite's partial stand-in spells only the window's bridge", () => {
	for (const one of PARTIAL_STAND_INS)
		it(`${one.suite}: ${one.standIn} spells only names ./shell.ts has`, async () => {
			const window_ = await real();
			const stand = standIn(one.standIn, one.sendSync);
			const realOwn = names(window_);
			const standOwn = names(stand);
			expect(standOwn.length).toBeGreaterThan(1);
			expect(standOwn.filter((name) => !realOwn.includes(name))).toEqual([]);
			if (one.part !== undefined) {
				const realPart = names(partOf(window_, one.part));
				const standPart = names(partOf(stand, one.part));
				expect(standPart.length).toBeGreaterThan(0);
				expect(standPart.filter((name) => !realPart.includes(name))).toEqual(
					[],
				);
			}
		});
});
