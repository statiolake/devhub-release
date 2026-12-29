import {
	type ItemState,
	parseGitHubItemUrl,
	linkId,
} from "../../model/github.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitHubItemKeeper, type ItemAsker } from "./githubItemKeeper.js";

const URL = "https://github.com/acme/app/pull/7";
const PULL = parseGitHubItemUrl(URL)!;

const summary = (state: ItemState) => ({
	nodeId: "PR_7",
	title: "Tidy",
	state,
});
const pull = (unresolved: number) => ({
	conversations: { unresolved, uncounted: 0 },
});

let now: number;
let rows: ItemAsker;
let tasks: ItemAsker;
const rowsHeard = vi.fn<(keys: ReadonlySet<string>) => void>();
const tasksHeard = vi.fn<(keys: ReadonlySet<string>) => void>();

beforeEach(() => {
	now = 1_000;
	vi.resetAllMocks();
	const keeper = new GitHubItemKeeper(() => now);
	rows = keeper.asker(rowsHeard);
	tasks = keeper.asker(tasksHeard);
});

describe("what one asker learns", () => {
	it("is what the other reads, and the other is told of it", () => {
		tasks.learn([{ item: PULL, at: 10, summary: summary("merged") }]);
		expect(rows.now(PULL).summary).toEqual({
			said: summary("merged"),
			at: 10,
		});
		expect(rowsHeard).toHaveBeenCalledExactlyOnceWith(new Set([linkId(URL)]));
		expect(tasksHeard).not.toHaveBeenCalled();
	});

	it("is said once for one answer about many items", () => {
		tasks.learn(
			[1, 2, 3].map((number) => ({
				item: { ...PULL, kind: "issue" as const, number },
				at: 10,
				summary: summary("open"),
			})),
		);
		expect(rowsHeard).toHaveBeenCalledTimes(1);
		expect(rowsHeard.mock.lastCall?.[0].size).toBe(3);
	});

	it("is not told where it says what was known, and is known to be newer", () => {
		tasks.learn([{ item: PULL, at: 10, summary: summary("open") }]);
		rowsHeard.mockClear();
		tasks.learn([{ item: PULL, at: 20, summary: summary("open") }]);
		expect(rowsHeard).not.toHaveBeenCalled();
		expect(rows.now(PULL).summary?.at).toBe(20);
	});

	it("is of one item however its URL is written", () => {
		tasks.learn([
			{
				item: parseGitHubItemUrl("https://github.com/Acme/App/pull/7/files")!,
				at: 10,
				summary: summary("closed"),
			},
		]);
		expect(rows.now(PULL).summary?.said.state).toBe("closed");
	});
});

describe("of two answers", () => {
	it("the one asked later stands, whichever came first", () => {
		rows.learn([{ item: PULL, at: 20, summary: summary("closed") }]);
		tasksHeard.mockClear();
		rows.learn([{ item: PULL, at: 10, summary: summary("open") }]);
		expect(tasks.now(PULL).summary?.said.state).toBe("closed");
		expect(tasksHeard).not.toHaveBeenCalled();
	});

	it("each part stands on its own", () => {
		rows.learn([
			{ item: PULL, at: 10, summary: summary("open"), pull: pull(2) },
		]);
		tasks.learn([{ item: PULL, at: 20, summary: summary("draft") }]);
		expect(rows.now(PULL)).toEqual({
			summary: { said: summary("draft"), at: 20 },
			pull: { said: pull(2), at: 10 },
		});
	});

	it("a merge is not undone by a list that runs behind", () => {
		tasks.learn([{ item: PULL, at: 10, summary: summary("merged") }]);
		rows.learn([{ item: PULL, at: 20, summary: summary("open") }]);
		expect(tasks.now(PULL).summary?.said.state).toBe("merged");
	});

	it("a pull request closed and opened again is open", () => {
		tasks.learn([{ item: PULL, at: 10, summary: summary("closed") }]);
		rows.learn([{ item: PULL, at: 20, summary: summary("open") }]);
		expect(tasks.now(PULL).summary?.said.state).toBe("open");
	});
});

describe("whether a part is asked about again", () => {
	const due = (stamp: string, at: number, trustedMs = 100) =>
		rows.isDue(PULL, "pull", { stamp, trustedMs, now: at });

	it("it is, until it was read", () => {
		expect(due("a", 10)).toBe(true);
		rows.learn([{ item: PULL, at: 10, stamp: "a", pull: pull(0) }]);
		expect(due("a", 10)).toBe(false);
	});

	it("it is, once REST shows the item in another state or it is too old", () => {
		rows.learn([{ item: PULL, at: 10, stamp: "a", pull: pull(0) }]);
		expect(due("b", 11)).toBe(true);
		expect(due("a", 109)).toBe(false);
		expect(due("a", 110)).toBe(true);
	});

	it("an answer the other asker got renews its age, and hides no move from REST", () => {
		rows.learn([{ item: PULL, at: 10, stamp: "a", pull: pull(0) }]);
		tasks.learn([{ item: PULL, at: 100, pull: pull(1) }]);
		expect(due("a", 150)).toBe(false);
		expect(due("b", 150)).toBe(true);
	});

	it("an answer that came after a later one is not asked for again", () => {
		tasks.learn([{ item: PULL, at: 20, pull: pull(1) }]);
		rows.learn([{ item: PULL, at: 10, stamp: "a", pull: pull(0) }]);
		expect(rows.now(PULL).pull?.said).toEqual(pull(1));
		expect(due("a", 30)).toBe(false);
	});
});

describe("an item nobody is about any more", () => {
	it("is let go after an hour, and one somebody reads is kept", () => {
		const other = parseGitHubItemUrl("https://github.com/acme/app/issues/1")!;
		rows.learn([
			{ item: PULL, at: 10, summary: summary("open") },
			{ item: other, at: 10, summary: summary("open") },
		]);
		now += 30 * 60_000;
		rows.now(other);
		now += 30 * 60_000;
		rows.learn([]);
		expect(rows.now(PULL)).toEqual({});
		expect(rows.now(other).summary).toBeDefined();
	});
});
