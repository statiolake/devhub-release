/**
 * A page DevHub filled a secret into, until it goes: every way its contents
 * could reach the Agent that drives it (`documentGuard.ts`, "Locked").
 */

import { loopTurn } from "../../model/waiting.testKit.js";
import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("./clipboardKept.js", () => ({
	keepClipboard: async () => undefined,
}));
import { fakeOf } from "../../model/fake.testKit.js";
import { DebuggerMux } from "./debuggerMux.js";
import {
	callRefusal,
	inputRefusal,
	verbRefusal,
	wholeSteps,
} from "./filledPage.js";
import type { GuestPage } from "./guestCommands.js";
import { MODIFIER_BITS } from "./keys.js";
import { pageSnapshot, pressKey } from "./pageHands.js";

/** A page's debugger: what Chromium says (`says`), and what it was sent. */
function page() {
	let hear: (...event: unknown[]) => void = () => undefined;
	let attached = false;
	const sent: string[] = [];
	const mux = new DebuggerMux(
		{
			isDestroyed: () => false,
			debugger: {
				attach: () => (attached = true),
				detach: () => (attached = false),
				isAttached: () => attached,
				on: (event: string, listener: never) => {
					if (event === "message") hear = listener;
				},
				sendCommand: (method: string, params?: object, session = "") => {
					sent.push(
						[session, method, JSON.stringify(params ?? {})].join(" ").trim(),
					);
					return Promise.resolve({});
				},
			},
		},
		fakeOf<GuestPage>("GuestPage", {
			sendInputEvent: () => sent.push("a key"),
			insertText: () => {
				sent.push("text");
				return Promise.resolve();
			},
		}),
	);
	return {
		mux,
		sent,
		says: (method: string, params: object = {}, session = "") => {
			hear(undefined, method, params, session);
		},
	};
}

/** What one client of the page has been told. */
function client(mux: DebuggerMux) {
	const told: { method: string; params: Record<string, unknown> }[] = [];
	mux.open((method, params) => told.push({ method, params }));
	return told;
}

const secret = randomBytes(12).toString("hex");
const form = {
	requestId: "L2",
	loaderId: "L2",
	type: "Document",
	request: {
		url: "https://example.com/login",
		method: "POST",
		hasPostData: true,
		postData: `password=${secret}`,
		postDataEntries: [{ bytes: secret }],
	},
};
const NEXT = {
	frame: { id: "F1", loaderId: "L2", url: "https://example.com/" },
};

/** Every event that says what a page holds or does, by the domain that says it. */
const SAYS_CONTENTS: Readonly<Record<string, object>> = {
	"Network.requestWillBeSent": form,
	"Network.requestWillBeSentExtraInfo": { headers: { cookie: secret } },
	"Network.responseReceived": { response: { url: secret } },
	"Network.dataReceived": { data: secret },
	"Network.webSocketFrameSent": { response: { payloadData: secret } },
	"Network.eventSourceMessageReceived": { data: secret },
	"Fetch.requestPaused": { ...form, resourceType: "Document" },
	"Page.screencastFrame": { data: secret },
	"Page.javascriptDialogOpening": { message: secret },
	"Page.navigatedWithinDocument": { url: `https://example.com/#${secret}` },
	"Page.windowOpen": { url: `https://example.com/?${secret}` },
	"Page.downloadWillBegin": { url: secret },
	"Page.frameRequestedNavigation": { url: secret },
	"Page.frameNavigated": { frame: { id: "F2", parentId: "F1", url: secret } },
	"Runtime.consoleAPICalled": { args: [{ value: secret }] },
	"Runtime.exceptionThrown": { exceptionDetails: { text: secret } },
	"Runtime.bindingCalled": { payload: secret },
	"Log.entryAdded": { entry: { text: secret } },
	"Console.messageAdded": { message: { text: secret } },
	"DOM.attributeModified": { value: secret },
	"DOM.characterDataModified": { characterData: secret },
	"DOM.setChildNodes": { nodes: [{ nodeValue: secret }] },
	"DOMStorage.domStorageItemAdded": { newValue: secret },
	"Accessibility.nodesUpdated": { nodes: [{ value: secret }] },
	"Tracing.dataCollected": { value: [secret] },
	"HeapProfiler.addHeapSnapshotChunk": { chunk: secret },
	"Debugger.scriptParsed": { url: secret },
	"Debugger.paused": { callFrames: [], data: { value: secret } },
	"Audits.issueAdded": { issue: secret },
	"Target.targetInfoChanged": { targetInfo: { url: secret } },
	"Target.attachedToTarget": { sessionId: "C1", targetInfo: { url: secret } },
	"Some.eventChromiumAdds": { any: secret },
};

describe("a client of a page a secret was filled into", () => {
	it.each(Object.entries(SAYS_CONTENTS))(
		"is not told %s until the page has gone, nor then",
		(method, params) => {
			const { mux, says } = page();
			const before = client(mux);
			says(method, params);
			expect(before).toHaveLength(1);
			mux.guard.lock([5]);
			const after = client(mux);
			says(method, params);
			says(method, params, "a frame's session");
			says("Page.frameNavigated", NEXT);
			expect(before.slice(1).map((one) => one.method)).toEqual([
				"Page.frameNavigated",
			]);
			expect(after).toHaveLength(1);
			expect(JSON.stringify(after)).not.toContain(secret);
		},
	);

	it("is told that documents, frames and targets go and come, and of the next page as ever", () => {
		const { mux, says } = page();
		const told = client(mux);
		mux.guard.lock([5]);
		const goes = [
			"Page.frameStartedLoading",
			"Runtime.executionContextsCleared",
			"Target.detachedFromTarget",
			"Page.frameDetached",
			"Page.lifecycleEvent",
		];
		for (const method of goes) says(method);
		says("Page.frameNavigated", NEXT);
		says("Runtime.consoleAPICalled");
		says("Network.requestWillBeSent", {
			type: "Script",
			request: { url: "u" },
		});
		expect(told.map((one) => one.method)).toEqual([
			...goes,
			"Page.frameNavigated",
			"Runtime.consoleAPICalled",
			"Network.requestWillBeSent",
		]);
	});

	it("is told of the filled form's request without its body when the page after it is loaded again", () => {
		const { mux, says } = page();
		const told = client(mux);
		says("Network.requestWillBeSent", form);
		expect(JSON.stringify(told)).toContain(secret);
		mux.guard.lock([5]);
		says("Page.frameNavigated", NEXT);
		told.length = 0;
		says("Network.requestWillBeSent", form);
		says("Fetch.requestPaused", {
			...form,
			type: undefined,
			resourceType: "Document",
		});
		expect(told).toHaveLength(2);
		expect(JSON.stringify(told)).toContain("https://example.com/login");
		expect(JSON.stringify(told)).not.toContain(secret);
		const { guard } = mux;
		expect(() => {
			guard.agentCommand("Network.getRequestPostData", { requestId: "L2" });
		}).toThrow(/本文は渡しません/u);
		expect(() => {
			guard.agentCommand("Network.getRequestPostData", { requestId: "7.1" });
		}).not.toThrow();
	});

	it("leaves nothing waiting for it: a target held for a debugger runs, a pause goes on", async () => {
		const { mux, says, sent } = page();
		client(mux);
		mux.guard.lock([5]);
		await loopTurn();
		sent.length = 0;
		says("Target.attachedToTarget", {
			sessionId: "C1",
			waitingForDebugger: true,
		});
		says("Debugger.paused", { callFrames: [] });
		await loopTurn();
		expect(sent).toEqual([
			"C1 Runtime.runIfWaitingForDebugger {}",
			"Debugger.resume {}",
			'Target.detachFromTarget {"sessionId":"C1"}',
		]);
	});

	it("does not keep DevHub's own ear from the page", () => {
		const { mux, says } = page();
		const heard: string[] = [];
		mux.listen((method) => heard.push(method));
		mux.guard.lock([5]);
		says("Overlay.inspectNodeRequested");
		expect(heard).toEqual(["Overlay.inspectNodeRequested"]);
	});
});

describe("DevHub's own hands on a page a secret was filled into", () => {
	it.each([
		["Control+c", false],
		["Meta+c", false],
		["Control+x", false],
		["Control+a", false],
		["Shift+Delete", false],
		["Shift+ArrowLeft", false],
		["Alt+ArrowLeft", false],
		["F10", false],
		["a", true],
		["Shift+A", true],
		["Enter", true],
		["Tab", true],
		["Shift+Tab", true],
		["Space", true],
		["Backspace", true],
		["ArrowLeft", true],
	])("press %s: %s", async (key, goes) => {
		const { mux, sent } = page();
		const agent = mux.open(() => undefined);
		mux.guard.lock([5]);
		sent.length = 0;
		const pressed = pressKey(agent, key).catch((error: unknown) => error);
		if (goes) {
			expect(await pressed).toBeUndefined();
			expect(sent).toContain("a key");
		} else {
			expect(String(await pressed)).toMatch(
				/シークレットを入力したため、ページが変わるまで.*何も送っていません/u,
			);
			expect(sent).not.toContain("a key");
		}
	});

	it("sends no key a verb does not know either, sent by its name", () => {
		// Insert copies with Control and pastes with Shift.
		for (const modifiers of [MODIFIER_BITS.Control, MODIFIER_BITS.Shift])
			expect(
				inputRefusal("Input.dispatchKeyEvent", {
					type: "rawKeyDown",
					key: "Insert",
					code: "Insert",
					modifiers,
				}),
			).toMatch(/何も送っていません/u);
	});

	it.each([
		["a double click", { type: "mousePressed", button: "left", clickCount: 2 }],
		[
			"the wheel's button",
			{ type: "mousePressed", button: "middle", clickCount: 1 },
		],
		[
			"a click with a modifier",
			{
				type: "mousePressed",
				button: "left",
				clickCount: 1,
				modifiers: MODIFIER_BITS.Shift,
			},
		],
		["a drag", { type: "mouseMoved", button: "left" }],
	])("make no %s", async (_what, params) => {
		const { mux } = page();
		const agent = mux.open(() => undefined);
		mux.guard.lock([5]);
		await expect(
			agent.send("Input.dispatchMouseEvent", { x: 1, y: 1, ...params }),
		).rejects.toThrow(/左ボタンの 1 回のクリックだけ/u);
	});

	it("drag nothing, and answer a script nothing of the contents", () => {
		expect(verbRefusal("drag")).toMatch(
			/ページが変わるまで drag は使えません/u,
		);
		for (const verb of ["click", "type", "snapshot", "navigate"] as const)
			expect(verbRefusal(verb)).toBeUndefined();
		for (const read of [
			"content",
			"locator.count",
			"locator.isVisible",
			"locator.textContent",
			"locator.innerText",
			"locator.inputValue",
			"locator.getAttribute",
			"locator.isChecked",
		] as const)
			expect(callRefusal(read), read).toMatch(/は使えません/u);
		for (const act of [
			"locator.click",
			"locator.fill",
			"goto",
			"ariaSnapshot",
		] as const)
			expect(callRefusal(act), act).toBeUndefined();
	});

	it("find an element by a whole name only", () => {
		const css = (selector: string) => wholeSteps([{ kind: "css", selector }]);
		for (const selector of [
			"form button",
			"#login > .primary",
			'input[name="otp"]',
			"input[type=password]",
			"li:nth-child(2) a",
		])
			expect(css(selector), selector).toEqual([
				{ kind: "css", selector, whole: true },
			]);
		for (const selector of [
			'input[value^="a"]',
			'input[value="a"]',
			'input[name^="a"]',
			'[data-value="a"]',
			"input:valid",
			"form:has(input)",
		])
			expect(css(selector), selector).toHaveProperty("refused");
		expect(
			wholeSteps([{ kind: "role", name: { source: "^a", flags: "" } }]),
		).toHaveProperty("refused");
		expect(wholeSteps([{ kind: "role", name: "Sign in" }])).toEqual([
			{ kind: "role", name: "Sign in", whole: true },
		]);
	});

	it("draw the page with no field's value, whichever field it is in", async () => {
		const { mux } = page();
		const digit = "7";
		const nodes = [
			{
				nodeId: "1",
				role: { value: "RootWebArea" },
				childIds: ["2", "4", "6"],
			},
			{
				nodeId: "2",
				role: { value: "textbox" },
				name: { value: "Code" },
				value: { value: digit },
				childIds: ["3"],
			},
			{ nodeId: "3", role: { value: "StaticText" }, name: { value: digit } },
			{
				nodeId: "4",
				role: { value: "generic" },
				name: { value: "Note" },
				properties: [{ name: "editable", value: { value: "richtext" } }],
				childIds: ["5"],
			},
			{ nodeId: "5", role: { value: "StaticText" }, name: { value: digit } },
			{ nodeId: "6", role: { value: "button" }, name: { value: "Sign in" } },
		];
		const seen = {
			send: () => Promise.resolve({ nodes }),
			close: () => undefined,
		};
		expect(await pageSnapshot(seen, mux.guard)).toContain(digit);
		mux.guard.lock([5]);
		const drawn = await pageSnapshot(seen, mux.guard);
		expect(drawn).not.toContain(digit);
		expect(drawn).toContain(
			'- textbox "Code": "(ページが変わるまで伏せています)"',
		);
		expect(drawn).toContain('- button "Sign in"');
	});
});
