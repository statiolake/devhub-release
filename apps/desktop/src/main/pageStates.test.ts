/** A state's change is told by reading it again, once a turn, to who listens (`pageStates.ts`). */

import { loopTurn } from "../model/waiting.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { state } from "../ipc/calls.js";
import {
	changed,
	isStateChannel,
	onPhoneState,
	PageState,
	sayThrough,
	stateNow,
} from "./pageStates.js";
import { resetLifecycleForTests, shutdown } from "./shell/lifecycle.js";
import { fakeOf } from "../model/fake.testKit.js";

const STATE = { ...state<unknown>({ phone: "hears" }), channel: "test:onIt" };

/** A page, with what it was sent and what ends its listening. */
function aPage() {
	const ends = new Map<string, () => void>();
	const sent: unknown[] = [];
	const page = {
		send: (_channel: string, value: unknown) => sent.push(value),
		on: (event: string, end: () => void) => ends.set(event, end),
		once: (event: string, end: () => void) => ends.set(event, end),
		isDestroyed: () => false,
	};
	return {
		page: fakeOf<Electron.WebContents>("WebContents", page),
		sent,
		ends,
	};
}

function aState(first: unknown, aside?: string) {
	const now = { it: first };
	const read = vi.fn(() => now.it);
	const failed = vi.fn();
	const made = new PageState(STATE.channel, read, true, failed, aside);
	return { now, read, failed, made };
}

const turn = () => Promise.resolve();

afterEach(() => {
	resetLifecycleForTests();
});

describe("a state main tells its pages", () => {
	it("is read once a turn, as the turn ends, however often it changed and whoever listens", async () => {
		const { now, read, made } = aState("one");
		const [a, b] = [aPage(), aPage()];
		made.listen(a.page, undefined);
		made.listen(b.page, undefined);
		read.mockClear();
		now.it = "two";
		changed(STATE);
		now.it = "three";
		changed(STATE);
		expect(a.sent).toEqual(["one"]);
		await turn();
		expect([a.sent, b.sent]).toEqual([
			["one", "three"],
			["one", "three"],
		]);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it("is not told again while it says the same, the field it sets aside apart", async () => {
		const { now, made } = aState({ revision: 1, word: "one" }, "revision");
		const { page, sent } = aPage();
		made.listen(page, undefined);
		now.it = { revision: 2, word: "one" };
		changed(STATE);
		await turn();
		expect(sent).toHaveLength(1);
		// Whoever asks meanwhile has the one that was told.
		expect(stateNow(STATE.channel)).toEqual({ revision: 1, word: "one" });
		now.it = { revision: 3, word: "two" };
		changed(STATE);
		await turn();
		expect(sent.at(-1)).toEqual({ revision: 3, word: "two" });
	});

	it("is told a page that starts over anew, and one that is gone never", async () => {
		const { now, made } = aState("one");
		const { page, sent, ends } = aPage();
		made.listen(page, undefined);
		ends.get("did-navigate")!();
		now.it = "two";
		changed(STATE);
		await turn();
		expect(sent).toEqual(["one"]);
		made.listen(page, undefined);
		expect(sent).toEqual(["one", "two"]);
		ends.get("destroyed")!();
		now.it = "three";
		changed(STATE);
		await turn();
		expect(sent).toHaveLength(2);
	});

	it("goes with what else the turn says to a page that has an outbox, as it stands when that is sent", () => {
		const { now, made } = aState("one");
		const { page, sent } = aPage();
		const held = new Map<string, () => unknown>();
		sayThrough(page, { state: (channel, read) => held.set(channel, read) });
		made.listen(page, undefined);
		changed(STATE);
		now.it = "two";
		changed(STATE);
		expect(sent).toEqual(["one"]);
		const read = held.get(STATE.channel)!;
		expect(read()).toBe("two");
		expect(read()).toBeUndefined();
	});

	it("reaches a phone too, and nobody once the pages are closed", async () => {
		const { now, made } = aState("one");
		const { page, sent } = aPage();
		const phone = vi.fn();
		const stop = onPhoneState(phone);
		made.listen(page, undefined);
		changed(STATE);
		await turn();
		changed(STATE);
		await turn();
		expect(phone.mock.calls).toEqual([[STATE.channel, "one"]]);
		await shutdown(
			{ stopping: [], stopped: [] },
			{ log: () => undefined, warn: () => undefined, deadlineMs: 60_000 },
		);
		now.it = "two";
		changed(STATE);
		await turn();
		expect(phone).toHaveBeenCalledTimes(1);
		expect(sent).toEqual(["one"]);
		stop();
	});

	it("never reaches a phone where it is not said to be a phone's", async () => {
		const own = { ...state<string>(), channel: "test:onOwn" };
		const phone = vi.fn();
		const stop = onPhoneState(phone);
		let word = "one";
		const { page, sent } = aPage();
		new PageState(own.channel, () => word, false, vi.fn()).listen(
			page,
			undefined,
		);
		word = "not for the phone";
		changed(own);
		await turn();
		expect(sent).toEqual(["one", "not for the phone"]);
		expect(phone).not.toHaveBeenCalled();
		expect(() => stateNow(own.channel)).toThrow(/nothing answers/u);
		stop();
	});

	it("says a reading that throws, and tells the next one", async () => {
		const { now, read, failed, made } = aState("one");
		const { page, sent } = aPage();
		made.listen(page, undefined);
		const broken = new Error("broken");
		read.mockImplementationOnce(() => {
			throw broken;
		});
		changed(STATE);
		await turn();
		expect(failed).toHaveBeenCalledWith(STATE.channel, broken);
		now.it = "two";
		changed(STATE);
		await turn();
		expect(sent).toEqual(["one", "two"]);
	});

	it("changes unheard while nobody answers it", () => {
		const nobodys = { ...state<string>(), channel: "test:onNobodys" };
		expect(() => {
			changed(nobodys);
		}).not.toThrow();
		expect(isStateChannel(nobodys.channel)).toBe(false);
	});

	/** A state that is read from elsewhere, each reading ended by the test. */
	function aReadState() {
		const readings: PromiseWithResolvers<unknown>[] = [];
		const failed = vi.fn();
		const made = new PageState(
			STATE.channel,
			() => {
				const reading = Promise.withResolvers<unknown>();
				readings.push(reading);
				return reading.promise;
			},
			false,
			failed,
		);
		return { readings, failed, made };
	}

	it("that is waited for is read one at a time, and what a change overtook is never told", async () => {
		const { readings, made } = aReadState();
		const { page, sent } = aPage();
		made.listen(page, undefined);
		expect(sent).toEqual([]);
		changed(STATE);
		changed(STATE);
		await loopTurn();
		expect(readings).toHaveLength(1);
		readings[0]!.resolve("before the change");
		await loopTurn();
		expect(sent).toEqual([]);
		expect(readings).toHaveLength(2);
		readings[1]!.resolve("after it");
		await loopTurn();
		expect(sent).toEqual(["after it"]);
		// The same again is not told, and nothing more is read.
		changed(STATE);
		await loopTurn();
		readings[2]!.resolve("after it");
		await loopTurn();
		expect(sent).toEqual(["after it"]);
		expect(readings).toHaveLength(3);
	});

	it("that is waited for says a reading that failed, and tells no page that is gone", async () => {
		const { readings, failed, made } = aReadState();
		const { page, sent, ends: gone } = aPage();
		made.listen(page, undefined);
		readings[0]!.reject(new Error("no"));
		await loopTurn();
		expect(failed).toHaveBeenCalledWith(STATE.channel, new Error("no"));
		expect(readings).toHaveLength(1);
		changed(STATE);
		await loopTurn();
		gone.get("destroyed")!();
		readings[1]!.resolve("late");
		await loopTurn();
		expect(sent).toEqual([]);
	});
});
