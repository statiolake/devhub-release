/** What an Agent may send a page: both of its roads, the CLI's and the CDP endpoint's, hold to it. */

import { isTestSupport } from "../../model/testSupport.testKit.js";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DebuggerMux, GateClosed, refuseOnParameters } from "./debuggerMux.js";
import type { GuestPage } from "./guestCommands.js";
import {
	navigationRefusal,
	pageMethodAllowed,
	PolicyRefusal,
} from "./policy.js";
import { fakeOf } from "../../model/fake.testKit.js";

vi.mock("../electron.js", () => ({ electron: {} }));

/** A page's own, for a mux whose test sends nothing that goes to it. */
const unusedPage = fakeOf<GuestPage>("GuestPage", {});

/** What a view refuses with, in these tests. */
const NOT_GRANTED = "not granted";

describe("what an Agent may send a page", () => {
	it("refuses everything that reaches past the page: the three attacks measured on DevHub's own UI", () => {
		// Listing DevHub's windows, attaching to one (and so evaluating in it),
		// and quitting DevHub: each worked through a page's own debugger.
		for (const method of [
			"Target.getTargets",
			"Target.attachToTarget",
			"Target.createTarget",
			"Target.setDiscoverTargets",
			"Target.exposeDevToolsProtocol",
			"Browser.close",
			"Browser.crash",
			"Browser.getWindowForTarget",
			"Storage.getCookies",
			"SystemInfo.getProcessInfo",
			"Tethering.bind",
			"Page.close",
			"Page.crash",
			"Nonsense",
			"",
		]) {
			expect(pageMethodAllowed(method), method).toBe(false);
		}
	});

	it("never lets Chromium bring a page to the front: it focuses the web contents, taking the person's keyboard", () => {
		// The CDP endpoint answers it as DevHub's tab in front; nothing sends it on.
		expect(pageMethodAllowed("Page.bringToFront")).toBe(false);
	});

	it("allows what acts inside the page, and the auto-attach that follows its own frames", () => {
		for (const method of [
			"Runtime.evaluate",
			"DOM.getContentQuads",
			"Input.dispatchMouseEvent",
			"Accessibility.getFullAXTree",
			"Page.navigate",
			"Page.captureScreenshot",
			"Network.enable",
			"Emulation.setFocusEmulationEnabled",
			"Target.setAutoAttach",
			"Target.getTargetInfo",
		]) {
			expect(pageMethodAllowed(method), method).toBe(true);
		}
	});

	it("refuses what nobody has read, and what was read and is the person's or this Mac's, saying what to do instead", () => {
		for (const method of [
			// Chromium's next ones, in a domain that acts inside the page.
			"Page.somethingNew",
			"DOM.somethingNew",
			// Names a file of this Mac, or gives it to the page.
			"DOM.getFileInfo",
			"DOM.setFileInputFiles",
			// The person's to answer, and their own hand on the page.
			"Page.setRPHRegistrationMode",
			"Page.setSPCTransactionMode",
			"Input.setIgnoreInputEvents",
			"Security.setOverrideCertificateErrors",
			// What outlives a document has one name each (`documentGuard.ts`).
			"Page.addScriptToEvaluateOnLoad",
			"Network.setRequestInterception",
		]) {
			expect(pageMethodAllowed(method), method).toBe(false);
			expect(new PolicyRefusal(method).message, method).toMatch(
				/は DevHub のブラウザでは使えない。.+/u,
			);
		}
		expect(
			new PolicyRefusal("Network.setRequestInterception").message,
		).toContain("Fetch.enable");
	});

	it("sends every command Playwright's own server sends a page, but those said why not", () => {
		const server = join(
			dirname(createRequire(import.meta.url).resolve("playwright-core")),
			"lib/server/chromium",
		);
		const sent = new Set<string>();
		for (const file of readdirSync(server))
			for (const [, method] of readFileSync(
				join(server, file),
				"utf8",
			).matchAll(/\bsend(?:MayFail)?\("([A-Z]\w+\.\w+)"/gu))
				if (
					method !== undefined &&
					!/^(?:Browser|Storage|Target|Tracing|Extensions)\./u.test(method)
				)
					sent.add(method);
		expect(sent.size).toBeGreaterThan(50);
		expect(
			[...sent].filter((method) => !pageMethodAllowed(method)).sort(),
		).toEqual([
			// DevHub answers these itself, or does the same another way.
			"DOM.setFileInputFiles",
			"Input.dispatchTouchEvent",
			"Page.bringToFront",
			"Page.close",
			"Page.setInterceptFileChooserDialog",
		]);
	});

	it("lets no road send a drag's files as an Agent named them", () => {
		const drag = (data: unknown) =>
			refuseOnParameters("Input.dispatchDragEvent", { type: "drop", data });
		expect(drag({ items: [], files: ["/home/user/a.txt"] })).toContain(
			"file-upload",
		);
		expect(drag({ items: [], files: [] })).toBeUndefined();
		expect(drag({ items: [] })).toBeUndefined();
	});

	it("loads a resource of the web only", () => {
		const load = (url: string) =>
			refuseOnParameters("Network.loadNetworkResource", { url });
		expect(load("https://example.com/a.map")).toBeUndefined();
		expect(load("file:///home/user/a.txt")).toMatch(/http\(s\)/u);
	});

	it("holds a navigation to the web", () => {
		expect(
			refuseOnParameters("Page.navigate", { url: "https://example.com" }),
		).toBeUndefined();
		for (const url of [
			"devhub:workspace",
			"file:///etc/passwd",
			"javascript:alert(1)",
			"devhub-app://shell/index.html",
			"chrome://settings",
		]) {
			expect(refuseOnParameters("Page.navigate", { url }), url).toMatch(
				/http\(s\)/,
			);
			// What to do instead: a local file served on localhost, never a
			// browser of the Agent's own.
			expect(refuseOnParameters("Page.navigate", { url }), url).toContain(
				"python3 -m http.server",
			);
		}
		expect(navigationRefusal("about:blank")).toBeUndefined();
	});

	it("asks where an Agent may go in the acts, not at a road's door", () => {
		// A road added later comes by one of the two and need not remember:
		// what each road is answered is `whatARoadMay.test.ts`'s.
		const here = import.meta.dirname;
		const asking = readdirSync(here).filter(
			(name) =>
				name.endsWith(".ts") &&
				!isTestSupport(name) &&
				/\bnavigationRefusal\(/u.test(readFileSync(join(here, name), "utf8")),
		);
		expect(asking.sort()).toEqual([
			"agentBrowser.ts", // a tab opened for an Agent
			"debuggerMux.ts", // a page's command
			"policy.ts", // where it is said
		]);
	});

	it("refuses through the one client every road uses, before Chromium hears of it", async () => {
		const sent: string[] = [];
		const mux = new DebuggerMux(
			{
				debugger: {
					attach: () => undefined,
					detach: () => undefined,
					isAttached: () => true,
					sendCommand: async (method: string) => {
						sent.push(method);
						return {};
					},
					on: () => undefined,
				},
				isDestroyed: () => false,
			},
			unusedPage,
		);
		const client = mux.open(() => undefined);
		await expect(
			client.send("Target.attachToTarget", { targetId: "x" }),
		).rejects.toBeInstanceOf(PolicyRefusal);
		await expect(client.send("Browser.close")).rejects.toBeInstanceOf(
			PolicyRefusal,
		);
		await client.send("Runtime.evaluate", { expression: "1" });
		expect(sent).toEqual(["Runtime.evaluate"]);
		// Switched off: a client in the middle of a sequence stops at its next command.
		let off = false;
		const gated = mux.open(() => undefined, {
			gate: () => (off ? NOT_GRANTED : undefined),
		});
		await gated.send("Runtime.evaluate", { expression: "1" });
		off = true;
		await expect(
			gated.send("Runtime.evaluate", { expression: "2" }),
		).rejects.toBeInstanceOf(GateClosed);
		expect(sent).toEqual(["Runtime.evaluate", "Runtime.evaluate"]);
	});

	it("holds an Agent's command until the cursor has arrived, and stops it if switched off meanwhile", async () => {
		const sent: string[] = [];
		const mux = new DebuggerMux(
			{
				debugger: {
					attach: () => undefined,
					detach: () => undefined,
					isAttached: () => true,
					sendCommand: async (method: string) => {
						sent.push(method);
						return {};
					},
					on: () => undefined,
				},
				isDestroyed: () => false,
			},
			unusedPage,
		);
		let arrive: () => void = () => undefined;
		const heard: string[] = [];
		mux.onAgentCommand((method) => {
			heard.push(method);
			return method === "Input.dispatchMouseEvent"
				? new Promise<void>((resolve) => (arrive = resolve))
				: undefined;
		});
		let off = false;
		const client = mux.open(() => undefined, {
			gate: () => (off ? NOT_GRANTED : undefined),
		});
		// A move: Chromium's own (a press is the page's, below).
		const press = client.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: 1,
			y: 2,
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(heard).toEqual(["Input.dispatchMouseEvent"]);
		expect(sent).toEqual([]);
		arrive();
		await press;
		expect(sent).toEqual(["Input.dispatchMouseEvent"]);
		// A read waits for nothing.
		await client.send("Runtime.evaluate", { expression: "1" });
		expect(sent.at(-1)).toBe("Runtime.evaluate");
		// Switched off while the cursor glides: the move never goes.
		const held = client.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: 3,
			y: 4,
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		off = true;
		arrive();
		await expect(held).rejects.toBeInstanceOf(GateClosed);
		expect(
			sent.filter((one) => one === "Input.dispatchMouseEvent"),
		).toHaveLength(1);
	});

	it("presses the page inside it, never as Chromium's press, which takes the person's keyboard; a touch is refused", async () => {
		let nothingThere = false;
		const sent: { method: string; params: Record<string, unknown> }[] = [];
		const mux = new DebuggerMux(
			{
				debugger: {
					attach: () => undefined,
					detach: () => undefined,
					isAttached: () => true,
					sendCommand: async (method: string, params?: unknown) => {
						sent.push({
							method,
							params: (params ?? {}) as Record<string, unknown>,
						});
						if (method === "Page.getLayoutMetrics")
							return {
								cssVisualViewport: {
									clientWidth: 800,
									clientHeight: 600,
									pageX: 0,
									pageY: 0,
									offsetX: 0,
									offsetY: 0,
								},
							};
						if (method === "Page.getFrameTree")
							return { frameTree: { frame: { id: "top" } } };
						if (method === "DOM.describeNode") return { node: {} };
						if (method === "DOM.getNodeForLocation") {
							if (nothingThere)
								throw new Error("No node found at given location");
							return { backendNodeId: 7, frameId: "top" };
						}
						if (method === "DOM.resolveNode")
							return { object: { objectId: `node-${String(sent.length)}` } };
						return {};
					},
					on: () => undefined,
				},
				isDestroyed: () => false,
			},
			unusedPage,
		);
		const client = mux.open(() => undefined);
		for (const type of ["mousePressed", "mouseMoved", "mouseReleased"])
			await client.send("Input.dispatchMouseEvent", {
				type,
				x: 10,
				y: 20,
				button: "left",
				clickCount: 1,
			});
		expect(sent.map((one) => one.method)).not.toContain(
			"Input.dispatchMouseEvent",
		);
		const presses = sent.filter(
			(one) => one.method === "Runtime.callFunctionOn",
		);
		expect(
			presses.map(
				(one) => (one.params["arguments"] as { value?: unknown }[])[0]?.value,
			),
		).toEqual(["down", "move", "up"]);
		expect(presses.every((one) => one.params["userGesture"] === true)).toBe(
			true,
		);
		// The release's click goes to what was pressed.
		expect(
			(presses[2]?.params["arguments"] as { objectId?: string }[])[7],
		).toEqual({ objectId: presses[0]?.params["objectId"] });
		// A release with nothing at its point lets go all the same.
		await client.send("Input.dispatchMouseEvent", {
			type: "mousePressed",
			x: 10,
			y: 20,
		});
		nothingThere = true;
		await client.send("Input.dispatchMouseEvent", {
			type: "mouseReleased",
			x: 10,
			y: 20,
		});
		nothingThere = false;
		// Nothing held: a move is Chromium's own again.
		await client.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: 1,
			y: 1,
		});
		expect(sent.at(-1)?.method).toBe("Input.dispatchMouseEvent");
		await expect(
			client.send("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x: 1, y: 1 }],
			}),
		).rejects.toThrow(
			/Input\.dispatchTouchEvent は DevHub のブラウザでは使えない。.*Input\.dispatchMouseEvent/u,
		);
		client.close();
	});

	it("turns focus emulation on with every attachment, whichever road attached it", async () => {
		const sent: { method: string; params: unknown }[] = [];
		let attached = false;
		const mux = new DebuggerMux(
			{
				debugger: {
					attach: () => {
						attached = true;
					},
					detach: () => {
						attached = false;
					},
					isAttached: () => attached,
					sendCommand: async (method: string, params?: unknown) => {
						sent.push({ method, params });
						return {};
					},
					on: () => undefined,
				},
				isDestroyed: () => false,
			},
			unusedPage,
		);
		const client = mux.open(() => undefined);
		await client.send("Runtime.evaluate", { expression: "1" });
		expect(sent[0]).toEqual({
			method: "Emulation.setFocusEmulationEnabled",
			params: { enabled: true },
		});
		// Chromium let go (a crash, DevTools): the next attachment has it again.
		attached = false;
		sent.length = 0;
		await client.send("Runtime.evaluate", { expression: "2" });
		const methods = sent.map((one) => one.method);
		expect(methods[0]).toBe("Emulation.setFocusEmulationEnabled");
		expect(
			methods.filter((one) => one === "Emulation.setFocusEmulationEnabled"),
		).toHaveLength(1);
		expect(methods).toContain("Runtime.evaluate");
		// The page's file chooser is held again with it.
		expect(
			sent.filter((one) => one.method === "Page.setInterceptFileChooserDialog"),
		).toEqual([
			{
				method: "Page.setInterceptFileChooserDialog",
				params: { enabled: true },
			},
		]);
	});

	it("refuses a command whose page closed as it was handled by one name, however Electron said it", async () => {
		const mux = new DebuggerMux(
			{
				debugger: {
					attach: () => undefined,
					detach: () => undefined,
					isAttached: () => true,
					sendCommand: async (method: string) => {
						if (method === "Runtime.evaluate")
							throw new Error("target closed while handling command");
						return {};
					},
					on: () => undefined,
				},
				isDestroyed: () => false,
			},
			unusedPage,
		);
		const client = mux.open(() => undefined);
		await expect(
			client.send("Runtime.evaluate", { expression: "1" }),
		).rejects.toThrow("タブのページは、応答する前に閉じた。");
	});

	it.each([
		["late", true],
		["while the first one's is on its way", false],
	])(
		"tells a client that enables Runtime %s the contexts the first one heard, and keeps Runtime on for the others",
		async (_when, answered) => {
			let raise: (
				method: string,
				params: Record<string, unknown>,
			) => void = () => undefined;
			const sent: string[] = [];
			const mux = new DebuggerMux(
				{
					debugger: {
						attach: () => undefined,
						detach: () => undefined,
						isAttached: () => true,
						sendCommand: async (method: string) => {
							sent.push(method);
							if (method === "Runtime.enable" && sent.length === 1) {
								raise("Runtime.executionContextCreated", {
									context: { id: 1 },
								});
								raise("Runtime.executionContextCreated", {
									context: { id: 2 },
								});
								raise("Runtime.executionContextDestroyed", {
									executionContextId: 2,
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
			const first: unknown[] = [];
			const cli = mux.open((method, params) => first.push([method, params]));
			const enabling = cli.send("Runtime.enable");
			if (answered) await enabling;
			const later: unknown[] = [];
			const playwright = mux.open((method, params) =>
				later.push([method, params]),
			);
			await playwright.send("Runtime.enable");
			expect(later).toEqual([
				["Runtime.executionContextCreated", { context: { id: 1 } }],
			]);
			expect(first).toHaveLength(3);
			await playwright.send("Runtime.disable");
			expect(sent).toEqual(["Runtime.enable", "Runtime.enable"]);
		},
	);
});
