/**
 * The window's questions queue: one asked while another stands takes
 * nobody's place, and a sheet main takes down is nobody's answer.
 */

import {
	anAgentId,
	aWorkspaceId,
	aConfirmationId,
} from "../../model/ids.testKit.js";
import type { AgentId } from "../../model/ids.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModalRequest, OpenModal } from "../../ipc/modals.js";
import { TYPING_QUIET_MS } from "../../model/quiet.js";
import { Modals } from "./modals.js";
import { anAct } from "../questions/questions.testKit.js";
import { PICKER_CALLS } from "../../ipc/picker.js";
import { heardOf } from "../pageStates.testKit.js";

function modals(): {
	readonly modals: Modals;
	sent(): readonly OpenModal[];
	/** What had been put up each time the window came forward for it. */
	readonly forward: string[];
	/** What is told of each to a person who is in another app. */
	readonly away: (string | undefined)[];
	/** The window as it is when asked: what has the keys, and whether it is in front. */
	readonly window: { pageHasKeys: boolean; inFront: boolean };
} {
	const window = { pageHasKeys: false, inFront: true };
	const forward: string[] = [];
	const away: (string | undefined)[] = [];
	const made = new Modals({
		modalsChanged: () => undefined,
		keysStay: () => !window.pageHasKeys,
		inFront: () => window.inFront,
		comeForward: (words) => {
			forward.push(sent().at(-1)?.request.kind ?? "nothing");
			away.push(words?.body);
		},
	});
	const told = heardOf(PICKER_CALLS.onModals, () => made.shown());
	const sent = () => told().at(-1) ?? [];
	return { modals: made, sent, forward, away, window };
}

const question = (title: string) => ({
	title,
	question: "",
	rows: [{ label: "はい" }, { label: "いいえ" }],
});

async function settledNow<T>(promise: Promise<T>): Promise<T | "waiting"> {
	return Promise.race([
		promise,
		new Promise<"waiting">((resolve) => {
			setTimeout(() => {
				resolve("waiting");
			}, 0);
		}),
	]);
}

describe("the window's questions", () => {
	it("a question asked while another stands waits behind it, and answers nothing", async () => {
		const { modals: made, sent } = modals();
		const first = made.ask(question("first"), anAct());
		const second = made.ask(question("second"), anAct());

		// The first is neither closed nor answered by the second's arrival.
		expect(await settledNow(first.answer)).toBe("waiting");
		expect(made.openModals().map((one) => one.id)).toEqual([
			first.id,
			second.id,
		]);
		// One question on screen: the oldest.
		expect(sent().map((one) => one.id)).toEqual([first.id]);

		made.closeModal(first.id, 1);
		expect(await first.answer).toBe(1);
		expect(await settledNow(second.answer)).toBe("waiting");
		expect(sent().map((one) => one.id)).toEqual([second.id]);

		made.closeModal(second.id, 0);
		expect(await second.answer).toBe(0);
		expect(made.isAsking()).toBe(false);
	});

	it("the person closing a question with no row is -1; main taking it down is no answer", async () => {
		const { modals: made } = modals();
		const dismissed = made.ask(question("dismissed"), anAct());
		made.closeModal(dismissed.id);
		expect(await dismissed.answer).toBe(-1);

		const withdrawn = made.ask(question("withdrawn"), anAct());
		made.withdraw(withdrawn.id);
		expect(await withdrawn.answer).toBeUndefined();
	});

	it("a question waiting behind another can be withdrawn before it is ever drawn", async () => {
		const { modals: made, sent } = modals();
		const first = made.ask(question("first"), anAct());
		const second = made.ask(question("second"), anAct());
		made.withdraw(second.id);
		expect(await second.answer).toBeUndefined();
		expect(sent().map((one) => one.id)).toEqual([first.id]);
		expect(await settledNow(first.answer)).toBe("waiting");
	});

	it("a sheet that is no question is still one per subject: opened again, it replaces itself", () => {
		const { modals: made, sent } = modals();
		made.openModal({ kind: "chord-help", rows: [] });
		made.openModal({ kind: "chord-help", rows: [] });
		expect(made.openModals()).toHaveLength(1);
		// And it is drawn beside a question, not queued behind it.
		const asked = made.ask(question("q"), anAct());
		expect(sent().map((one) => one.request.kind)).toEqual([
			"chord-help",
			"quick-pick",
		]);
		made.withdraw(asked.id);
	});
});

describe("a question asked again", () => {
	const stop = (agentId: AgentId, asked: string): ModalRequest => ({
		kind: "close-confirmation",
		confirmationId: aConfirmationId(asked),
		purpose: { kind: "agent_close", agentId },
	});

	it("is the sheet that stands, up to date, put before the person", () => {
		const { modals: made, sent, forward } = modals();
		const first = made.openModal(stop(anAgentId("a1"), "c1"), anAct());
		expect(made.openModal(stop(anAgentId("a1"), "c2"), anAct())).toBe(first);
		expect(sent()).toEqual([
			{ id: first, request: stop(anAgentId("a1"), "c2"), again: 1 },
		]);
		expect(forward).toHaveLength(2);
	});

	it("of another Agent is another", () => {
		const { modals: made, sent } = modals();
		const first = made.openModal(stop(anAgentId("a1"), "c1"), anAct());
		const second = made.openModal(stop(anAgentId("a2"), "c2"), anAct());
		expect(second).not.toBe(first);
		expect(sent().map((one) => one.id)).toEqual([second]);
	});

	it("goes with its Agent, and nothing else does", () => {
		const { modals: made, sent } = modals();
		made.openModal(stop(anAgentId("a1"), "c1"), anAct());
		made.openModal({ kind: "tab-picker" });
		made.subjectsAre({ agent: () => true, workspace: () => false });
		expect(sent()).toHaveLength(2);
		made.subjectsAre({ agent: () => false, workspace: () => true });
		expect(sent().map((one) => one.request.kind)).toEqual(["tab-picker"]);
	});

	it("answers where it stands to a key pressed behind it; a list a key opened, and one that waits for the keys, do not", () => {
		const { modals: made, sent } = modals();
		made.openModal({ kind: "tab-picker" });
		expect(made.standsBefore()).toBe(false);
		const waits = made.ask(question("an Agent's"), undefined);
		made.withdraw(sent()[0]!.id);
		expect(sent()[0]?.waits).toBeDefined();
		made.withdraw(waits.id);
		expect(made.standsBefore()).toBe(false);
		made.ask(question("theirs"), anAct());
		expect(made.standsBefore()).toBe(true);
		expect(sent()[0]?.again).toBe(1);
	});
});

describe("the window, as something is put up in it", () => {
	it("comes forward for what only the person's own act puts up, once it is drawn", () => {
		const { modals: made, forward } = modals();
		made.openModal({ kind: "workspace-picker" });
		void made.choose({ kind: "recently-closed", rows: [] });
		made.openWatched(
			{ kind: "notification-history", rows: [] },
			anAct(),
			() => undefined,
		);
		void made.ask(question("mine"), anAct());
		expect(forward).toEqual([
			"workspace-picker",
			"recently-closed",
			"notification-history",
			"quick-pick",
		]);
	});

	it("is given what a question asks, for a person in another app; nothing for a list their key opened", () => {
		const { modals: made, away } = modals();
		void made.ask(question("ワークスペースを作り直しますか？"), anAct());
		void made.ask(
			{ ...question("Editor"), question: "名前は？\n\nあとで変えられます。" },
			anAct(),
		);
		made.openModal(
			{
				kind: "worktree-close",
				workspaceId: aWorkspaceId("w1"),
				label: "alpha",
				root: "~/src/alpha",
			},
			anAct(),
		);
		made.openModal(
			{
				kind: "close-confirmation",
				confirmationId: aConfirmationId("c1"),
				purpose: { kind: "agent_close", agentId: anAgentId("a1") },
			},
			anAct(),
		);
		made.openModal(
			{
				kind: "cookie-import",
				importId: "i1",
				source: "Google Chrome",
				sites: [],
				same: 0,
				keptOut: undefined,
			},
			anAct(),
		);
		made.openModal({ kind: "workspace-picker" });
		expect(away).toEqual([
			"答えを待っています: ワークスペースを作り直しますか？",
			"答えを待っています: 名前は？ あとで変えられます。",
			"答えを待っています: 「alpha」を閉じますか？",
			"答えを待っています: このエージェントを閉じますか？",
			"答えを待っています: ブラウザの Cookie とパスワードを取り込む",
			undefined,
		]);
	});

	it("stays where it is for what an Agent or DevHub puts up, and as a sheet is redrawn or taken down", () => {
		const { modals: made, forward } = modals();
		const asked = made.ask(question("an Agent's"), undefined);
		made.openWatched(
			{ kind: "trust-review", review: { sheetId: "b1", entries: [] } },
			undefined,
			() => undefined,
		);
		expect(forward).toEqual([]);

		const picker = made.openModal({ kind: "workspace-picker" });
		forward.length = 0;
		made.updateModal(asked.id, { kind: "quick-pick", ...question("again") });
		made.withdraw(picker);
		expect(forward).toEqual([]);
	});
});

describe("a question that comes up by itself", () => {
	const TRUST: ModalRequest = {
		kind: "trust-review",
		review: { sheetId: "b1", entries: [] },
	};
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("is drawn, and has the keyboard only once no key was pressed for a while", () => {
		const { modals: made, sent } = modals();
		made.openWatched(TRUST, undefined, () => undefined);
		expect(sent()).toMatchObject([{ request: TRUST, waits: "stay" }]);
		// "hello there" and Return, as it came up: none of it is its.
		for (const _ of "hello there\n") {
			vi.advanceTimersByTime(TYPING_QUIET_MS - 1);
			expect(made.isAsking()).toBe(false);
			expect(made.dropsKeys()).toBe(false);
			made.keyPressed();
		}
		expect(made.isAsking()).toBe(false);
		vi.advanceTimersByTime(TYPING_QUIET_MS);
		expect(made.isAsking()).toBe(true);
		expect(sent()[0]).not.toHaveProperty("waits");
	});

	it("has it at once where the person's act put it up", () => {
		const { modals: made, sent } = modals();
		void made.ask(question("mine"), anAct());
		expect(made.isAsking()).toBe(true);
		expect(sent()[0]).not.toHaveProperty("waits");
	});

	it("keeps waiting as it is redrawn", () => {
		const { modals: made, sent } = modals();
		const id = made.openWatched(TRUST, undefined, () => undefined);
		made.updateModal(id, TRUST);
		expect(sent()).toMatchObject([{ waits: "stay" }]);
		expect(made.isAsking()).toBe(false);
	});

	it("leaves the keys to the sheet the person is in", () => {
		const { modals: made, sent } = modals();
		made.openModal({ kind: "workspace-picker" });
		made.openWatched(TRUST, undefined, () => undefined);
		expect(made.isAsking()).toBe(true);
		expect(made.dropsKeys()).toBe(false);
		expect(sent().map((one) => one.waits)).toEqual([undefined, "stay"]);
	});

	it("waits for a person in another window until they are back, and from then", () => {
		const { modals: made, window } = modals();
		window.inFront = false;
		made.openWatched(TRUST, undefined, () => undefined);
		vi.advanceTimersByTime(TYPING_QUIET_MS * 10);
		expect(made.isAsking()).toBe(false);
		window.inFront = true;
		made.cameInFront();
		vi.advanceTimersByTime(TYPING_QUIET_MS - 1);
		expect(made.isAsking()).toBe(false);
		vi.advanceTimersByTime(1);
		expect(made.isAsking()).toBe(true);
	});

	it("never takes the keyboard from a composition, however long", () => {
		const { modals: made } = modals();
		made.compositionChanged(true);
		made.openWatched(TRUST, undefined, () => undefined);
		vi.advanceTimersByTime(TYPING_QUIET_MS * 10);
		made.keyPressed();
		vi.advanceTimersByTime(TYPING_QUIET_MS * 10);
		expect(made.isAsking()).toBe(false);
		made.compositionChanged(false);
		vi.advanceTimersByTime(TYPING_QUIET_MS);
		expect(made.isAsking()).toBe(true);
	});

	it("has it as soon as the person presses something of it", () => {
		const { modals: made } = modals();
		made.openWatched(TRUST, undefined, () => undefined);
		made.pressed();
		expect(made.isAsking()).toBe(true);
	});

	it("drops the keys of a browser's page, which cannot keep them under it", () => {
		const { modals: made, window, sent } = modals();
		window.pageHasKeys = true;
		made.openWatched(TRUST, undefined, () => undefined);
		// The document takes the focus for it: the page is not to have it again.
		expect(sent()).toMatchObject([{ waits: "dropped" }]);
		// Placed off the page at once, and nobody's until it is quiet.
		window.pageHasKeys = false;
		expect(made.isAsking()).toBe(true);
		expect(made.dropsKeys()).toBe(true);
		vi.advanceTimersByTime(TYPING_QUIET_MS);
		expect(made.isAsking()).toBe(true);
		expect(made.dropsKeys()).toBe(false);
	});

	it("is every question that had to wait its turn: the Return of the answer before is not its, nor what is under them", () => {
		const { modals: made, sent } = modals();
		const first = made.ask(question("first"), anAct());
		void made.ask(question("second"), anAct());
		made.closeModal(first.id, 0);
		expect(sent()).toMatchObject([
			{ request: { title: "second" }, waits: "dropped" },
		]);
		expect(made.dropsKeys()).toBe(true);
		vi.advanceTimersByTime(TYPING_QUIET_MS);
		expect(made.dropsKeys()).toBe(false);
		expect(made.isAsking()).toBe(true);
	});

	it("is over when it is taken down before it had the keyboard", () => {
		const { modals: made } = modals();
		const id = made.openWatched(TRUST, undefined, () => undefined);
		made.withdraw(id);
		vi.advanceTimersByTime(TYPING_QUIET_MS * 2);
		expect(made.isAsking()).toBe(false);
	});
});

describe("what comes of the person's act", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("is theirs until they press another key", () => {
		const { modals: made } = modals();
		made.keyPressed();
		const act = made.act();
		expect(act.theirs()).toBe(true);
		made.keyPressed();
		expect(act.theirs()).toBe(false);
	});

	it("waits for the keys where a key was pressed before it was up, as what comes by itself", () => {
		const { modals: made, sent, forward } = modals();
		const act = made.act();
		made.keyPressed();
		made.openModal(
			{
				kind: "close-confirmation",
				confirmationId: aConfirmationId("c1"),
				purpose: { kind: "agent_close", agentId: anAgentId("a1") },
			},
			act,
		);
		expect(made.isAsking()).toBe(false);
		expect(sent()).toMatchObject([{ waits: "stay" }]);
		expect(forward).toEqual([]);
	});

	it("is theirs again once they answered a question of it: the next one has the keys at once", async () => {
		const { modals: made } = modals();
		const act = made.act();
		made.keyPressed();
		const first = made.ask(question("first"), act);
		vi.advanceTimersByTime(TYPING_QUIET_MS);
		// The Return that answers it.
		made.keyPressed();
		made.closeModal(first.id, 0);
		await first.answer;
		void made.ask(question("next"), act);
		expect(made.isAsking()).toBe(true);
		expect(made.dropsKeys()).toBe(false);
	});

	it("is not theirs for having the question taken down by main", () => {
		const { modals: made } = modals();
		const act = made.act();
		const first = made.ask(question("first"), act);
		made.keyPressed();
		made.withdraw(first.id);
		expect(act.theirs()).toBe(false);
	});
});
