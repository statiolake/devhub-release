/**
 * What is known of the branches Workspaces are on, and when it is read again.
 *
 * GitHub itself is a stand-in here (`readBranchStatuses`, tested in
 * `github.test.ts`): what these pin is who is asked about, how old an answer
 * may be for whom, and what a row can say meanwhile.
 */

import { knownItem } from "../../model/github.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bothRead } from "../../model/refusal.js";
import { learnedFrom } from "./branchStatus.testKit.js";
import type { BranchReference, BranchStatus } from "./github.js";
import type { GitHubUnavailable as Refused } from "./githubHttp.js";
import { GitHubItemKeeper, type ItemAsker } from "./githubItemKeeper.js";

/** What one look at a branch came to, as the row is to say it. */
interface Answered {
	readonly reference: BranchReference;
	readonly status?: BranchStatus;
	readonly asOf?: number;
	readonly failure?: Refused;
}

const readBranchStatuses =
	vi.fn<
		(
			references: readonly BranchReference[],
			token: string,
			how: { readonly items: ItemAsker; readonly trustedMs: number },
		) => AsyncGenerator<readonly Answered[], void>
	>();

vi.mock("./github.js", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	readBranchStatuses: async function* (
		...args: Parameters<typeof readBranchStatuses>
	) {
		for await (const answers of readBranchStatuses(...args))
			yield answers.map(({ status, asOf, ...answer }) => ({
				...answer,
				...(status === undefined
					? {}
					: { about: learnedFrom(status, args[2].items, asOf ?? Date.now()) }),
			}));
	},
}));

const { BranchReadings, LOOKED, NEWEST, ROUND } = await import(
	"./branchReadings.js"
);
const { GitHubUnavailable } = await import("./githubHttp.js");

const branch = (issueNumber: number): BranchReference => ({
	owner: "example",
	repository: "widget",
	headOwner: "example",
	branch: `feature/${String(issueNumber)}-x`,
	remoteBranch: `feature/${String(issueNumber)}-x`,
	issue: { number: issueNumber },
});

const issue = (reference: BranchReference, title = "Tidy") => ({
	issue: knownItem(
		`https://github.com/example/widget/issues/${String(reference.issue?.number)}`,
		{ title },
	),
	pullRequest: undefined,
});

/** GitHub answering everything asked, as of now. */
const answering = async function* (references: readonly BranchReference[]) {
	yield references.map((reference) => ({
		reference,
		status: issue(reference),
		asOf: Date.now(),
	}));
};

/** Which Issues each look asked about, in the order asked. */
const asked = () =>
	readBranchStatuses.mock.calls.map(([references]) =>
		references.map(({ issue }) => issue?.number),
	);

/** A look that ends when it is told to. */
function held() {
	let end: (answers: readonly Answered[]) => void = () => undefined;
	const answers = new Promise<readonly Answered[]>((resolve) => {
		end = resolve;
	});
	readBranchStatuses.mockImplementationOnce(async function* () {
		yield await answers;
	});
	return end;
}

const changed = vi.fn();
const token = vi.fn();
let keeper: GitHubItemKeeper;
let readings: InstanceType<typeof BranchReadings>;

beforeEach(() => {
	vi.useFakeTimers({ now: Date.parse("2026-12-01T10:00:00Z") });
	readBranchStatuses.mockImplementation(answering);
	token.mockResolvedValue({ kind: "token", token: "token" });
	keeper = new GitHubItemKeeper();
	readings = new BranchReadings({ items: keeper, token, changed });
});

afterEach(() => {
	vi.useRealTimers();
	vi.resetAllMocks();
});

describe("a round", () => {
	it("reads every branch, however many there are", async () => {
		const all = Array.from({ length: 60 }, (_, at) => branch(at + 1));
		await readings.read(all, ROUND);
		expect(asked()).toHaveLength(1);
		expect(
			all.every(
				(one) => readings.of(one).status?.issue?.number === one.issue?.number,
			),
		).toBe(true);
	});

	it("asks about a branch two Workspaces are on once", async () => {
		await readings.read([branch(1), branch(1)], ROUND);
		expect(asked()).toEqual([[1]]);
	});

	it("puts the branch longest without a look first", async () => {
		await readings.read([branch(1)], ROUND);
		await vi.advanceTimersByTimeAsync(1_000);
		await readings.read([branch(2)], ROUND);
		await vi.advanceTimersByTimeAsync(1_000);
		await readings.read([branch(2), branch(1), branch(3)], ROUND);
		expect(asked().at(-1)).toEqual([3, 1, 2]);
	});

	it("looks at all of them again the next time", async () => {
		await readings.read([branch(1)], ROUND);
		await readings.read([branch(1)], ROUND);
		expect(asked()).toEqual([[1], [1]]);
	});
});

describe("somebody looking at a branch", () => {
	it("has it read again once it is older than they would call current", async () => {
		await readings.read([branch(1)], ROUND);
		await vi.advanceTimersByTimeAsync(LOOKED.lookedMs - 1);
		await readings.read([branch(1)], LOOKED);
		expect(asked()).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		await readings.read([branch(1)], LOOKED);
		expect(asked()).toHaveLength(2);
		expect(readBranchStatuses.mock.lastCall?.[2]).toMatchObject({
			trustedMs: LOOKED.saidMs,
		});
	});

	it("waits for the look under way rather than starting a second", async () => {
		const end = held();
		const round = readings.read([branch(1)], ROUND);
		const looked = readings.read([branch(1)], LOOKED);
		await vi.advanceTimersByTimeAsync(0);
		end([
			{
				reference: branch(1),
				status: issue(branch(1)),
				asOf: Date.now(),
			},
		]);
		await Promise.all([round, looked]);
		expect(asked()).toEqual([[1]]);
	});

	it("is told it is being read, not why it failed before", async () => {
		readBranchStatuses.mockImplementationOnce(async function* (references) {
			yield references.map((reference) => ({
				reference,
				failure: new GitHubUnavailable(bothRead("GitHub answered 502.")),
			}));
		});
		await readings.read([branch(1)], ROUND);
		expect(readings.of(branch(1))).toMatchObject({ asking: false });
		expect(readings.of(branch(1)).failure?.reason.shown).toBe(
			"GitHub answered 502.",
		);

		await vi.advanceTimersByTimeAsync(LOOKED.lookedMs);
		const end = held();
		changed.mockClear();
		const looked = readings.read([branch(1)], LOOKED);
		expect(readings.of(branch(1)).asking).toBe(true);
		expect(changed).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(0);
		end([{ reference: branch(1), status: issue(branch(1)), asOf: Date.now() }]);
		await looked;
		expect(readings.of(branch(1))).toMatchObject({
			asking: false,
			failure: undefined,
			status: { issue: { number: 1 } },
		});
	});
});

describe("somebody asking for a refresh", () => {
	it("is not given the answer of a look that began before they asked", async () => {
		const end = held();
		const round = readings.read([branch(1)], ROUND);
		const refresh = readings.read([branch(1)], NEWEST);
		await vi.advanceTimersByTimeAsync(0);
		end([
			{
				reference: branch(1),
				status: issue(branch(1), "Before"),
				asOf: Date.now(),
			},
		]);
		await Promise.all([round, refresh]);
		expect(asked()).toEqual([[1], [1]]);
		expect(readings.of(branch(1)).status?.issue?.title).toBe("Tidy");
	});
});

describe("a look that failed", () => {
	const failing = (failure: InstanceType<typeof GitHubUnavailable>) =>
		readBranchStatuses.mockImplementation(async function* (references) {
			yield references.map((reference) => ({ reference, failure }));
		});

	it("leaves what was known, with the reason beside it, until one succeeds", async () => {
		await readings.read([branch(1)], ROUND);
		failing(new GitHubUnavailable(bothRead("GitHub answered 502.")));
		await readings.read([branch(1)], ROUND);
		expect(readings.of(branch(1)).status?.issue?.number).toBe(1);
		expect(readings.of(branch(1)).failure?.reason.message).toBe(
			"GitHub answered 502.",
		);
		readBranchStatuses.mockImplementation(answering);
		await readings.read([branch(1)], ROUND);
		expect(readings.of(branch(1)).failure).toBeUndefined();
	});

	it("is an answer: nobody asks again at once for what it could not get", async () => {
		failing(new GitHubUnavailable(bothRead("GitHub answered 502.")));
		await readings.read([branch(1)], ROUND);
		await readings.read([branch(1)], LOOKED);
		expect(asked()).toHaveLength(1);
	});

	it("is every branch's where there is no token, and nothing is asked", async () => {
		token.mockResolvedValue({ kind: "unauthenticated" });
		await readings.read([branch(1), branch(2)], ROUND);
		expect(readBranchStatuses).not.toHaveBeenCalled();
		for (const one of [branch(1), branch(2)])
			expect(readings.of(one).failure?.reason.shown).toContain("gh auth login");
	});

	it("goes on to whoever asked when it is not GitHub's, and the next look is made", async () => {
		readBranchStatuses.mockImplementationOnce(() => {
			throw new Error("a bug");
		});
		await expect(readings.read([branch(1)], ROUND)).rejects.toThrow("a bug");
		await readings.read([branch(1)], ROUND);
		expect(readings.of(branch(1)).status?.issue?.number).toBe(1);
	});
});

describe("an item somebody else has read", () => {
	it("stands on the branch's row at once as they read it, and nothing is asked", async () => {
		await readings.read([branch(1)], ROUND);
		changed.mockClear();
		await vi.advanceTimersByTimeAsync(1_000);
		const item = readings.of(branch(1)).status!.issue!;
		const other = keeper.asker(() => undefined);
		other.learn([
			{
				item,
				at: Date.now(),
				summary: { nodeId: "I_1", title: "Tidy", state: "closed" },
			},
		]);
		expect(changed).toHaveBeenCalledTimes(1);
		expect(readings.of(branch(1)).status?.issue?.state).toBe("closed");
		expect(asked()).toHaveLength(1);
	});

	it("says nothing of a branch that is not about it", async () => {
		await readings.read([branch(1)], ROUND);
		changed.mockClear();
		keeper
			.asker(() => undefined)
			.learn([
				{
					item: knownItem("https://github.com/example/widget/issues/2"),
					at: Date.now(),
					summary: { nodeId: "I_2", title: "Other", state: "closed" },
				},
			]);
		expect(changed).not.toHaveBeenCalled();
	});
});

describe("a branch nobody is on any more", () => {
	it("has no failure left, and what it said for whoever switches back soon", async () => {
		await readings.read([branch(1)], ROUND);
		readings.keepOnly([branch(2)]);
		expect(readings.of(branch(1)).status?.issue?.number).toBe(1);
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		readings.keepOnly([branch(2)]);
		expect(readings.of(branch(1)).status).toBeUndefined();
	});
});
