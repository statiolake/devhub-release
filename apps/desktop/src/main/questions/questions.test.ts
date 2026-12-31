import { CANCELLED, lineTyped, rowPicked } from "../../ipc/quickPick.js";
import { HandClock } from "../../model/clock.testKit.js";
import { anAgentId, aPaneId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
	askForPage,
	typedAnswer,
	THE_PERSON,
	TYPED,
	whyUnanswered,
	WINDOW_ONLY,
	wordOf,
} from "./questions.js";
import { anAct, questionsFor } from "./questions.testKit.js";

const rows = [
	{ word: "keep", label: "残す" },
	{ word: "drop", label: "消す" },
] as const;
const asked = {
	who: { kind: "named", name: "エージェント fix-login" },
	what: "消す",
	title: "確認",
	question: "消しますか？",
	rows,
	cliRefusal: undefined,
	act: undefined,
} as const;

describe("a question", () => {
	it("is answered with the word of the row the person picked, and the window sees no word", async () => {
		const { questions, drawn } = questionsFor(() =>
			Promise.resolve(rowPicked(1)),
		);
		const { answer } = questions.put(asked);
		expect(await answer).toEqual({ kind: "answered", word: "drop" });
		expect(drawn[0]?.rows).toEqual([{ label: "残す" }, { label: "消す" }]);
		expect(questions.standing()).toEqual([]);
	});

	it("closed without a pick is the person's; one nobody answered is not", async () => {
		const closed = questionsFor(() => Promise.resolve(CANCELLED));
		expect(await closed.questions.put(asked).answer).toEqual({
			kind: "dismissed",
		});

		const time = new HandClock();
		const waiting = questionsFor(undefined, time);
		const late = waiting.questions.put({ ...asked, timeoutMs: 90_000 });
		time.advance(90_000);
		const answer = await late.answer;
		expect(answer).toEqual({
			kind: "unanswered",
			why: "timed-out",
			afterMs: 90_000,
		});
		expect(wordOf(answer)).toBeUndefined();
		expect(answer.kind === "unanswered" && whyUnanswered(answer)).toBe(
			"90 秒のあいだ誰も質問に答えなかった",
		);
		expect(waiting.taken()).toBe(1);
	});

	it("goes with its asker, on screen or not yet put up", async () => {
		const { questions, drawn, taken } = questionsFor();
		const gone = new AbortController();
		const standing = questions.put({ ...asked, gone: gone.signal });
		gone.abort();
		expect(await standing.answer).toEqual({ kind: "unanswered", why: "gone" });
		expect(taken()).toBe(1);
		const after = questions.put({ ...asked, gone: gone.signal });
		expect(await after.answer).toEqual({ kind: "unanswered", why: "gone" });
		expect(drawn).toHaveLength(1);
	});

	it("waits as long as it takes when no limit is said", () => {
		const time = new HandClock();
		questionsFor(undefined, time).questions.put(asked);
		expect(time.waits).toEqual([]);
	});

	it("is answered by its word from outside the window, once, and by no other word", async () => {
		const { questions, taken } = questionsFor();
		const { id, answer } = questions.put(asked);
		expect(questions.answer(id, { word: "burn" })).toBe(false);
		expect(questions.answer(id, { word: "keep" })).toBe(true);
		expect(await answer).toEqual({ kind: "answered", word: "keep" });
		expect(taken()).toBe(1);
		expect(questions.answer(id, { word: "keep" })).toBe(false);
	});

	it("takes the rows that arrive while it stands, and their words", async () => {
		const { questions, drawn } = questionsFor();
		const { id, answer } = questions.put<string>({
			...asked,
			later: Promise.resolve([{ word: "later", label: "あとから" }]),
		});
		await Promise.resolve();
		await Promise.resolve();
		expect(drawn[0]?.rows).toHaveLength(3);
		questions.answer(id, { word: "later" });
		expect(wordOf(await answer)).toBe("later");
	});

	it("refuses one word on two rows: the answer would name neither", () => {
		const { questions } = questionsFor();
		expect(() => questions.put({ ...asked, rows: [rows[0], rows[0]] })).toThrow(
			/one word on two rows/u,
		);
	});

	it("the person's own act is asked in the window, and only the window answers it", async () => {
		const { questions } = questionsFor(() =>
			Promise.resolve(lineTyped("build")),
		);
		const typing = questions.ask({
			act: questions.act(),
			title: "タブの名前",
			question: "",
			rows: [],
			input: { default: "" },
		});
		expect(questions.standing()).toMatchObject([
			{
				id: "q1",
				who: THE_PERSON,
				what: "タブの名前",
				cliRefusal: WINDOW_ONLY,
			},
		]);
		const answer = await typing;
		expect(answer).toEqual({ kind: "answered", word: TYPED, text: "build" });
		expect(typedAnswer(answer)).toBe("build");
	});
});

describe("a question about panes", () => {
	const close = {
		who: THE_PERSON,
		act: anAct(),
		workspaceId: aWorkspaceId("w1"),
		about: { kind: "panes", ids: [aPaneId("rpane0001"), aPaneId("rpane0002")] },
		what: "閉じる",
		title: "閉じる",
		question: "",
		rows: [{ word: "close", label: "閉じる" }],
		cliRefusal: undefined,
	} as const;

	it("asked again by the person is the one that stands; of other panes, in another Workspace, or by an Agent, another", async () => {
		const { questions, drawn, again } = questionsFor();
		const { id } = questions.put(close);
		const second = questions.put(close);
		expect(second.id).toBe(id);
		expect(await second.answer).toEqual({
			kind: "unanswered",
			why: "standing",
		});
		expect(again).toEqual(["0"]);
		expect(drawn).toHaveLength(1);
		questions.put({
			...close,
			about: { kind: "panes", ids: [aPaneId("rpane0003")] },
		});
		questions.put({ ...close, workspaceId: aWorkspaceId("w2") });
		questions.put({
			...close,
			who: { kind: "named", name: "fix-login" },
			act: undefined,
		});
		questions.put({
			...close,
			who: { kind: "named", name: "fix-login" },
			act: undefined,
		});
		expect(questions.standing()).toHaveLength(5);
	});

	it("goes with the last of them, or their Workspace", async () => {
		const { questions } = questionsFor();
		const { answer } = questions.put(close);
		questions.panesLeft(
			aWorkspaceId("w1"),
			[aPaneId("rpane0001"), aPaneId("rpane0002"), aPaneId("rpane0003")],
			[aPaneId("rpane0002"), aPaneId("rpane0003")],
		);
		questions.panesLeft(
			aWorkspaceId("w2"),
			[aPaneId("rpane0001"), aPaneId("rpane0002")],
			[],
		);
		expect(questions.standing()).toHaveLength(1);
		questions.panesLeft(
			aWorkspaceId("w1"),
			[aPaneId("rpane0002"), aPaneId("rpane0003")],
			[aPaneId("rpane0003")],
		);
		expect(await answer).toEqual({ kind: "unanswered", why: "withdrawn" });
		questions.put(close);
		questions.workspacesAre((id) => id === "w1");
		expect(questions.standing()).toHaveLength(1);
		questions.workspacesAre(() => false);
		expect(questions.standing()).toEqual([]);
	});
});

describe("whose act a question is of", () => {
	const act = { title: "閉じる", question: "", rows };

	it("is told to the window as it was when the act began: the person's until they typed past it", () => {
		const { questions, own } = questionsFor();
		void questions.ask({ ...act, act: questions.act() });
		// Their own `pane close`, asked with words of its own.
		questions.put({ ...asked, who: THE_PERSON, act: anAct() });
		void questions.ask({ ...act, act: anAct(false) });
		expect(own).toEqual([true, true, false]);
	});

	it("is nobody's for an Agent's or a page's, whatever it is called", () => {
		const { questions, own } = questionsFor();
		questions.put(asked);
		void questions.ask({
			...act,
			act: undefined,
			who: { kind: "named", name: "you" },
		});
		void askForPage(questions, { ...act, title: "you" });
		expect(own).toEqual([false, false, false]);
	});
});

describe("a question about a secret", () => {
	it("is a card's to draw: in the list with the rest, never in the quick pick", async () => {
		const { questions, drawn } = questionsFor();
		let heard = 0;
		const stop = questions.onChanged(() => {
			heard += 1;
		});
		const { id, answer } = questions.put((id) => ({
			...asked,
			question: `secrets approve ${id}`,
			cliRefusal: "カードで答えてください。",
			card: { agentId: anAgentId("a1"), place: "/w", touchId: false },
		}));
		expect(questions.standing()).toMatchObject([
			{ id, question: `secrets approve ${id}`, card: { agentId: "a1" } },
		]);
		expect(heard).toBe(1);
		expect(
			questions.answer(id, { word: "keep", text: "typed", remember: true }),
		).toBe(true);
		expect(await answer).toEqual({
			kind: "answered",
			word: "keep",
			text: "typed",
			remember: true,
		});
		expect(heard).toBe(2);
		expect(drawn).toEqual([]);
		stop();
		questions.put({ ...asked });
		expect(heard).toBe(2);
	});
});

describe("a question the browser pane draws", () => {
	it("is in the list, never in the quick pick, and is taken down unanswered, saying why", async () => {
		const { questions, drawn } = questionsFor();
		const pane = { kind: "external", url: "zoommtg://example.com" } as const;
		const first = questions.put({ ...asked, pane });
		const second = questions.put({ ...asked, pane });
		expect(questions.standing().map((one) => one.id)).toEqual([
			first.id,
			second.id,
		]);
		questions.withdraw(first.id, "withdrawn");
		questions.withdraw(second.id, "gone");
		expect(await first.answer).toEqual({
			kind: "unanswered",
			why: "withdrawn",
		});
		expect(await second.answer).toEqual({ kind: "unanswered", why: "gone" });
		questions.withdraw(first.id, "gone");
		expect(questions.standing()).toEqual([]);
		expect(drawn).toEqual([]);
	});
});

describe("a page's question", () => {
	const request = {
		title: "ファイル",
		question: "どうしますか？",
		rows: [{ label: "a" }, { label: "b" }],
	};

	it("keeps the rows' numbers across the wire", async () => {
		for (const answer of [rowPicked(1), CANCELLED, lineTyped("name")])
			expect(
				await askForPage(
					questionsFor(() => Promise.resolve(answer)).questions,
					request,
				),
			).toEqual(answer);
	});
});
