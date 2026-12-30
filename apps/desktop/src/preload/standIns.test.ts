/*
 * The Electron suites' hand-written stand-ins for the window's preload spell
 * the names the real one does. A member the real bridge gained and a stand-in
 * lacks makes the page throw where it calls it, and only under Electron, which
 * the light gate does not run. A member a test does not exercise is still
 * spelled in its stand-in, as a stub that says so.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exposed, fakeElectron, names, partOf } from "./exposed.testKit.js";

vi.mock("electron", () => fakeElectron());

afterEach(() => {
	exposed.clear();
	vi.resetModules();
});

async function real(): Promise<unknown> {
	exposed.clear();
	await import("./shell.js");
	expect(exposed.has("devhub")).toBe(true);
	return exposed.get("devhub");
}

/**
 * A stand-in is a sandboxed CommonJS preload with only `electron` to require;
 * `sendSync` answers what its test's main answers.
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

const STAND_INS = [
	{
		suite: "the Editor under Electron",
		// Literal paths, so `scripts/related-tests.mjs` sees both ends.
		standIn: "../../test/editor/preload.cjs",
		part: "editor",
		sendSync: () => ({}),
	},
	{
		suite: "the extension host's right area under Electron",
		standIn: "../../test/extensionHost/page-host-preload.cjs",
		part: "pageHost",
		sendSync: () => ({ channels: {} }),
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
			const realOwn = names(window_);
			expect(names(stand).filter((name) => !realOwn.includes(name))).toEqual(
				[],
			);
		});
});

/**
 * The suites that draw only a few of the window's members (the browsers' layer
 * and overlay, the focus rules).
 */
const PARTIAL_STAND_INS = [
	{
		suite: "the browser under Electron",
		standIn: "../../test/browser/preload.cjs",
		part: undefined,
		sendSync: () => ({}),
	},
	{
		suite: "the window's focus under Electron",
		standIn: "../../test/shellFocus/preload.cjs",
		part: undefined,
		sendSync: () => ({}),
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
