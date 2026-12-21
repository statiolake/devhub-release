/**
 * DevHub's browser, the parts that are rules rather than Chromium: what an
 * Agent may send a page (both roads hold to it), what the log keeps of what
 * it typed, who has the browser and what switching it off does, the CLI's
 * vocabulary (Playwright MCP's, verb by verb), the snapshot's format, the
 * WebSocket the CDP endpoint speaks, and the address the person types.
 *
 * What needs a real page — the three attacks on DevHub's own UI, a hidden
 * tab driven, Playwright over the endpoint — is `test/browser`.
 */

import {
	defaultGrants,
	type BrowserGrant,
	type ProgramGrant,
} from "../../model/browserAccess.js";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
/** What was handed to the system (`shell.openExternal`), in order. */
const handedOut = vi.hoisted((): string[] => []);
vi.mock("../electron.js", () => ({
	electron: {
		shell: {
			openExternal: (url: string) => {
				handedOut.push(url);
				return Promise.resolve();
			},
		},
	},
}));
import {
	AgentCursor,
	ARRIVAL_SLACK_MS,
	GLIDE_MAX_MS,
	GLIDE_MIN_MS,
	gestureOf,
	glideMs,
	toPane,
	type CursorTab,
	type Glide,
} from "./agentCursor.js";
import type { CursorState } from "../../ipc/contract.js";
import { AuditLog, KEEP_DAYS, typedLength } from "./audit.js";
import {
	BrowserHost,
	keptTabs,
	opensInTheBrowser,
	personUrl,
} from "./browserHost.js";
import {
	BROWSER_USAGE,
	browserReadsStdin,
	parseBrowserWords,
} from "./cliCommand.js";
import { BrowserControl, NotTheAgentsTurn } from "./control.js";
import { DebuggerMux, GateClosed, refuseOnParameters } from "./debuggerMux.js";
import {
	PLAYWRIGHT_TOOL,
	formatSnapshot,
	parseKey,
	refNode,
	type AxNode,
} from "./driver.js";
import { agentNavigable, pageMethodAllowed, PolicyRefusal } from "./policy.js";
import {
	chromiumUserAgent,
	downloadRefusal,
	downloadSite,
	pageNavigable,
	saveDownloads,
	uniquePath,
	type DownloadHooks,
} from "./session.js";
import { acceptKey, decodeFrame, encodeFrame } from "./websocket.js";
import { makeTempDir } from "../../model/testTemp.js";
import type { RegionInstance } from "../shell/regionInstances.js";
import type { GuestPage } from "./guestCommands.js";

/** A page's own, for a mux whose test sends nothing that goes to it. */
const unusedPage = new Proxy({} as GuestPage, {
	get: (_target, name) => () => {
		throw new Error(
			`the test sent nothing for the page's own, yet ${String(name)} was asked`,
		);
	},
});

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
			expect(agentNavigable(url), url).toBe(false);
		}
		expect(agentNavigable("about:blank")).toBe(true);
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

	it("presses the page inside it, never as Chromium's press, which takes the person's keyboard (#335); a touch is refused", async () => {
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
						if (method === "DOM.getNodeForLocation")
							return nothingThere ? {} : { backendNodeId: 7 };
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
			/Input\.dispatchTouchEvent は DevHub のブラウザのページでは使えない/u,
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
		// The page's file chooser is held again with it (#279).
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

	it("tells a client that enables Runtime late the contexts the first one heard, and keeps Runtime on for the others", async () => {
		let raise: (method: string, params: Record<string, unknown>) => void = () =>
			undefined;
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
							raise("Runtime.executionContextCreated", { context: { id: 1 } });
							raise("Runtime.executionContextCreated", { context: { id: 2 } });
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
		await cli.send("Runtime.enable");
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
	});
});

describe("the audit log", () => {
	it("keeps how long typed text was, never the text", () => {
		expect(typedLength("Input.insertText", { text: "hunter2" })).toBe(7);
		expect(
			typedLength("Runtime.evaluate", { expression: "x" }),
		).toBeUndefined();
		const path = join(makeTempDir("audit-"), "browser-audit.jsonl");
		const log = new AuditLog(path);
		log.record({
			agentId: "a",
			road: "cli",
			action: "type",
			target: "Password",
			textLength: 7,
			outcome: "ok",
		});
		log.record({
			agentId: "a",
			road: "cdp",
			action: "Input.insertText",
			textLength: 7,
			outcome: "ok",
		});
		log.flush();
		const written = readFileSync(path, "utf8");
		expect(written).not.toContain("hunter2");
		expect(
			written
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as { textLength: number })
				.map((one) => one.textLength),
		).toEqual([7, 7]);
	});

	it("folds a burst of reads into one line, and drops lines older than it keeps", () => {
		let now = 1_000_000;
		const path = join(makeTempDir("audit-"), "log.jsonl");
		writeFileSync(
			path,
			`${JSON.stringify({ at: now - (KEEP_DAYS + 1) * 86_400_000, agentId: "old" })}\n${JSON.stringify({ at: now - 1, agentId: "new" })}\n`,
		);
		const log = new AuditLog(path, () => now);
		expect(readFileSync(path, "utf8")).not.toContain('"old"');
		for (let index = 0; index < 5; index += 1) {
			now += 100;
			log.record({
				agentId: "a",
				road: "cdp",
				action: "Runtime.evaluate",
				outcome: "ok",
			});
		}
		log.record({
			agentId: "a",
			road: "cdp",
			action: "Input.dispatchMouseEvent",
			outcome: "ok",
		});
		const lines = log.lines("a");
		expect(lines.map((one) => [one.action, one.count])).toEqual([
			["reads", 5],
			["Input.dispatchMouseEvent", undefined],
		]);
	});
});

describe("who has the browser", () => {
	/** A browser's control, and Agent a1's view of it while `granted` says. */
	const control = (granted = true) => {
		const state = { granted };
		const shared = new BrowserControl(() => undefined);
		const agent = shared.forAgent("a1", () =>
			state.granted ? undefined : NOT_GRANTED,
		);
		return { shared, agent, state };
	};

	it("puts DevHub's browser first in --help for a look at a page (#326)", () => {
		expect(BROWSER_USAGE).toContain(
			"Web ページやローカルの開発サーバーを見る・撮るときは、このブラウザを使う。\n  Playwright や puppeteer を入れたり、ブラウザのスクリプトを書いたりしない。",
		);
		expect(BROWSER_USAGE).toContain("    browser wait-for --load\n");
		expect(BROWSER_USAGE).toContain("自分のブラウザを代わりに使わない");
	});

	it("refuses an Agent without a grant, by its own view, until it has one", async () => {
		const { agent: off, state } = control(false);
		expect(off.state().off).toBe(true);
		await expect(off.act("click", async () => "done")).rejects.toThrow(
			NOT_GRANTED,
		);
		await expect(
			off.held("Runtime.evaluate", async () => "done"),
		).rejects.toThrow(NOT_GRANTED);
		expect(() => off.ask("2FA")).toThrow(NotTheAgentsTurn);
		state.granted = true;
		await expect(off.act("click", async () => "done")).resolves.toBe("done");
	});

	it("is each Agent's own: one without a grant is refused while another acts", async () => {
		const shared = new BrowserControl(() => undefined);
		const one = shared.forAgent("a1", () => undefined);
		const two = shared.forAgent("a2", () => NOT_GRANTED);
		await expect(one.act("click", async () => "ok")).resolves.toBe("ok");
		await expect(two.act("click", async () => "ok")).rejects.toThrow(
			NOT_GRANTED,
		);
	});

	it("is the person's only at the take-over, never by an act under way, and refuses the CLI until handed back", async () => {
		const { shared, agent: browser } = control();
		let release!: () => void;
		const running = browser.act(
			"click",
			() => new Promise<void>((done) => (release = done)),
		);
		expect(browser.state().holder).toBe("agent");
		expect(browser.state().lastAction).toBe("click");
		shared.takeOver();
		release();
		await running;
		expect(browser.state().holder).toBe("person");
		await expect(browser.act("type", async () => undefined)).rejects.toThrow(
			/took over/,
		);
		shared.handBack();
		await expect(browser.act("type", async () => "ok")).resolves.toBe("ok");
	});

	it("holds a CDP command while the person has it, and runs it when they hand back", async () => {
		const { shared, agent: browser } = control();
		shared.takeOver();
		let ran = false;
		const held = browser.held("Input.dispatchMouseEvent", async () => {
			ran = true;
		});
		await Promise.resolve();
		expect(ran).toBe(false);
		shared.handBack();
		await held;
		expect(ran).toBe(true);
	});

	it("answers an ask with the hand-back, the person's words, or the Agent's grant going", async () => {
		const { shared, agent: browser, state } = control();
		const handed = browser.ask("Enter the code");
		expect(browser.state()).toMatchObject({
			holder: "person",
			ask: { text: "Enter the code", agentId: "a1" },
		});
		shared.handBack();
		await expect(handed).resolves.toEqual({ kind: "handed-back" });
		const declined = browser.ask("Solve the captcha");
		shared.decline("it keeps failing");
		await expect(declined).resolves.toEqual({
			kind: "declined",
			words: "it keeps failing",
		});
		const cut = browser.ask("Enter the code");
		state.granted = false;
		shared.switchOff("a1");
		await expect(cut).resolves.toEqual({ kind: "switched-off" });
		expect(browser.state()).toMatchObject({ off: true, holder: "agent" });
	});

	it("switching one Agent off leaves another's ask and the person's take-over alone", async () => {
		const shared = new BrowserControl(() => undefined);
		const other = shared.forAgent("a2", () => undefined);
		const asked = other.ask("Enter the code");
		let settled = false;
		void asked.then(() => (settled = true));
		shared.switchOff("a1");
		await Promise.resolve();
		expect(settled).toBe(false);
		expect(shared.state().holder).toBe("person");
		shared.handBack();
		await expect(asked).resolves.toEqual({ kind: "handed-back" });
	});

	it("knows which Agent asks, and declines only that ask by name and time (a browser_handover's answer)", async () => {
		const userData = makeTempDir("devhub-browser-host-");
		const host = hostFor(userData, { agents: { a1: "w1", a2: "w1" } });
		host.setGrant("a1", "private", true);
		const browser = fakeBrowser(host, "w1");
		expect(host.askOf("a1")).toBeUndefined();
		const asked = browser.ask("Sign in to the console", "a1");
		const ask = host.askOf("a1");
		expect(ask).toMatchObject({
			text: "Sign in to the console",
			workspaceId: "w1",
			url: "",
		});
		// Another Agent of the Workspace is not the one waiting.
		expect(host.askOf("a2")).toBeUndefined();
		// An older ask's decline reaches nothing; the one asked is declined.
		expect(host.declineAsk("a1", ask!.since - 1, "no")).toBe(false);
		expect(host.declineAsk("a2", ask!.since, "no")).toBe(false);
		expect(host.declineAsk("a1", ask!.since, "not now")).toBe(true);
		await expect(asked).resolves.toEqual({
			kind: "declined",
			words: "not now",
		});
		expect(host.askOf("a1")).toBeUndefined();
		expect(browser.state().holder).toBe("agent");
	});

	it("withdraws an ask whose asking command went away (interrupted, killed): the question goes, the browser stays the person's", async () => {
		const userData = makeTempDir("devhub-browser-host-");
		const host = hostFor(userData);
		host.setGrant("a1", "private", true);
		const browser = fakeBrowser(host, "w1");
		const gone = new AbortController();
		const asked = host.run(
			"a1",
			{ verb: "ask", text: "Sign in" },
			{ local: true, cwd: "/", gone: gone.signal },
		);
		await Promise.resolve();
		expect(host.askOf("a1")).toMatchObject({ text: "Sign in" });
		gone.abort();
		await expect(asked).rejects.toThrow(/頼みは取り下げた/u);
		expect(host.askOf("a1")).toBeUndefined();
		expect(browser.state().ask).toBeUndefined();
		// The person may be in the middle of it: they keep the browser.
		expect(browser.state().holder).toBe("person");
		expect(host.chrome("w1").ask).toBeUndefined();
	});

	it("withdraws an ask whose Agent went (closed, stopped)", async () => {
		const userData = makeTempDir("devhub-browser-host-");
		const host = hostFor(userData);
		host.setGrant("a1", "private", true);
		const browser = fakeBrowser(host, "w1");
		const asked = host.run(
			"a1",
			{ verb: "ask", text: "Solve the captcha" },
			{ local: true, cwd: "/" },
		);
		await Promise.resolve();
		expect(host.askOf("a1")).toBeDefined();
		host.agentGone("a1");
		await expect(asked).rejects.toThrow(/頼みは取り下げた/u);
		expect(host.askOf("a1")).toBeUndefined();
		expect(browser.state().ask).toBeUndefined();
	});

	it("refuses a held command when its Agent is switched off, rather than running it later", async () => {
		const { shared, agent: browser, state } = control();
		shared.takeOver();
		const held = browser.held("Page.navigate", async () => "ran");
		state.granted = false;
		shared.switchOff("a1");
		await expect(held).rejects.toThrow(NOT_GRANTED);
	});
});

describe("the CLI: Playwright MCP's tools, as verbs", () => {
	it("maps each verb to the tool it is", () => {
		expect(PLAYWRIGHT_TOOL).toMatchObject({
			navigate: "browser_navigate",
			snapshot: "browser_snapshot",
			click: "browser_click",
			type: "browser_type",
			"press-key": "browser_press_key",
			"wait-for": "browser_wait_for",
			tabs: "browser_tabs",
			"take-screenshot": "browser_take_screenshot",
			evaluate: "browser_evaluate",
		});
	});

	it("reads each verb's arguments as the tool names them", () => {
		expect(parseBrowserWords(["navigate", "https://example.com"])).toEqual({
			verb: "navigate",
			url: "https://example.com",
		});
		expect(
			parseBrowserWords([
				"click",
				"--ref",
				"e6",
				"--element",
				"Sign in",
				"--double",
				"--button",
				"right",
				"--modifiers",
				"Shift,Alt",
				"--tab",
				"1",
			]),
		).toEqual({
			verb: "click",
			ref: "e6",
			element: "Sign in",
			double: true,
			button: "right",
			modifiers: ["Shift", "Alt"],
			tab: 1,
		});
		expect(
			parseBrowserWords(
				["type", "--ref", "e5", "--text", "-", "--submit"],
				"s3cret",
			),
		).toEqual({
			verb: "type",
			ref: "e5",
			text: "s3cret",
			submit: true,
			slowly: false,
		});
		expect(
			parseBrowserWords([
				"select-option",
				"--ref",
				"e7",
				"--value",
				"a",
				"--value",
				"b",
			]),
		).toMatchObject({ values: ["a", "b"] });
		expect(
			parseBrowserWords(["wait-for", "--text", "Welcome", "--time", "1.5"]),
		).toEqual({
			verb: "wait-for",
			text: "Welcome",
			time: 1.5,
			load: false,
			handedBack: false,
		});
		// Until the page has loaded: what a screenshot after a navigate waits on.
		expect(parseBrowserWords(["wait-for", "--load"])).toEqual({
			verb: "wait-for",
			load: true,
			handedBack: false,
		});
		expect(
			parseBrowserWords(["tabs", "new", "https://x.test", "--incognito"]),
		).toEqual({
			verb: "tabs",
			action: "new",
			url: "https://x.test",
			incognito: true,
			background: false,
		});
		expect(parseBrowserWords(["tabs", "select", "2"])).toMatchObject({
			action: "select",
			index: 2,
		});
		expect(parseBrowserWords(["tabs"])).toMatchObject({ action: "list" });
		expect(
			parseBrowserWords(["take-screenshot", "--full-page", "--type", "jpeg"]),
		).toEqual({ verb: "take-screenshot", type: "jpeg", fullPage: true });
		expect(
			parseBrowserWords([
				"fill-form",
				"--fields",
				JSON.stringify([
					{ name: "Email", type: "textbox", ref: "e4", value: "a@b.c" },
				]),
			]),
		).toMatchObject({
			fields: [{ name: "Email", type: "textbox", ref: "e4", value: "a@b.c" }],
		});
		expect(
			parseBrowserWords(["handle-dialog", "--accept", "--prompt-text", "yes"]),
		).toEqual({ verb: "handle-dialog", accept: true, promptText: "yes" });
		expect(parseBrowserWords(["ask", "Enter", "the", "code"])).toEqual({
			verb: "ask",
			text: "Enter the code",
		});
		// A script: by stdin, or by its file's text read where the command ran.
		expect(parseBrowserWords(["run", "-"], "return 1;")).toEqual({
			verb: "run",
			filename: "stdin",
			source: "return 1;",
			timeoutMs: 60_000,
		});
		expect(
			parseBrowserWords(["run", "/w/a.js", "--timeout", "5000"], undefined, {
				"/w/a.js": "return 2;",
			}),
		).toEqual({
			verb: "run",
			filename: "/w/a.js",
			source: "return 2;",
			timeoutMs: 5000,
		});
		expect(browserReadsStdin(["run", "-"])).toBe(true);
		expect(browserReadsStdin(["run", "a.js"])).toBe(false);
	});

	it("refuses what is not a verb or an argument of one", () => {
		for (const words of [
			["bogus"],
			[],
			["click"],
			["click", "--ref", "button1"],
			["click", "--ref", "e1", "--button", "back"],
			["type", "--ref", "e1"],
			["wait-for"],
			["tabs", "open"],
			["tabs", "select"],
			["handle-dialog"],
			["fill-form", "--fields", "not json"],
			["navigate"],
			["snapshot", "extra"],
			["run"],
			["run", "a.js", "b.js"],
			["run", "a.js", "--timeout", "soon"],
			["run", "a.js", "--timeout", "0"],
			["run", "a.js", "--timeout", "600001"],
		]) {
			expect(() => parseBrowserWords(words), JSON.stringify(words)).toThrow();
		}
	});

	it("reads the login verbs: the Agent names a user id, never a value", () => {
		expect(parseBrowserWords(["logins"])).toEqual({ verb: "logins" });
		expect(parseBrowserWords(["fill-login"])).toEqual({
			verb: "fill-login",
			otp: false,
		});
		expect(
			parseBrowserWords([
				"fill-login",
				"--user",
				"alice@example.test",
				"--username-ref",
				"e3",
				"--password-ref",
				"e5",
			]),
		).toEqual({
			verb: "fill-login",
			user: "alice@example.test",
			usernameRef: "e3",
			passwordRef: "e5",
			otp: false,
		});
		expect(parseBrowserWords(["fill-login", "--otp"])).toEqual({
			verb: "fill-login",
			otp: true,
		});
		expect(
			parseBrowserWords([
				"fill-secret",
				"--ref",
				"e7",
				"devhub://local/staging-pin",
			]),
		).toEqual({
			verb: "fill-secret",
			ref: "e7",
			reference: "devhub://local/staging-pin",
		});
		for (const words of [
			["logins", "extra"],
			["fill-login", "--otp", "--user", "alice"],
			["fill-login", "--user", " "],
			["fill-login", "--password-ref", "password"],
			["fill-login", "hunter"],
			["fill-secret", "--ref", "e7"],
			["fill-secret", "devhub://local/staging-pin"],
		])
			expect(() => parseBrowserWords(words), JSON.stringify(words)).toThrow();
		expect(browserReadsStdin(["fill-login", "--user", "-"])).toBe(false);
	});

	it("reads stdin only where a - stands for text", () => {
		expect(browserReadsStdin(["type", "--ref", "e1", "--text", "-"])).toBe(
			true,
		);
		expect(browserReadsStdin(["evaluate", "--function", "-"])).toBe(true);
		expect(browserReadsStdin(["ask", "-"])).toBe(true);
		expect(browserReadsStdin(["navigate", "-"])).toBe(false);
		expect(browserReadsStdin(["type", "--ref", "e1", "--text", "a-b"])).toBe(
			false,
		);
	});

	it("names keys as Playwright does", () => {
		expect(parseKey("Enter")).toMatchObject({
			key: { key: "Enter" },
			modifiers: 0,
		});
		expect(parseKey("Control+a")).toMatchObject({
			key: { key: "a", code: "KeyA" },
			modifiers: 2,
		});
		expect(parseKey("Shift+ArrowLeft")).toMatchObject({
			key: { key: "ArrowLeft" },
			modifiers: 8,
		});
		// Punctuation is typed as its text: its char code is another key's.
		expect(parseKey(".")).toMatchObject({
			key: { key: ".", keyCode: 0, text: "." },
		});
		expect(() => parseKey("Hyper+a")).toThrow(/は修飾キーではありません/u);
		expect(() => parseKey("Enterr")).toThrow(/はキーではありません/);
	});

	it("takes refs as Chromium's own node ids, the same in every snapshot", () => {
		expect(refNode("e123")).toBe(123);
		expect(() => refNode("123")).toThrow(/e123/);
	});
});

describe("the snapshot", () => {
	const node = (
		nodeId: string,
		role: string,
		name: string,
		childIds: string[] = [],
		extra: Partial<AxNode> = {},
	): AxNode => ({
		nodeId,
		role: { value: role },
		name: { value: name },
		childIds,
		...extra,
	});

	it("is Playwright's aria snapshot, a ref on each element", () => {
		const nodes: AxNode[] = [
			node("1", "RootWebArea", "Sign in", ["2", "3", "6"]),
			node("2", "heading", "Sign in", ["2t"], {
				backendDOMNodeId: 12,
				properties: [{ name: "level", value: { value: 1 } }],
			}),
			node("2t", "StaticText", "Sign in"),
			node("3", "generic", "", ["4", "5"], { backendDOMNodeId: 13 }),
			node("4", "textbox", "User", [], {
				backendDOMNodeId: 14,
				value: { value: "alice" },
			}),
			node("5", "button", "Sign in", ["5t"], {
				backendDOMNodeId: 15,
				properties: [{ name: "disabled", value: { value: true } }],
			}),
			node("5t", "StaticText", "Sign in"),
			node("6", "link", "Help", [], { backendDOMNodeId: 16 }),
		];
		expect(formatSnapshot(nodes, new Map([[16, "/help"]]))).toBe(
			[
				'- heading "Sign in" [level=1] [ref=e12]',
				"- generic [ref=e13]:",
				'  - textbox "User" [ref=e14]: "alice"',
				'  - button "Sign in" [disabled] [ref=e15]',
				'- link "Help" [ref=e16]:',
				"  - /url: /help",
			].join("\n"),
		);
	});

	it("leaves out what is ignored and structure with nothing of its own", () => {
		const nodes: AxNode[] = [
			node("1", "RootWebArea", "", ["2", "3"]),
			node("2", "generic", "", ["4"]),
			node("3", "none", "", [], { ignored: true }),
			node("4", "StaticText", "Welcome alice"),
		];
		expect(formatSnapshot(nodes)).toBe('- text: "Welcome alice"');
	});
});

describe("the WebSocket the CDP endpoint speaks", () => {
	it("answers the handshake as RFC 6455 says", () => {
		expect(acceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe(
			"s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
		);
	});

	it("reads a masked client frame of any length, and waits for the rest of one", () => {
		for (const length of [5, 300, 70_000]) {
			const payload = Buffer.from("x".repeat(length));
			const mask = Buffer.from([1, 2, 3, 4]);
			const masked = Buffer.from(
				payload.map((byte, index) => byte ^ mask[index % 4]!),
			);
			const header =
				length < 126
					? Buffer.from([0x81, 0x80 | length])
					: length < 65_536
						? Buffer.concat([
								Buffer.from([0x81, 0x80 | 126]),
								Buffer.from([length >> 8, length & 255]),
							])
						: (() => {
								const big = Buffer.alloc(10);
								big[0] = 0x81;
								big[1] = 0x80 | 127;
								big.writeBigUInt64BE(BigInt(length), 2);
								return big;
							})();
			const frame = Buffer.concat([header, mask, masked]);
			expect(decodeFrame(frame.subarray(0, frame.length - 1))).toBeUndefined();
			const decoded = decodeFrame(frame);
			expect(decoded).toMatchObject({
				fin: true,
				opcode: 1,
				size: frame.length,
			});
			expect((decoded as { payload: Buffer }).payload.equals(payload)).toBe(
				true,
			);
		}
	});

	it("writes server frames unmasked, with the length in the form it needs", () => {
		expect(encodeFrame(1, Buffer.from("hi"))).toEqual(
			Buffer.from([0x81, 2, 104, 105]),
		);
		expect(encodeFrame(1, Buffer.alloc(300)).subarray(0, 4)).toEqual(
			Buffer.from([0x81, 126, 1, 44]),
		);
		expect(encodeFrame(1, Buffer.alloc(70_000))[1]).toBe(127);
	});
});

describe("the profile and the address", () => {
	it("goes to the web, asks before leaving for another app, and never follows devhub:", () => {
		expect(pageNavigable("https://example.com")).toBe("go");
		expect(pageNavigable("about:blank")).toBe("go");
		expect(pageNavigable("mailto:a@b.c")).toBe("external");
		expect(pageNavigable("zoommtg://join")).toBe("external");
		expect(pageNavigable("devhub:workspace/x")).toBe("never");
		expect(pageNavigable("file:///etc")).toBe("never");
		expect(pageNavigable("javascript:alert(1)")).toBe("never");
	});

	it("reads what the person typed as an address, with no search engine to send words to", () => {
		expect(personUrl("example.com/a")).toBe("https://example.com/a");
		expect(personUrl("localhost:3000")).toBe("http://localhost:3000");
		expect(personUrl("https://x.test")).toBe("https://x.test");
		expect(personUrl("how to sign in")).toBeUndefined();
		expect(personUrl("  ")).toBeUndefined();
	});

	it("says Chromium, not Electron, and never overwrites a download", () => {
		expect(
			chromiumUserAgent(
				"Mozilla/5.0 (Macintosh) Chrome/152.0 Electron/44.12.2 Safari/537.36",
			),
		).toBe("Mozilla/5.0 (Macintosh) Chrome/152.0 Safari/537.36");
		const directory = makeTempDir("dl-");
		writeFileSync(join(directory, "report.pdf"), "");
		expect(uniquePath(directory, "report.pdf")).toBe(
			join(directory, "report (2).pdf"),
		);
		expect(uniquePath(directory, "../../escape.txt")).toBe(
			join(directory, "escape.txt"),
		);
	});

	it("asks about a download by the page's site, the file's own only when the page is on none", () => {
		expect(
			downloadSite(
				"https://example.com/releases",
				"https://cdn.example.net/app.zip",
			),
		).toBe("https://example.com");
		expect(downloadSite("about:blank", "https://cdn.example.net/app.zip")).toBe(
			"https://cdn.example.net",
		);
		expect(
			downloadSite("about:blank", "blob:https://example.com/0f1e"),
		).toBeUndefined();
		expect(downloadRefusal("https://example.com:8443")).toBe(
			"マスターが example.com:8443 からのダウンロードを許可しなかった",
		);
		expect(downloadRefusal(undefined)).toBe(
			"マスターがこのダウンロードを許可しなかった",
		);
	});
});

describe("a download, allowed by the person first", () => {
	function downloadOf(allow: DownloadHooks["allow"]) {
		const folder = makeTempDir("dl-");
		let handler!: (event: unknown, item: unknown, contents: unknown) => void;
		const session = {
			on: (_name: string, listener: typeof handler) => {
				handler = listener;
			},
		} as unknown as Electron.Session;
		const item = {
			getFilename: () => "report.pdf",
			getURL: () => "https://cdn.example.net/report.pdf",
			setSavePath: vi.fn(),
			pause: vi.fn(),
			resume: vi.fn(),
			cancel: vi.fn(),
			once: (_name: string, listener: typeof ended) => {
				ended = listener;
			},
		};
		let ended: (event: unknown, state: string) => void = () => undefined;
		const answered = vi.fn();
		const started = vi.fn((..._args: unknown[]) => answered);
		saveDownloads(session, {
			folder: () => folder,
			allow,
			started,
		});
		handler(undefined, item, { getURL: () => "https://example.com/docs" });
		return {
			folder,
			item,
			started,
			answered,
			end: (state: string) => {
				ended(undefined, state);
			},
		};
	}

	it("goes on at once for a site allowed for good, its path set before anything else", () => {
		const { folder, item, started } = downloadOf(() => true);
		expect(item.setSavePath).toHaveBeenCalledWith(join(folder, "report.pdf"));
		expect(item.pause).not.toHaveBeenCalled();
		expect(started).toHaveBeenCalledWith(
			expect.anything(),
			item,
			join(folder, "report.pdf"),
		);
	});

	it("is cancelled, said why, for a site refused for good", () => {
		const { item, started } = downloadOf(() => false);
		expect(item.cancel).toHaveBeenCalled();
		expect(started.mock.calls[0]).toContain(
			"マスターが example.com からのダウンロードを許可しなかった",
		);
	});

	it("waits paused for the person's answer: resumed on a yes, cancelled on a no", async () => {
		let answer!: (yes: boolean) => void;
		const asked = () =>
			new Promise<boolean>((resolve) => {
				answer = resolve;
			});
		const yes = downloadOf(asked);
		// The path is set even while asking: Chromium shows its own dialog
		// for a download left without one.
		expect(yes.item.setSavePath).toHaveBeenCalled();
		expect(yes.item.pause).toHaveBeenCalled();
		expect(yes.started.mock.calls[0]?.[4]).toBe(true);
		answer(true);
		await Promise.resolve();
		expect(yes.item.resume).toHaveBeenCalled();
		expect(yes.answered).toHaveBeenCalledWith();
		const no = downloadOf(asked);
		answer(false);
		await Promise.resolve();
		expect(no.item.resume).not.toHaveBeenCalled();
		expect(no.item.cancel).toHaveBeenCalled();
		expect(no.answered).toHaveBeenCalledWith(
			"マスターが example.com からのダウンロードを許可しなかった",
		);
	});

	it("leaves nothing behind on a no that comes after it was saved, and resumes nothing ended", async () => {
		let answer!: (yes: boolean) => void;
		const asked = () =>
			new Promise<boolean>((resolve) => {
				answer = resolve;
			});
		const no = downloadOf(asked);
		const saved = join(no.folder, "report.pdf");
		writeFileSync(saved, "bytes");
		no.end("completed");
		answer(false);
		await Promise.resolve();
		expect(existsSync(saved)).toBe(false);
		expect(no.item.cancel).not.toHaveBeenCalled();
		const yes = downloadOf(asked);
		yes.end("interrupted");
		answer(true);
		await Promise.resolve();
		expect(yes.item.resume).not.toHaveBeenCalled();
		expect(yes.answered).toHaveBeenCalledWith();
	});
});

function hostFor(
	userData: string,
	options: {
		readonly told?: unknown[];
		readonly agents?: Readonly<Record<string, string>>;
		/** `[browser] agent_access` and `[secrets] agent_access` as they are now. */
		readonly settings?: {
			browser: readonly BrowserGrant[];
			programs: readonly ProgramGrant[];
		};
		readonly changed?: string[];
	} = {},
): BrowserHost {
	const told = options.told ?? [];
	const agents = options.agents ?? { a1: "w1" };
	const pages = new Map(
		["w1", "w2"].map((id) => [
			id,
			{
				isDestroyed: () => false,
				send: (channel: string, wire: unknown) => told.push([channel, wire]),
			},
		]),
	);
	return new BrowserHost({
		userData,
		shell: () => ({
			// No window to lay pages in: these tests make none.
			window: { isDestroyed: () => true } as unknown as Electron.BrowserWindow,
			// The document: told where pages are and what is over a page,
			// which these tests do not read.
			contents: {
				isDestroyed: () => false,
				send: () => undefined,
			} as unknown as Electron.WebContents,
			document: { isDestroyed: () => false, send: () => undefined },
			// A page host's instance: what is sent to it, by its Workspace.
			pageHost: (id: string) =>
				pages.get(id) as unknown as RegionInstance | undefined,
			pageHostInstance: () => {
				throw new Error("not in this test");
			},
			pageHostWorkspaces: () => [...pages.keys()],
			browserOnScreen: () => false,
			mayMoveKeyboard: () => false,
			giveDocumentKeys: () => undefined,
		}),
		showTab: () => undefined,
		showBeside: () => undefined,
		tabsChanged: () => Promise.resolve(),
		workspaceExists: (id) => pages.has(id),
		agentName: () => "claude 1",
		workspaceOfAgent: (agentId) => agents[agentId],
		defaultGrants: () =>
			defaultGrants(
				options.settings?.browser ?? [],
				options.settings?.programs ?? [],
			),
		grantsChanged: (agentId) => options.changed?.push(agentId),
		workspaceFolder: () => undefined,
		askPerson: () => Promise.resolve(undefined),
		touched: () => undefined,
		handedOver: () => undefined,
		operator: () => undefined,
		failed: (error) => {
			throw error;
		},
	});
}

/** A Workspace's browser as far as the grants reach: its control. */
function fakeBrowser(host: BrowserHost, workspaceId: string): BrowserControl {
	const control = new BrowserControl(() => undefined);
	(host as unknown as { browsers: Map<string, unknown> }).browsers.set(
		workspaceId,
		{
			control,
			tabs: () => [],
			activeTab: () => undefined,
			guests: () => [],
			downloads: () => [],
			onTabClosed: () => () => undefined,
			operated: () => new Map(),
			operatorOf: () => undefined,
			dialog: () => undefined,
			onDialog: () => () => undefined,
			audit: { record: () => undefined },
		},
	);
	return control;
}

describe("each Agent's grants", () => {
	it("are none until the person checks one, follow `[browser] agent_access` until then, and are kept nowhere", () => {
		const userData = makeTempDir("devhub-browser-host-");
		const host = hostFor(userData, { agents: { a1: "w1", a2: "w1" } });
		expect(host.grants("a1")).toEqual([]);
		host.setGrant("a1", "private", true);
		expect(host.grants("a1")).toEqual(["private"]);
		// Another Agent of the same Workspace has its own.
		expect(host.grants("a2")).toEqual([]);
		expect(() =>
			readFileSync(join(userData, "browser.json"), "utf8"),
		).toThrow();
		const configured = hostFor(makeTempDir("devhub-browser-host-"), {
			settings: { browser: ["private"], programs: [] },
		});
		expect(configured.grants("a1")).toEqual(["private"]);
		configured.setGrant("a1", "private", false);
		expect(configured.grants("a1")).toEqual([]);
	});

	it("start at `[browser] agent_access` with `[secrets] agent_access`, follow a change of them until the person sets one, then keep the person's", () => {
		const settings = {
			browser: [] as readonly BrowserGrant[],
			programs: [] as readonly ProgramGrant[],
		};
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			agents: { a1: "w1", a2: "w1" },
			settings,
		});
		// Off by default.
		expect(host.grants("a1")).not.toContain("secrets_for_programs");
		settings.programs = ["secrets_for_programs"];
		settings.browser = ["private"];
		expect(host.grants("a1")).toEqual(["private", "secrets_for_programs"]);
		// The person unchecks it for one Agent: that Agent's list is its own now.
		host.setGrant("a1", "secrets_for_programs", false);
		expect(host.grants("a1")).toEqual(["private"]);
		expect(host.grants("a1")).toEqual(["private"]);
		// One the person has not set follows the settings as they are.
		expect(host.grants("a2")).toEqual(["private", "secrets_for_programs"]);
		settings.programs = [];
		expect(host.grants("a2")).toEqual(["private"]);
	});

	it("tell the snapshot each change, and go with the Agent", () => {
		const changed: string[] = [];
		const host = hostFor(makeTempDir("devhub-browser-host-"), { changed });
		host.setGrant("a1", "full_session", true);
		host.toggleGrant("a1", "full_session");
		expect(changed).toEqual(["a1", "a1"]);
		host.setGrant("a1", "private", true);
		host.agentGone("a1");
		expect(host.grants("a1")).toEqual([]);
	});

	it("sets an unreadable browser.json aside and says so, and writes the next one whole", () => {
		const userData = makeTempDir("devhub-browser-host-");
		writeFileSync(join(userData, "browser.json"), "{ not json");
		const host = hostFor(userData);
		expect(host.refused).toContain("を読めませんでした");
		expect(host.refused).toContain(join(userData, "browser.json.corrupt"));
		// The person's file is kept, not written over.
		expect(readFileSync(join(userData, "browser.json.corrupt"), "utf8")).toBe(
			"{ not json",
		);
		expect(
			hostFor(makeTempDir("devhub-browser-host-")).refused,
		).toBeUndefined();
	});

	it("gives nothing at launch, whatever an old browser.json says, and drops it", async () => {
		const userData = makeTempDir("devhub-browser-host-");
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({
				agentsOn: true,
				permissions: { "https://a.test": { geolocation: true } },
			}),
		);
		const host = hostFor(userData);
		fakeBrowser(host, "w1");
		expect(host.grants("a1")).toEqual([]);
		await expect(
			host.run("a1", { verb: "cdp-endpoint" } as never, {
				local: true,
				cwd: "/",
			}),
		).rejects.toThrow(/許可されていません/u);
		// The rest of the file is kept; `agentsOn` is not read back.
		const stored = (host as unknown as { stored: Record<string, unknown> })
			.stored;
		expect(stored).toEqual({
			permissions: { "https://a.test": { geolocation: true } },
		});
	});

	it("give one Agent nothing of another's, in the same Workspace or another", async () => {
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			agents: { a1: "w1", a2: "w1", a3: "w2" },
		});
		fakeBrowser(host, "w1");
		fakeBrowser(host, "w2");
		host.setGrant("a1", "private", true);
		for (const other of ["a2", "a3"]) {
			await expect(
				host.run(other, { verb: "cdp-endpoint" } as never, {
					local: true,
					cwd: "/",
				}),
			).rejects.toThrow(/許可されていません/u);
			await expect(
				host.run(other, { verb: "click" } as never, {
					local: true,
					cwd: "/",
				}),
			).rejects.toThrow(/許可されていません/u);
		}
		const url = await host.run("a1", { verb: "cdp-endpoint" } as never, {
			local: true,
			cwd: "/",
		});
		expect(url.message).toContain("ws://127.0.0.1:");
		host.endpoint.close();
	});

	it("refuses an Agent in no Workspace, or one whose Workspace is gone", async () => {
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			agents: { a9: "gone" },
		});
		await expect(
			host.run("nobody", { verb: "status" } as never, {
				local: true,
				cwd: "/",
			}),
		).rejects.toThrow(/is in no workspace/u);
		await expect(
			host.run("a9", { verb: "status" } as never, { local: true, cwd: "/" }),
		).rejects.toThrow(/has no browser/u);
	});

	it("taken away, stop only that Agent's scripts and CDP connections; a container narrowed closes its connections too", () => {
		const host = hostFor(makeTempDir("devhub-browser-host-"), {
			agents: { a1: "w1", a2: "w1" },
		});
		const w1 = fakeBrowser(host, "w1");
		host.setGrant("a1", "full_session", true);
		host.setGrant("a1", "private", true);
		host.setGrant("a2", "private", true);
		const stopped: string[] = [];
		w1.onSwitchedOff("a1", () => stopped.push("a1"));
		w1.onSwitchedOff("a2", () => stopped.push("a2"));
		const revoke = vi.spyOn(host.endpoint, "revoke");
		// Narrowed: still in the browser, its connections close.
		host.setGrant("a1", "full_session", false);
		expect(stopped).toEqual([]);
		expect(revoke.mock.calls).toEqual([["a1"]]);
		// No container left: it stops.
		host.setGrant("a1", "private", false);
		expect(stopped).toEqual(["a1"]);
		expect(revoke.mock.calls).toEqual([["a1"], ["a1"]]);
		// Sending files is no container: nothing closes for it.
		host.setGrant("a2", "send_files", true);
		host.setGrant("a2", "send_files", false);
		expect(stopped).toEqual(["a1"]);
		expect(revoke.mock.calls).toHaveLength(2);
	});
});

describe("the Agent's cursor", () => {
	it("reads where each command looks or acts, whichever road sent it", () => {
		expect(
			gestureOf("Input.dispatchMouseEvent", {
				type: "mousePressed",
				x: 10,
				y: 20,
			}),
		).toEqual({ kind: "press", x: 10, y: 20 });
		expect(
			gestureOf("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 2 }),
		).toEqual({ kind: "point", x: 1, y: 2 });
		expect(
			gestureOf("Input.dispatchMouseEvent", { type: "mouseWheel", x: 1, y: 2 }),
		).toEqual({ kind: "scroll", x: 1, y: 2 });
		expect(gestureOf("Input.insertText", { text: "x" })).toEqual({
			kind: "type",
		});
		// The CLI and scripts name a node; Playwright an object.
		expect(gestureOf("DOM.focus", { backendNodeId: 7 })).toEqual({
			kind: "target",
			node: { backendNodeId: 7 },
		});
		expect(gestureOf("DOM.getContentQuads", { objectId: "1.2.3" })).toEqual({
			kind: "target",
			node: { objectId: "1.2.3" },
		});
		expect(gestureOf("Accessibility.getFullAXTree", {})).toEqual({
			kind: "look",
		});
		expect(gestureOf("Page.captureScreenshot", {})).toEqual({ kind: "look" });
		expect(gestureOf("Runtime.evaluate", { expression: "1" })).toBeUndefined();
	});

	it("glides by distance, briefly: at once for a first appearance and a nudge, at most 300 ms", () => {
		expect(glideMs(undefined, { x: 10, y: 10 })).toBe(0);
		expect(glideMs({ x: 10, y: 10 }, { x: 13, y: 14 })).toBe(0);
		expect(glideMs({ x: 0, y: 0 }, { x: 40, y: 0 })).toBe(GLIDE_MIN_MS + 10);
		expect(glideMs({ x: 0, y: 0 }, { x: 0, y: 400 })).toBe(GLIDE_MIN_MS + 100);
		expect(glideMs({ x: 0, y: 0 }, { x: 3000, y: 2000 })).toBe(GLIDE_MAX_MS);
		expect(GLIDE_MAX_MS).toBe(300);
	});

	/**
	 * An Agent driving a tab whose page is on screen, the document played by
	 * the test: it says the cursor arrived only when told to.
	 */
	function driven() {
		let hear: (
			method: string,
			params: Record<string, unknown>,
		) => Promise<void> | undefined = () => undefined;
		const tab = {
			contents: { isDestroyed: () => false },
			mux: {
				onAgentCommand: (
					listener: (
						method: string,
						params: Record<string, unknown>,
						sessionId?: string,
					) => Promise<void> | undefined,
				) => {
					hear = (method, params) => listener(method, params, undefined);
					return () => undefined;
				},
				internal: () => Promise.resolve({}),
			},
		} as unknown as CursorTab;
		const said: { state: CursorState; glide: Glide }[] = [];
		const cursor = new AgentCursor({
			driving: () => true,
			output: (state, glide) => said.push({ state, glide }),
		});
		cursor.watch(tab);
		cursor.place(tab, true);
		/** A press at (x, y), and whether it has gone to the page. */
		const press = (x: number, y: number) => {
			const sent = { gone: false };
			const going = hear("Input.dispatchMouseEvent", {
				type: "mousePressed",
				x,
				y,
			});
			const done = (going ?? Promise.resolve()).then(() => {
				sent.gone = true;
			});
			return { sent, done };
		};
		return { cursor, said, press };
	}

	it("presses once the document has drawn the cursor there, however late it draws the glide", async () => {
		vi.useFakeTimers();
		try {
			const { cursor, said, press } = driven();
			// Its first appearance is where it first acts: nothing to watch.
			await press(10, 10).done;
			// Across the page: a glide, numbered for the document to answer.
			const far = press(600, 500);
			// The document got the state late (main busy, the renderer under
			// load): the glide's length has long gone by, and the cursor is
			// not drawn there yet, so the press has not gone.
			await vi.advanceTimersByTimeAsync(GLIDE_MAX_MS * 4);
			expect(far.sent.gone).toBe(false);
			const glide = said.at(-1)!.glide;
			expect(glide.ms).toBe(GLIDE_MAX_MS);
			expect(glide.n).toBeGreaterThan(0);
			// An arrival from a glide before it is not this one's.
			cursor.arrived(glide.n - 1);
			await vi.advanceTimersByTimeAsync(0);
			expect(far.sent.gone).toBe(false);
			cursor.arrived(glide.n);
			await far.done;
			expect(far.sent.gone).toBe(true);
			// The ripple is drawn where the cursor arrived.
			expect(said.at(-1)!.state.cursor).toEqual({ x: 600, y: 500 });
		} finally {
			vi.useRealTimers();
		}
	});

	it("presses without the document's word only past its slack, and says so", async () => {
		vi.useFakeTimers();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			const { press } = driven();
			await press(10, 10).done;
			const far = press(600, 500);
			await vi.advanceTimersByTimeAsync(GLIDE_MAX_MS + ARRIVAL_SLACK_MS - 1);
			expect(far.sent.gone).toBe(false);
			expect(warn).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			await far.done;
			expect(far.sent.gone).toBe(true);
			expect(String(warn.mock.calls[0]?.[0])).toMatch(
				/did not say it drew glide \d+ .* at its end/u,
			);
		} finally {
			warn.mockRestore();
			vi.useRealTimers();
		}
	});

	it("waits for nothing once nobody can see the cursor", async () => {
		vi.useFakeTimers();
		try {
			const { cursor, press } = driven();
			await press(10, 10).done;
			const far = press(600, 500);
			await vi.advanceTimersByTimeAsync(0);
			expect(far.sent.gone).toBe(false);
			// The page went off screen mid-glide.
			cursor.place(undefined, false);
			await far.done;
			expect(far.sent.gone).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("maps a content quad into the view over the page by the page's zoom", () => {
		const quad = [100, 300, 220, 300, 220, 340, 100, 340];
		expect(toPane(quad, 1)).toEqual({ x: 100, y: 300, width: 120, height: 40 });
		expect(toPane(quad, 1.5)).toEqual({
			x: 150,
			y: 450,
			width: 180,
			height: 60,
		});
	});
});

describe("a link clicked in DevHub", () => {
	it("is a web page for the browser, any other scheme the system's", () => {
		expect(opensInTheBrowser("https://github.com/a/b/issues/1")).toBe(true);
		expect(opensInTheBrowser("http://localhost:3000/")).toBe(true);
		expect(opensInTheBrowser("mailto:someone@example.com")).toBe(false);
		expect(opensInTheBrowser("github.com/a/b")).toBe(false);
	});

	it("opens on the full session, whatever container is in front, or brings forward the tab showing it", async () => {
		const open = vi.fn(async () => undefined);
		const host = hostFor(makeTempDir("devhub-link-"));
		vi.spyOn(host as never, "browser").mockReturnValue({
			openOrActivate: open,
		} as never);
		vi.spyOn(host as never, "publish").mockImplementation(() => undefined);
		await host.openLink("w1", "https://example.com/");
		expect(open).toHaveBeenCalledWith("https://example.com/", 0);
	});

	it("is refused by the browser when it is not a web page", async () => {
		const host = hostFor(makeTempDir("devhub-link-"));
		await expect(host.openLink("w1", "mailto:x@example.com")).rejects.toThrow(
			/not a web page/u,
		);
	});
});

describe("a URL handed outside DevHub", () => {
	type Prompts = { prompts: Map<string, { kind: string; url?: string }[]> };

	it("asks the person for another app's scheme, and refuses a local file, a document made of text and DevHub's own", async () => {
		const host = hostFor(makeTempDir("devhub-outside-"));
		vi.spyOn(host as never, "publish").mockImplementation(() => undefined);
		// A browser with no tab: the question is asked in a blank one it opens.
		const opened: string[] = [];
		let front: { id: number } | undefined;
		(host as unknown as { browsers: Map<string, unknown> }).browsers.set("w1", {
			activeTab: () => front,
			openTab: async (url: string) => {
				opened.push(url);
				front = { id: 1 };
				return front;
			},
		});
		await host.askExternal("w1", "zoommtg://zoom.us/join?confno=1");
		expect(opened).toEqual(["about:blank"]);
		const asked = (host as unknown as Prompts).prompts.get("w1") ?? [];
		expect(asked.map((one) => [one.kind, one.url])).toEqual([
			["external", "zoommtg://zoom.us/join?confno=1"],
		]);
		for (const url of [
			"file:///etc/passwd",
			"data:text/html,<p>x</p>",
			"javascript:alert(1)",
			"devhub-app://shell/index.html",
		])
			await expect(host.askExternal("w1", url), url).rejects.toThrow();
		expect((host as unknown as Prompts).prompts.get("w1")).toHaveLength(1);
		expect(handedOut).toEqual([]);
	});

	describe("the question and the act are one path (#229)", () => {
		const ZOOM = "zoommtg://zoom.us/join?confno=1";
		type Asked = { id: number; kind: string; url?: string };
		type Inside = {
			prompts: Map<string, Asked[]>;
			browsers: Map<string, unknown>;
			outside: { personActed(): void };
		};
		const asking = () => {
			handedOut.length = 0;
			const host = hostFor(makeTempDir("devhub-outside-"));
			const inside = host as unknown as Inside;
			vi.spyOn(host as never, "publish").mockImplementation(() => undefined);
			const shown: string[] = [];
			vi.spyOn(host as never, "showFront").mockImplementation(((id: string) => {
				shown.push(id);
			}) as never);
			const opened: string[] = [];
			for (const id of ["w1", "w2"]) {
				let front: { id: number } | undefined;
				inside.browsers.set(id, {
					activeTab: () => front,
					openTab: async (url: string) => {
						opened.push(`${id} ${url}`);
						front = { id: 1 };
						return front;
					},
				});
			}
			const waiting = (id: string) => inside.prompts.get(id) ?? [];
			const answer = (id: string, allow: boolean) =>
				host.act(id, {
					kind: "answer-prompt",
					id: waiting(id)[0]!.id,
					allow,
					remember: false,
				});
			return { host, inside, shown, opened, waiting, answer };
		};

		it("opens nothing before a yes, exactly once on it, and nothing on a cancel", async () => {
			const { host, waiting, answer } = asking();
			await host.askExternal("w1", ZOOM);
			expect(handedOut).toEqual([]);
			await answer("w1", true);
			expect(handedOut).toEqual([ZOOM]);
			expect(waiting("w1")).toEqual([]);
			await host.askExternal("w1", ZOOM);
			await answer("w1", false);
			expect(handedOut).toEqual([ZOOM]);
			expect(waiting("w1")).toEqual([]);
		});

		it("is one question however it is asked again before the answer: twice at once with no tab yet, by the page too, from another Workspace", async () => {
			const { host, shown, opened, waiting, answer } = asking();
			await Promise.all([
				host.askExternal("w1", ZOOM),
				host.askExternal("w1", ZOOM, "page"),
			]);
			await host.askExternal("w2", ZOOM);
			expect(opened).toEqual(["w1 about:blank"]);
			expect(waiting("w1")).toHaveLength(1);
			expect(waiting("w2")).toEqual([]);
			// Asked again from the other Workspace: shown where it waits.
			expect(shown.at(-1)).toBe("w1");
			await answer("w1", true);
			expect(handedOut).toEqual([ZOOM]);
			expect(waiting("w1")).toEqual([]);
		});

		it("does not ask when a page asks by itself about what the person answered, until the person acts; their own click in DevHub is asked", async () => {
			const { host, inside, waiting, answer } = asking();
			await host.askExternal("w1", ZOOM, "page");
			await answer("w1", true);
			// The launcher page tries again by itself: it is open already.
			await host.askExternal("w1", ZOOM, "page");
			await host.askExternal("w2", ZOOM, "page");
			expect(waiting("w1")).toEqual([]);
			expect(waiting("w2")).toEqual([]);
			expect(handedOut).toEqual([ZOOM]);
			// The person presses in the page: the link they follow is asked.
			inside.outside.personActed();
			await host.askExternal("w1", ZOOM, "page");
			expect(waiting("w1")).toHaveLength(1);
			await answer("w1", false);
			// Declined, and the page tries again by itself: not asked either.
			await host.askExternal("w1", ZOOM, "page");
			expect(waiting("w1")).toEqual([]);
			// The same link clicked in DevHub is the person's: asked, never
			// opened without the yes.
			await host.askExternal("w1", ZOOM);
			expect(waiting("w1")).toHaveLength(1);
			expect(handedOut).toEqual([ZOOM]);
		});

		it("is one question per tab's page, however many links it tries by itself, and never takes the keys (#370)", async () => {
			const { host, inside, shown, waiting, answer } = asking();
			const focused: boolean[] = [];
			vi.spyOn(host as never, "showFront").mockImplementation(((
				id: string,
				focus: boolean,
			) => {
				shown.push(id);
				focused.push(focus);
			}) as never);
			// A Slack tab opened again at start: a new deep link each try.
			await host.askExternal("w1", "slack://open?t=1", "page", 7);
			await host.askExternal("w1", "slack://open?t=2", "page", 7);
			await host.askExternal("w1", "slack://open?t=3", "page", 7);
			expect(waiting("w1").map((one) => one.url)).toEqual(["slack://open?t=1"]);
			expect(focused).toEqual([false]);
			// Another tab's page is a question of its own.
			await host.askExternal("w1", "slack://other", "page", 8);
			expect(waiting("w1")).toHaveLength(2);
			await answer("w1", false);
			// Declined, and the page tries another link by itself: not asked.
			await host.askExternal("w1", "slack://open?t=4", "page", 7);
			expect(waiting("w1").map((one) => one.url)).toEqual(["slack://other"]);
			expect(handedOut).toEqual([]);
			// The person acts in a page: the tab's next link is asked.
			inside.outside.personActed();
			await host.askExternal("w1", "slack://open?t=5", "page", 7);
			expect(waiting("w1")).toHaveLength(2);
			expect(handedOut).toEqual([]);
		});

		it("is never asked when the question cannot be shown, and can be asked again", async () => {
			const { host, inside, waiting } = asking();
			inside.browsers.set("w1", {
				activeTab: () => undefined,
				openTab: async () => {
					throw new Error("no tab");
				},
			});
			await expect(host.askExternal("w1", ZOOM)).rejects.toThrow("no tab");
			await host.askExternal("w2", ZOOM);
			expect(waiting("w2")).toHaveLength(1);
			expect(handedOut).toEqual([]);
		});
	});

	describe("システムブラウザで開く on a tab", () => {
		const session = {} as Electron.Session;
		const tabShowing = (url: string, inSession = {} as Electron.Session) => ({
			contents: {
				isDestroyed: () => false,
				getURL: () => url,
				session: inSession,
			},
		});
		/** A host whose local profile for `root` is `session`. */
		const withLocalProfile = (root: string): BrowserHost => {
			const host = hostFor(makeTempDir("devhub-system-"));
			const own = host as unknown as {
				localProfiles: Map<string, Electron.Session>;
				localRoots: Map<string, string>;
			};
			own.localProfiles.set("devhub-local-x", session);
			own.localRoots.set("devhub-local-x", root);
			return host;
		};
		const toSystemBrowser = (host: BrowserHost, tab: unknown) =>
			(
				host as unknown as {
					toSystemBrowser: (tab: unknown) => Promise<void>;
				}
			).toSystemBrowser(tab);

		it("hands over a web page, and a local folder's HTML file inside it as its real file", async () => {
			handedOut.length = 0;
			const root = realpathSync(makeTempDir("devhub-site-"));
			mkdirSync(join(root, "pages"));
			writeFileSync(join(root, "pages", "a.html"), "<p>a</p>");
			symlinkSync(join(root, "pages"), join(root, "inner"));
			const host = withLocalProfile(root);
			await toSystemBrowser(host, tabShowing("https://example.com/"));
			await toSystemBrowser(
				host,
				tabShowing(pathToFileURL(join(root, "inner", "a.html")).href, session),
			);
			expect(handedOut).toEqual([
				"https://example.com/",
				pathToFileURL(join(root, "pages", "a.html")).href,
			]);
		});

		it("refuses a local file outside the folder, one not HTML, one in no local profile, and what is never handed out", async () => {
			handedOut.length = 0;
			const base = realpathSync(makeTempDir("devhub-site-"));
			const root = join(base, "site");
			mkdirSync(root);
			writeFileSync(join(root, "run.command"), "#!/bin/sh");
			writeFileSync(join(root, "a.html"), "<p>a</p>");
			writeFileSync(join(base, "out.html"), "<p>out</p>");
			symlinkSync(join(base, "out.html"), join(root, "link.html"));
			const host = withLocalProfile(root);
			for (const tab of [
				tabShowing(pathToFileURL(join(root, "link.html")).href, session),
				tabShowing(pathToFileURL(join(base, "out.html")).href, session),
				tabShowing(pathToFileURL(join(root, "run.command")).href, session),
				tabShowing(pathToFileURL(join(root, "a.html")).href),
				tabShowing("data:text/html,<p>x</p>"),
				tabShowing("devhub-app://shell/index.html"),
				tabShowing("zoommtg://zoom.us/join"),
			])
				await expect(
					toSystemBrowser(host, tab),
					tab.contents.getURL(),
				).rejects.toThrow();
			expect(handedOut).toEqual([]);
		});
	});
});

describe("the tabs kept across a restart", () => {
	it("are the full-session pages in the strip's order with their ids and titles, the one in front by its place", () => {
		expect(
			keptTabs([
				{
					id: 1,
					container: 0,
					url: "https://a.test/",
					title: "A",
					front: false,
				},
				{
					id: 2,
					container: 1,
					url: "https://secret.test/",
					title: "Secret",
					front: false,
				},
				{ id: 3, container: 0, url: "about:blank", title: "", front: false },
				{ id: 7, container: 0, url: "https://b.test/", title: "", front: true },
			]),
		).toEqual({
			urls: ["https://a.test/", "https://b.test/"],
			ids: [1, 7],
			titles: ["A", ""],
			front: 1,
		});
	});

	it("keep no secret container's page, and no front when a secret tab was in front", () => {
		expect(
			keptTabs([
				{
					id: 1,
					container: 0,
					url: "https://a.test/",
					title: "A",
					front: false,
				},
				{
					id: 2,
					container: 2,
					url: "https://secret.test/",
					title: "Secret",
					front: true,
				},
			]),
		).toEqual({
			urls: ["https://a.test/"],
			ids: [1],
			titles: ["A"],
			front: -1,
		});
	});

	it("are read back per Workspace, and anything else in the file is dropped", () => {
		const userData = makeTempDir("devhub-kept-");
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({
				tabs: {
					w1: { urls: ["https://a.test/", "file:///etc/passwd", 3], front: 0 },
					w2: { urls: "nope", front: 0 },
					w3: { urls: ["https://c.test/"], front: 5 },
				},
			}),
		);
		const host = hostFor(userData);
		const stored = (host as unknown as { stored: { tabs: unknown } }).stored;
		expect(stored.tabs).toEqual({
			w1: { urls: ["https://a.test/"], ids: [1], titles: [""], front: 0 },
			w3: { urls: ["https://c.test/"], ids: [1], titles: [""], front: -1 },
		});
	});

	it("keep each page's title by its page, and none for a file that kept none or not as text", () => {
		const userData = makeTempDir("devhub-kept-");
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({
				tabs: {
					w1: {
						urls: ["https://a.test/", "file:///etc/passwd", "https://b.test/"],
						ids: [1, 2, 3],
						titles: ["A", "Files", 7],
						front: 0,
					},
				},
			}),
		);
		const host = hostFor(userData);
		const stored = (host as unknown as { stored: { tabs: unknown } }).stored;
		expect(stored.tabs).toEqual({
			w1: {
				urls: ["https://a.test/", "https://b.test/"],
				ids: [1, 3],
				titles: ["A", ""],
				front: 0,
			},
		});
	});

	it("keep each page's id, so the panes showing them find them again; a missing or taken id is given the next free one", () => {
		const userData = makeTempDir("devhub-kept-");
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({
				tabs: {
					w1: {
						urls: ["https://a.test/", "https://b.test/", "https://c.test/"],
						ids: [4, 4, "x"],
						front: 1,
					},
				},
			}),
		);
		const host = hostFor(userData);
		const stored = (host as unknown as { stored: { tabs: unknown } }).stored;
		expect(stored.tabs).toEqual({
			w1: {
				urls: ["https://a.test/", "https://b.test/", "https://c.test/"],
				ids: [4, 5, 6],
				titles: ["", "", ""],
				front: 1,
			},
		});
	});

	it("are dropped for a Workspace seen open this run and then closed, never for one not yet seen", () => {
		const userData = makeTempDir("devhub-kept-");
		const kept = { urls: ["https://a.test/"], front: 0 };
		writeFileSync(
			join(userData, "browser.json"),
			JSON.stringify({ tabs: { w1: kept, w3: kept } }),
		);
		const host = hostFor(userData);
		const stored = () =>
			(host as unknown as { stored: { tabs: Record<string, unknown> } }).stored
				.tabs;
		host.prune(new Set(["w1", "w2"]), new Set());
		expect(Object.keys(stored())).toEqual(["w1", "w3"]);
		host.prune(new Set(["w2"]), new Set());
		expect(Object.keys(stored())).toEqual(["w3"]);
		expect(
			JSON.parse(readFileSync(join(userData, "browser.json"), "utf8")).tabs,
		).toEqual({ w3: { ...kept, ids: [1], titles: [""] } });
	});
});
