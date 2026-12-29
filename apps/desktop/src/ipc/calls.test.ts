/**
 * A family declared once, from the page that has it to main's answer: the
 * page's half made in its preload (`familyBridge`), main's by `answerCalls`,
 * joined here by the channel alone, as Electron joins them. What must not
 * compile is held by the typecheck: each `@ts-expect-error` below.
 */

import { aWorkspaceId } from "../model/ids.testKit.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FamilyAnswers } from "../main/pageIpc.js";
import { DocumentOutbox } from "../main/shell/documentOutbox.js";
import {
	type RegionInstance,
	RegionInstances,
} from "../main/shell/regionInstances.js";
import {
	call,
	family,
	nothing,
	type PhonePart,
	push,
	send,
	state,
} from "./calls.js";
import { takes, text, whole } from "./takes.js";
import { SAID_CALLS } from "./said.js";
import { DOCUMENT_BATCH_CHANNEL } from "./window.js";
import { cancelledFailure, wireIn } from "../model/failure.js";
import { fakeOf } from "../model/fake.testKit.js";

type Listener = (event: unknown, ...given: unknown[]) => unknown;

const wire = vi.hoisted(() => ({
	/** Main's handlers and listeners, by channel. */
	main: new Map<string, (event: unknown, ...given: unknown[]) => unknown>(),
	/** The page's listener on each channel main pushes on. */
	page: new Map<string, (event: unknown, ...given: unknown[]) => unknown>(),
	/** The page that asks. */
	sender: { id: 1 } as unknown,
	/** What a page tells main, on its way while this is there; else it is there at once. */
	toMain: undefined as (() => void)[] | undefined,
}));

vi.mock("electron", () => ({
	ipcRenderer: {
		invoke: async (channel: string, ...given: unknown[]) => {
			const answer = wire.main.get(channel);
			if (answer === undefined) throw new Error(`nobody answers ${channel}`);
			return await answer({ sender: wire.sender }, ...given);
		},
		send: (channel: string, ...given: unknown[]) => {
			const { sender } = wire;
			const arrives = () => wire.main.get(channel)?.({ sender }, ...given);
			if (wire.toMain === undefined) arrives();
			else wire.toMain.push(arrives);
		},
		on: (channel: string, listener: Listener) => {
			wire.page.set(channel, listener);
		},
	},
}));
vi.mock("../main/electron.js", () => ({ electron: {} }));

const { familyBridge } = await import("../preload/bridge.js");
const { answerCalls } = await import("../main/pageIpc.js");
const { changed, stateNow } = await import("../main/pageStates.js");

const ipc = fakeOf<Parameters<typeof answerCalls>[0]>("PageIpc", {
	handle: (channel: string, answer: Listener) => {
		wire.main.set(channel, answer);
	},
	on: (channel: string, listener: Listener) => {
		wire.main.set(channel, listener);
	},
});

const theWindow = { id: 1 } as Electron.WebContents;
const another = { id: 2 } as Electron.WebContents;

beforeEach(() => {
	wire.sender = theWindow;
});

const CALLS = family("test", {
	add: call<(left: number, right: number) => number>({
		heard: takes(["left", whole], ["right", whole]),
	}),
	reset: call<() => void>({ heard: nothing }),
	name: call<(name: string) => string>({
		heard: ([name]) => {
			if (typeof name !== "string") throw new Error("a name is text");
			return [name];
		},
	}),
	say: send<(word: string) => void>({ heard: takes(["word", text]) }),
	onSaid: push<string>(),
});

const reset = vi.fn();
const said = vi.fn();
answerCalls(ipc, CALLS, {
	add: (left, right) => left + right,
	reset,
	name: (name) => Promise.resolve(`${name}!`),
	say: (word) => {
		said(word);
	},
});
const page = familyBridge(CALLS);

describe("a call whose page goes on from what main showed by it", () => {
	const PANES = family("showing", {
		split: call<() => string>({ heard: nothing, afterSaid: true }),
		onTree: push<string>(),
	});

	it("is answered once the page has heard what main said before the answer", async () => {
		// What main says arrives in its order, later than any answer.
		const toPage: (() => void)[] = [];
		const says = (channel: string, value: unknown) => {
			toPage.push(() => wire.page.get(channel)?.({}, value));
		};
		answerCalls(
			ipc,
			SAID_CALLS,
			{
				askSaid: () => {
					says(SAID_CALLS.onSaid.channel, null);
				},
			},
			() => theWindow,
		);
		answerCalls(ipc, PANES, {
			split: () => {
				says(PANES.onTree.channel, "two panes");
				return "done";
			},
		});
		const showing = familyBridge(PANES);
		const heard: string[] = [];
		showing.onTree((tree) => heard.push(tree));
		const split = showing.split().then((answer) => heard.push(answer));
		await vi.waitFor(() => {
			expect(toPage).toHaveLength(2);
		});
		expect(heard).toEqual([]);
		for (const arrives of toPage) arrives();
		await split;
		expect(heard).toEqual(["two panes", "done"]);
	});
});

describe("a family declared once", () => {
	it("is what the page spells, answered by main under the same name", async () => {
		expect(Object.keys(page)).toEqual([
			"add",
			"reset",
			"name",
			"say",
			"onSaid",
		]);
		await expect(page.add(1, 2)).resolves.toBe(3);
		await expect(page.name("widget")).resolves.toBe("widget!");
	});

	it("rejects the page's promise with a cancelled call's failure, which main answered", async () => {
		const LOOKUPS = family("lookups", {
			find: call<() => string>({ heard: nothing }),
		});
		const stopped = cancelledFailure("検索はキャンセルされました。");
		answerCalls(
			fakeOf<Parameters<typeof answerCalls>[0]>("PageIpc", {
				handle: (channel: string) => {
					wire.main.set(channel, () => ({
						devhubCallCancelled: stopped.message,
					}));
				},
			}),
			LOOKUPS,
			{ find: () => "found" },
		);
		const failure: unknown = await familyBridge(LOOKUPS)
			.find()
			.catch((error: unknown) => error);
		expect(wireIn(failure)).toEqual(stopped.wire);
	});

	it("hears only what it declares", async () => {
		await (page.reset as (...given: unknown[]) => Promise<void>)("a stray");
		expect(reset).toHaveBeenCalledWith();
	});

	it("is refused before it is answered when what it was given is not that", async () => {
		await expect(page.name(7 as never)).rejects.toThrow("a name is text");
	});

	it("tells main what nobody answers", () => {
		expect(page.say("hello")).toBeUndefined();
		expect(said).toHaveBeenCalledWith("hello");
	});

	it("is told what main pushes, until it stops listening", () => {
		const heard = vi.fn();
		const stop = page.onSaid(heard);
		const pushed = wire.page.get(CALLS.onSaid.channel);
		pushed?.({}, "one");
		stop();
		pushed?.({}, "two");
		expect(heard.mock.calls).toEqual([["one"]]);
	});

	it("crosses on a channel named after its family and itself", () => {
		expect(Object.values(CALLS).map((one) => one.channel)).toEqual([
			"devhub:test:add",
			"devhub:test:reset",
			"devhub:test:name",
			"devhub:test:say",
			"devhub:test:onSaid",
		]);
	});
});

describe("who asks", () => {
	it("is nobody's but the window's document, where the family is its own", async () => {
		const WINDOWS = family(
			"windows",
			{
				ask: call<() => string>({ heard: nothing }),
				tell: send<() => void>({ heard: nothing }),
			},
			"window",
		);
		const told = vi.fn();
		answerCalls(
			ipc,
			WINDOWS,
			{
				ask: () => "answered",
				tell: () => {
					told();
				},
			},
			() => theWindow,
		);
		const bridge = familyBridge(WINDOWS);
		await expect(bridge.ask()).resolves.toBe("answered");
		bridge.tell();
		expect(told).toHaveBeenCalledTimes(1);

		const warned = vi.spyOn(console, "warn").mockReturnValue();
		wire.sender = another;
		await expect(bridge.ask()).rejects.toThrow("DevHub のウインドウからだけ");
		bridge.tell();
		expect(told).toHaveBeenCalledTimes(1);
		expect(warned).toHaveBeenCalledTimes(1);
		warned.mockRestore();

		const SETTINGS = family(
			"theSettings",
			{ ask: call<() => string>({ heard: nothing }) },
			"settings",
		);
		answerCalls(ipc, SETTINGS, { ask: () => "answered" }, () => another);
		const settings = familyBridge(SETTINGS);
		await expect(settings.ask()).resolves.toBe("answered");
		wire.sender = theWindow;
		await expect(settings.ask()).rejects.toThrow("DevHub の設定画面からだけ");
	});

	it("is told to the answer, before what was heard, where pages share the family", async () => {
		const PAGES = family(
			"pages",
			{
				mine: call<(word: string) => string>({ heard: takes(["word", text]) }),
			},
			"page",
		);
		answerCalls(ipc, PAGES, {
			mine: (asker, word) => `${String(asker.id)} ${word}`,
		});
		wire.sender = another;
		await expect(familyBridge(PAGES).mine("asks")).resolves.toBe("2 asks");
	});
});

describe("a region's family", () => {
	const REGION = family(
		"region",
		{
			ask: call<(word: string) => string>({ heard: takes(["word", text]) }),
			tell: send<(word: string) => void>({ heard: takes(["word", text]) }),
			onMoved: push<string>(),
		},
		"pageHost",
	);
	const asked = vi.fn();
	const told = vi.fn();
	answerCalls(
		ipc,
		REGION,
		{
			ask: (side, word) => `${side.workspaceId} ${word}`,
			tell: (side, word) => {
				told(side.workspaceId, word);
			},
		},
		(id, kind) => {
			asked(id, kind);
			return { workspaceId: `w${String(id)}` } as RegionInstance;
		},
	);
	const second = familyBridge(REGION, 2);

	it("says which instance asks, and its answer is given that instance", async () => {
		await expect(second.ask("asks")).resolves.toBe("w2 asks");
		expect(asked).toHaveBeenCalledWith(2, "pageHost");
		second.tell("says");
		expect(told).toHaveBeenCalledWith("w2", "says");
	});

	it("is told only what its own instance is", () => {
		const heard = vi.fn();
		second.onMoved(heard);
		const pushed = wire.page.get(REGION.onMoved.channel);
		pushed?.({}, 1, "the first's");
		pushed?.({}, 2, "its own");
		expect(heard.mock.calls).toEqual([["its own"]]);
	});
});

describe("a state", () => {
	/** A window's document, told in the order main says. */
	const page: Electron.WebContents = fakeOf<Electron.WebContents>(
		"WebContents",
		{
			send: (channel: string, ...said: unknown[]) =>
				wire.page.get(channel)?.({}, ...said),
			on: () => page,
			once: () => page,
			isDestroyed: () => false,
		},
	);
	/** A state of its own, that stands at `now`; `became` changes it, and says so. */
	const standing = (name: string, first: string | undefined) => {
		const STANDS = family(name, { onWord: state<string>() }, "window");
		let now = first;
		const answered = vi.fn(() => now);
		answerCalls(ipc, STANDS, { onWord: answered }, () => page);
		return {
			answered,
			became: async (word: string) => {
				now = word;
				changed(STANDS.onWord);
				await Promise.resolve();
			},
			/** A document that starts: its preload makes its bridge. */
			starts: () => familyBridge(STANDS),
		};
	};

	beforeEach(() => {
		wire.sender = page;
		wire.toMain = undefined;
	});

	it("is heard as it stands, then at each change, until who listens stops", async () => {
		const { became, starts } = standing("heard", "one");
		const heard = vi.fn();
		const stop = starts().onWord(heard);
		await became("two");
		stop();
		await became("three");
		expect(heard.mock.calls).toEqual([["one"], ["two"]]);
	});

	it("misses no change main said before it heard who listens, and none after", async () => {
		const { became, starts } = standing("ordered", "one");
		const heard = vi.fn();
		const arriving: (() => void)[] = (wire.toMain = []);
		starts().onWord(heard);
		await became("two");
		await became("three");
		// Main hears it only now: what it says stands is the newest it said.
		for (const arrives of arriving) arrives();
		await became("four");
		expect(heard.mock.calls).toEqual([["three"], ["four"]]);
	});

	it("is not heard by who stopped before it came", () => {
		const { starts } = standing("stopped", "one");
		const heard = vi.fn();
		const arriving: (() => void)[] = (wire.toMain = []);
		starts().onWord(heard)();
		for (const arrives of arriving) arrives();
		expect(heard).not.toHaveBeenCalled();
	});

	it("is asked of main once by a document, whose later parts hear the newest", async () => {
		const { answered, became, starts } = standing("shared", "one");
		const bridge = starts();
		bridge.onWord(() => undefined)();
		await became("two");
		const heard = vi.fn();
		const stopped = vi.fn();
		bridge.onWord(heard);
		bridge.onWord(stopped)();
		// Never before it has been given the way to stop.
		expect(heard).not.toHaveBeenCalled();
		await Promise.resolve();
		await became("three");
		expect(heard.mock.calls).toEqual([["two"], ["three"]]);
		expect(stopped).not.toHaveBeenCalled();
		// As it was asked, and at each change: not for a later part.
		expect(answered).toHaveBeenCalledTimes(3);
	});

	it("is heard as it stands by then in a document that starts over", async () => {
		const { became, starts } = standing("again", "one");
		starts().onWord(() => undefined);
		await became("two");
		const heard = vi.fn();
		starts().onWord(heard);
		expect(heard.mock.calls).toEqual([["two"]]);
	});

	it("says nothing until there is something to say", async () => {
		const { became, starts } = standing("none", undefined);
		const heard = vi.fn();
		starts().onWord(heard);
		expect(heard).not.toHaveBeenCalled();
		await became("one");
		expect(heard.mock.calls).toEqual([["one"]]);
	});

	it("is the window's document's alone, where the family is the window's", () => {
		const { answered, starts } = standing("refused", "one");
		const warned = vi.spyOn(console, "warn").mockReturnValue();
		wire.sender = another;
		const heard = vi.fn();
		starts().onWord(heard);
		expect(heard).not.toHaveBeenCalled();
		expect(answered).not.toHaveBeenCalled();
		expect(warned).toHaveBeenCalledTimes(1);
		warned.mockRestore();
	});

	it("is kept for a phone's stream, when it is a phone's too", () => {
		const PHONES = family("phonesToo", {
			onWord: state<string>({ phone: "hears" }),
			onOwn: state<string>(),
		});
		let word = "one";
		answerCalls(ipc, PHONES, { onWord: () => word, onOwn: () => "own" });
		expect(stateNow(PHONES.onWord.channel)).toBe("one");
		word = "two";
		expect(stateNow(PHONES.onWord.channel)).toBe("two");
		expect(() => stateNow(PHONES.onOwn.channel)).toThrow(/nothing answers/u);
	});

	it("is each region's own, told through the window's document by its instance", async () => {
		const SIDES = family("sides", { onWord: state<string>() }, "pageHost");
		const document = fakeOf<Electron.WebContents>("WebContents", {
			isDestroyed: () => false,
			send: (channel: string, ...said: unknown[]) => {
				const parts =
					channel === DOCUMENT_BATCH_CHANNEL
						? (said[0] as [string, unknown[]][])
						: [[channel, said] as const];
				for (const [to, args] of parts) wire.page.get(to)?.({}, ...args);
			},
		});
		const outbox = new DocumentOutbox(() => document);
		const regions = new RegionInstances(() => outbox);
		regions.sync("pageHost", [aWorkspaceId("a"), aWorkspaceId("b")]);
		const [a, b] = regions.list("pageHost") as [RegionInstance, RegionInstance];
		const words: Record<string, string> = { a: "one", b: "uno" };
		answerCalls(
			ipc,
			SIDES,
			{ onWord: ({ workspaceId }) => words[workspaceId] },
			(id, kind) => regions.get(id, kind),
		);
		const [first, second] = [vi.fn(), vi.fn()];
		familyBridge(SIDES, a.id).onWord(first);
		familyBridge(SIDES, b.id).onWord(second);
		await Promise.resolve();
		words.a = "two";
		words.b = "dos";
		changed(SIDES.onWord, a);
		await Promise.resolve();
		expect(first.mock.calls).toEqual([["one"], ["two"]]);
		expect(second.mock.calls).toEqual([["uno"]]);
		changed(SIDES.onWord);
		await Promise.resolve();
		expect(first).toHaveBeenCalledTimes(2);
		expect(second.mock.calls).toEqual([["uno"], ["dos"]]);
		// Each in one turn: both are told.
		words.a = "three";
		words.b = "tres";
		changed(SIDES.onWord, a);
		changed(SIDES.onWord, b);
		await Promise.resolve();
		expect(first).toHaveBeenLastCalledWith("three");
		expect(second).toHaveBeenLastCalledWith("tres");
		regions.sync("pageHost", [aWorkspaceId("a")]);
		words.b = "cuatro";
		changed(SIDES.onWord);
		await Promise.resolve();
		expect(second).toHaveBeenCalledTimes(3);
	});
});

/** What the typecheck refuses: never run. */
export function refusedByTheTypes(): void {
	// @ts-expect-error every call and send is answered
	answerCalls(ipc, CALLS, { reset, name: String, add: () => 0 });
	// @ts-expect-error an answer is of the call's type
	const wrong: FamilyAnswers<typeof CALLS>["add"] = () => "3";
	// @ts-expect-error a send's answer is over when it returns
	const late: FamilyAnswers<typeof CALLS>["say"] = () => Promise.resolve();
	const WINDOWS = family(
		"windows",
		{ ask: call<() => void>({ heard: nothing }) },
		"window",
	);
	const BOTH = family("both", {
		ask: call<() => void>({ heard: nothing }),
		onSaid: push<string>(),
	});
	// @ts-expect-error the window's own family is answered knowing the window
	answerCalls(ipc, WINDOWS, { askSaid: () => undefined });
	// @ts-expect-error a push is main's to say
	answerCalls(ipc, BOTH, { askSaid: () => undefined, onSaid: () => undefined });
	// @ts-expect-error what is heard is what the call is given
	call<(pid: number) => void>({ heard: ([pid]) => [String(pid)] });
	const REGIONS = family(
		"regions",
		{ ask: call<() => void>({ heard: nothing }) },
		"editor",
	);
	// @ts-expect-error a region's bridge is one instance's
	familyBridge(REGIONS);
	// @ts-expect-error and only a region has instances
	familyBridge(CALLS, 1);
	// @ts-expect-error a region's family is answered knowing the instances
	answerCalls(ipc, REGIONS, { askSaid: () => undefined });
	const PHONES = family("phones", {
		read: call<() => void>({ heard: nothing, phone: "reads" }),
		own: call<() => void>({ heard: nothing }),
		onWord: state<string>({ phone: "hears" }),
		onKept: state<string>(),
		onSaid: push<string>(),
	});
	const phone: PhonePart<typeof PHONES> = familyBridge(PHONES);
	void phone.read();
	phone.onWord(() => undefined);
	// @ts-expect-error a call that does not say so is not the phone's
	void phone.own;
	// @ts-expect-error nor is a state
	void phone.onKept;
	// @ts-expect-error nor is any push
	void phone.onSaid;
	const asks = call<() => void>({ heard: nothing, phone: "acts" });
	// @ts-expect-error who asks is no phone
	family("mine", { asks }, "window");
	const STREAMS = family("streams", { asks }, "stream");
	// @ts-expect-error what a phone's stream is asked is answered knowing it
	answerCalls(ipc, STREAMS, { asks: (stream: string) => void stream });
	const hears = state<string>({ phone: "hears" });
	// @ts-expect-error nor is who is told
	family("told", { hears }, "pageHost");
	const STANDS = family("stands", { onWord: state<string>() });
	// @ts-expect-error a state is answered: it stands before it changes
	answerCalls(ipc, STANDS, {});
	// @ts-expect-error at once: a change could overtake an answer waited for
	answerCalls(ipc, STANDS, { onWord: () => Promise.resolve("one") });
	void wrong;
	void late;
}
