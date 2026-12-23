import { describe, expect, it } from "vitest";
import { DebuggerMux } from "./debuggerMux.js";
import { PolicyRefusal } from "./policy.js";
import { PROMPT_WORLD_NAME } from "../../ipc/tabPage.js";
import { DEVHUB_WORLD } from "./elementIdentity.js";
import { PAGE_METHODS } from "./pageMethods.js";
import { ELECTRON_WORLD, PageWorlds, WORLD_COMMANDS } from "./worlds.js";
import type { GuestPage } from "./guestCommands.js";
import { fakeOf } from "../../model/fake.testKit.js";

/** A page's own, for a mux whose test sends nothing that goes to it. */
const unusedPage = fakeOf<GuestPage>("GuestPage", {});

const FRAME = "F1";
const main = {
	id: 1,
	name: "",
	uniqueId: "u.main",
	auxData: { frameId: FRAME, isDefault: true, type: "default" },
};
const electronWorld = {
	id: 2,
	name: ELECTRON_WORLD,
	uniqueId: "u.electron",
	auxData: { frameId: FRAME, isDefault: false, type: "isolated" },
};
const worker = { id: 3, name: "", uniqueId: "u.worker" };

function heard(): PageWorlds {
	const worlds = new PageWorlds();
	for (const context of [main, electronWorld, worker]) {
		worlds.event("Runtime.executionContextCreated", { context }, "");
	}
	return worlds;
}

describe("the worlds an Agent may reach", () => {
	it("keeps the world the tab preload borrows Chromium's prompt from: not told, not reachable, not joinable by name", () => {
		const worlds = heard();
		const prompt = {
			id: 10,
			name: PROMPT_WORLD_NAME,
			uniqueId: "u.prompt",
			auxData: { frameId: FRAME, isDefault: false, type: "isolated" },
		};
		expect(
			worlds.event("Runtime.executionContextCreated", { context: prompt }, ""),
		).toBe("keep");
		expect(
			worlds.refuse("Runtime.evaluate", { expression: "1", contextId: 10 }, ""),
		).toMatch(/には使えない/u);
		expect(
			worlds.refuse(
				"Page.createIsolatedWorld",
				{ frameId: FRAME, worldName: PROMPT_WORLD_NAME },
				"",
			),
		).toMatch(/には使えない/u);
	});

	it("keeps DevHub's own world, where the person's comments are named, from every Agent: not told, not reachable, not joinable by name", () => {
		const worlds = heard();
		const devhub = {
			id: 9,
			name: DEVHUB_WORLD,
			uniqueId: "u.devhub",
			auxData: { frameId: FRAME, isDefault: false, type: "isolated" },
		};
		expect(
			worlds.event("Runtime.executionContextCreated", { context: devhub }, ""),
		).toBe("keep");
		expect(
			worlds.refuse("Runtime.evaluate", { expression: "1", contextId: 9 }, ""),
		).toMatch(/には使えない/u);
		expect(
			worlds.refuse(
				"Page.createIsolatedWorld",
				{ frameId: FRAME, worldName: DEVHUB_WORLD },
				"",
			),
		).toMatch(/には使えない/u);
		expect(
			worlds.refuse(
				"Page.addScriptToEvaluateOnNewDocument",
				{ source: "1", worldName: DEVHUB_WORLD },
				"",
			),
		).toMatch(/には使えない/u);
	});

	it("tells the page's main world and a worker's, and keeps Electron's isolated world", () => {
		const worlds = new PageWorlds();
		expect(
			worlds.event("Runtime.executionContextCreated", { context: main }, ""),
		).toBe("tell");
		expect(
			worlds.event(
				"Runtime.executionContextCreated",
				{ context: electronWorld },
				"",
			),
		).toBe("keep");
		expect(
			worlds.event("Runtime.executionContextCreated", { context: worker }, ""),
		).toBe("tell");
		expect(
			worlds.event(
				"Runtime.consoleAPICalled",
				{ executionContextId: 2, args: [] },
				"",
			),
		).toBe("keep");
		expect(
			worlds.event(
				"Runtime.exceptionThrown",
				{ exceptionDetails: { executionContextId: 2 } },
				"",
			),
		).toBe("keep");
		expect(
			worlds.event(
				"Runtime.executionContextDestroyed",
				{ executionContextId: 2 },
				"",
			),
		).toBe("keep");
	});

	it("refuses every way of naming Electron's world: context, unique id, object, call frame, binding, world name", () => {
		const worlds = heard();
		const refused: Array<[string, Record<string, unknown>]> = [
			["Runtime.evaluate", { expression: "1", contextId: 2 }],
			["Runtime.evaluate", { expression: "1", uniqueContextId: "u.electron" }],
			[
				"Runtime.callFunctionOn",
				{ functionDeclaration: "f", executionContextId: 2 },
			],
			["Runtime.compileScript", { expression: "1", executionContextId: 2 }],
			["Runtime.globalLexicalScopeNames", { executionContextId: 2 }],
			["DOM.resolveNode", { nodeId: 1, executionContextId: 2 }],
			["Runtime.getProperties", { objectId: "123.2.7" }],
			["Runtime.queryObjects", { prototypeObjectId: "123.2.7" }],
			["Runtime.awaitPromise", { promiseObjectId: "-9.2.1" }],
			[
				"Runtime.callFunctionOn",
				{
					functionDeclaration: "f",
					objectId: "1.1.1",
					arguments: [{ objectId: "1.2.4" }],
				},
			],
			[
				"Debugger.evaluateOnCallFrame",
				{ callFrameId: "55.2.0", expression: "1" },
			],
			["Debugger.setVariableValue", { callFrameId: "55.2.0", scopeNumber: 0 }],
			[
				"Runtime.addBinding",
				{ name: "b", executionContextName: ELECTRON_WORLD },
			],
			[
				"Page.createIsolatedWorld",
				{ frameId: FRAME, worldName: ELECTRON_WORLD },
			],
			[
				"Page.addScriptToEvaluateOnNewDocument",
				{ source: "1", worldName: ELECTRON_WORLD },
			],
			// A context never heard of is never guessed at.
			["Runtime.evaluate", { expression: "1", contextId: 99 }],
			["Runtime.getProperties", { objectId: "not-a-v8-id" }],
		];
		for (const [method, params] of refused) {
			expect(worlds.refuse(method, params, ""), method).toMatch(
				/には使えない/u,
			);
		}
	});

	it("lets the page's own world, a worker's and a world the Agent made through", () => {
		const worlds = heard();
		for (const [method, params] of [
			["Runtime.evaluate", { expression: "1" }],
			["Runtime.evaluate", { expression: "1", contextId: 1 }],
			["Runtime.evaluate", { expression: "1", uniqueContextId: "u.main" }],
			["Runtime.evaluate", { expression: "1", contextId: 3 }],
			[
				"Runtime.callFunctionOn",
				{ functionDeclaration: "f", objectId: "-4.1.9" },
			],
			[
				"Debugger.evaluateOnCallFrame",
				{ callFrameId: "55.1.0", expression: "1" },
			],
			["Runtime.addBinding", { name: "b" }],
			["HeapProfiler.getObjectByHeapObjectId", { objectId: "12345" }],
		] as const) {
			expect(worlds.refuse(method, params, ""), method).toBeUndefined();
		}
		expect(
			worlds.refuse(
				"Page.createIsolatedWorld",
				{ frameId: FRAME, worldName: "__playwright_utility_world__" },
				"",
			),
		).toBeUndefined();
		const made = {
			id: 4,
			name: "__playwright_utility_world__",
			uniqueId: "u.made",
			auxData: { frameId: FRAME, isDefault: false, type: "isolated" },
		};
		expect(
			worlds.event("Runtime.executionContextCreated", { context: made }, ""),
		).toBe("tell");
		expect(
			worlds.refuse("Runtime.evaluate", { expression: "1", contextId: 4 }, ""),
		).toBeUndefined();
		expect(
			worlds.refuse(
				"Runtime.addBinding",
				{ name: "b", executionContextName: "__playwright_utility_world__" },
				"",
			),
		).toBeUndefined();
	});

	it("takes a breakpoint's JavaScript only where the place is a script of the page's: its address of the web, or its id", () => {
		const worlds = heard();
		const parsed = (scriptId: string, url: string, context: typeof main) =>
			worlds.event(
				"Debugger.scriptParsed",
				{
					scriptId,
					url,
					executionContextId: context.id,
					executionContextAuxData: context.auxData,
				},
				"",
			);
		parsed("9", "node:electron/js2c/sandbox_bundle", electronWorld);
		parsed("10", "https://example.com/app.js", main);
		parsed("11", "named-by-itself.js", main);
		parsed("12", "https://example.com/both.js", electronWorld);
		parsed("13", "https://example.com/both.js", main);
		const byUrl = "Debugger.setBreakpointByUrl";
		const condition = "true";
		const refused = (method: string, params: Record<string, unknown>) =>
			worlds.refuse(method, params, "");
		for (const place of [
			{ urlRegex: ".*" },
			{ urlRegex: "^https://example\\.com/app\\.js$" },
			{ scriptHash: "0" },
			{ url: "" },
			{ url: "node:electron/js2c/other" },
			{ url: "named-by-itself.js" },
			{ url: "https://example.com/not-loaded.js" },
			{ url: ["https://example.com/app.js"] },
		])
			expect(
				refused(byUrl, { ...place, lineNumber: 0, condition }),
				JSON.stringify(place),
			).toMatch(/condition.*Debugger\.scriptParsed/u);
		expect(
			refused(byUrl, {
				url: "https://example.com/both.js",
				lineNumber: 0,
				condition,
			}),
		).toMatch(/には使えない/u);
		expect(
			refused("Debugger.setBreakpointOnFunctionCall", {
				objectId: "55.1.1",
				condition,
			}),
		).toMatch(/condition/u);
		expect(
			refused("Debugger.setBreakpoint", {
				location: { scriptId: "99", lineNumber: 0 },
				condition,
			}),
		).toMatch(/には使えない/u);
		// The page's own, and a place with no JavaScript: a pause is not told.
		for (const [method, params] of [
			[byUrl, { url: "https://example.com/app.js", lineNumber: 0, condition }],
			[
				"Debugger.setBreakpoint",
				{ location: { scriptId: "10", lineNumber: 0 }, condition },
			],
			[byUrl, { urlRegex: ".*", lineNumber: 0 }],
			["Debugger.setBreakpointOnFunctionCall", { objectId: "55.1.1" }],
		] as const)
			expect(refused(method, params), JSON.stringify(params)).toBeUndefined();
	});

	it("carries only the parameters that were read, and no code or context on a command that was not", () => {
		const worlds = heard();
		for (const [method, params, name] of [
			[
				"Runtime.evaluate",
				{ expression: "1", somethingNew: 1 },
				"somethingNew",
			],
			["Page.reload", { scriptToEvaluateOnLoad: "1" }, undefined],
			[
				"DOM.focus",
				{ nodeId: 1, uniqueContextId: "u.main" },
				"uniqueContextId",
			],
			["CSS.enable", { expression: "1" }, "expression"],
			[
				"Runtime.evaluate",
				{ expression: "$0", includeCommandLineAPI: true },
				"includeCommandLineAPI",
			],
			["Runtime.evaluate", { expression: "1", contextId: 1 }, undefined],
			[
				"Runtime.evaluate",
				{ expression: "1", includeCommandLineAPI: false },
				undefined,
			],
			["WebAudio.getRealtimeData", { contextId: "graph" }, undefined],
			["DOM.focus", { nodeId: 1 }, undefined],
		] as const) {
			const why = worlds.refuse(method, params, "");
			if (name === undefined) expect(why, method).toBeUndefined();
			else expect(why, method).toContain(`${method} の ${name} は使えない`);
		}
		// A context in a list, and an error's object, are judged as any other.
		expect(
			worlds.refuse(
				"Debugger.setBlackboxExecutionContexts",
				{ uniqueIds: ["u.main", "u.electron"] },
				"",
			),
		).toMatch(/には使えない/u);
		expect(
			worlds.refuse(
				"Runtime.getExceptionDetails",
				{ errorObjectId: "55.2.1" },
				"",
			),
		).toMatch(/には使えない/u);
	});

	it("has read every command of the domains that run code, and no other", () => {
		expect(
			[...PAGE_METHODS]
				.filter((method) =>
					/^(?:Runtime|Debugger|HeapProfiler)\./u.test(method),
				)
				.filter((method) => !Object.hasOwn(WORLD_COMMANDS, method)),
		).toEqual([]);
		expect(
			Object.keys(WORLD_COMMANDS).filter((method) => !PAGE_METHODS.has(method)),
		).toEqual([]);
	});

	it("keeps the scripts of Electron's world, refuses them by id and URL, and resumes a pause in one", () => {
		const worlds = heard();
		const preload = {
			scriptId: "9",
			url: "electron/js2c/sandbox_bundle",
			executionContextId: 2,
			executionContextAuxData: electronWorld.auxData,
		};
		expect(worlds.event("Debugger.scriptParsed", preload, "")).toBe("keep");
		expect(
			worlds.event(
				"Debugger.scriptParsed",
				{ scriptId: "10", url: "http://x/", executionContextId: 1 },
				"",
			),
		).toBe("tell");
		for (const [method, params] of [
			["Debugger.getScriptSource", { scriptId: "9" }],
			["Debugger.setScriptSource", { scriptId: "9", scriptSource: "x" }],
			[
				"Debugger.setBreakpoint",
				{ location: { scriptId: "9", lineNumber: 1 } },
			],
			[
				"Debugger.setBreakpointByUrl",
				{ url: "electron/js2c/sandbox_bundle", lineNumber: 1 },
			],
		] as const) {
			expect(worlds.refuse(method, params, ""), method).toMatch(
				/には使えない/u,
			);
		}
		expect(
			worlds.event(
				"Debugger.paused",
				{
					callFrames: [
						{
							callFrameId: "55.2.0",
							location: { scriptId: "9", lineNumber: 28 },
						},
					],
				},
				"",
			),
		).toBe("resume");
		expect(worlds.event("Debugger.resumed", {}, "")).toBe("keep");
		expect(
			worlds.event(
				"Debugger.paused",
				{
					callFrames: [
						{
							callFrameId: "55.1.0",
							location: { scriptId: "10", lineNumber: 1 },
						},
					],
				},
				"",
			),
		).toBe("tell");
		expect(worlds.event("Debugger.resumed", {}, "")).toBe("tell");
	});

	it("will not hand over an object of Electron's world found by its heap id", () => {
		const worlds = heard();
		expect(
			worlds.refuseAnswer(
				"HeapProfiler.getObjectByHeapObjectId",
				{ result: { type: "object", objectId: "7.2.3" } },
				"",
			)?.objectId,
		).toBe("7.2.3");
		expect(
			worlds.refuseAnswer(
				"HeapProfiler.getObjectByHeapObjectId",
				{ result: { type: "object", objectId: "7.1.3" } },
				"",
			),
		).toBeUndefined();
	});
});

describe("the mux, held to the page's worlds", () => {
	function target() {
		let raise: (method: string, params: Record<string, unknown>) => void = () =>
			undefined;
		const sent: Array<[string, unknown]> = [];
		const mux = new DebuggerMux(
			{
				debugger: {
					attach: () => undefined,
					detach: () => undefined,
					isAttached: () => true,
					sendCommand: async (method: string, params?: unknown) => {
						sent.push([method, params]);
						if (method === "Runtime.enable") {
							// Chromium tells the contexts before it answers.
							raise("Runtime.executionContextCreated", { context: main });
							raise("Runtime.executionContextCreated", {
								context: electronWorld,
							});
						}
						return {};
					},
					on: (event: string, listener: unknown) => {
						if (event === "message") {
							raise = (method, params) =>
								(
									listener as (
										e: unknown,
										m: string,
										p: Record<string, unknown>,
										s: string,
									) => void
								)(undefined, method, params, "");
						}
					},
				},
				isDestroyed: () => false,
			},
			unusedPage,
		);
		return {
			mux,
			sent,
			raise: (m: string, p: Record<string, unknown>) => raise(m, p),
		};
	}

	it("learns the contexts before judging a command that names one, and refuses Electron's", async () => {
		const { mux, sent } = target();
		const heard: string[] = [];
		const client = mux.open((method, params) =>
			heard.push(
				`${method} ${String((params["context"] as { name?: string } | undefined)?.name ?? "")}`,
			),
		);
		await expect(
			client.send("Runtime.evaluate", { expression: "1", contextId: 2 }),
		).rejects.toBeInstanceOf(PolicyRefusal);
		expect(sent.map(([method]) => method)).toEqual(["Runtime.enable"]);
		await client.send("Runtime.evaluate", { expression: "1", contextId: 1 });
		expect(sent.map(([method]) => method)).toEqual([
			"Runtime.enable",
			"Runtime.evaluate",
		]);
		expect(heard).toEqual(["Runtime.executionContextCreated "]);
	});

	it("resumes a pause in Electron's world itself, and no client hears it", async () => {
		const { mux, sent, raise } = target();
		const heard: string[] = [];
		const client = mux.open((method) => heard.push(method));
		await client.send("Runtime.enable");
		raise("Debugger.paused", {
			callFrames: [{ callFrameId: "1.2.0", location: { scriptId: "9" } }],
		});
		raise("Debugger.resumed", {});
		expect(heard).toEqual(["Runtime.executionContextCreated"]);
		expect(sent.map(([method]) => method)).toContain("Debugger.resume");
	});
});
