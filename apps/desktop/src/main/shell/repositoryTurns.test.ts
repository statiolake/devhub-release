/** Turns of a repository, and the answers they share: no git in it. */

import { nextMoment } from "../../model/waiting.testKit.js";
import { describe, expect, it } from "vitest";
import { CancellationToken } from "../terminal/ports.js";
import {
	inRepositoryTurn,
	repositoryBusy,
	thisMoment,
	type RepositoryTurn,
} from "./repositoryTurns.js";

let names = 0;
/** A repository no other test has taken a turn in. */
const repository = (): string => `local /repo-${String((names += 1))}/.git`;

function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
	let open = (): void => undefined;
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { opened, open };
}

describe("a repository's turns", () => {
	it("are one at a time, in the order asked, a failed one included", async () => {
		const name = repository();
		const seen: string[] = [];
		const first = gate();
		const a = inRepositoryTurn(name, thisMoment(), async () => {
			seen.push("a begins");
			await first.opened;
			seen.push("a ends");
			throw new Error("a failed");
		});
		const b = inRepositoryTurn(name, thisMoment(), () => {
			seen.push("b");
			return Promise.resolve("b");
		});
		await nextMoment();
		expect(seen).toEqual(["a begins"]);
		first.open();
		await expect(a).rejects.toThrow("a failed");
		expect(await b).toBe("b");
		expect(seen).toEqual(["a begins", "a ends", "b"]);
	});

	it("are waited for only while one asked for is not over", async () => {
		const name = repository();
		expect(repositoryBusy(name)).toBe(false);
		const held = gate();
		const slow = inRepositoryTurn(name, thisMoment(), () => held.opened);
		const failed = inRepositoryTurn(name, thisMoment(), () =>
			Promise.reject(new Error("failed")),
		);
		expect(repositoryBusy(name)).toBe(true);
		held.open();
		await slow;
		await expect(failed).rejects.toThrow("failed");
		await nextMoment();
		expect(repositoryBusy(name)).toBe(false);
	});

	it("do not hold up another repository", async () => {
		const held = gate();
		const slow = inRepositoryTurn(
			repository(),
			thisMoment(),
			() => held.opened,
		);
		expect(
			await inRepositoryTurn(repository(), thisMoment(), () =>
				Promise.resolve("done"),
			),
		).toBe("done");
		held.open();
		await slow;
	});

	it("are left at once by a caller that is cancelled while it waits", async () => {
		const name = repository();
		const held = gate();
		const slow = inRepositoryTurn(name, thisMoment(), () => held.opened);
		const cancel = new CancellationToken();
		let ran = false;
		const waiting = inRepositoryTurn(
			name,
			thisMoment(),
			() => {
				ran = true;
				return Promise.resolve();
			},
			cancel,
		);
		const behind = inRepositoryTurn(name, thisMoment(), () =>
			Promise.resolve("behind"),
		);
		cancel.cancel();
		// Before the turn in front is over.
		await expect(waiting).rejects.toMatchObject({ code: "cancelled" });
		held.open();
		await slow;
		expect(await behind).toBe("behind");
		expect(ran).toBe(false);
	});
});

describe("an answer turns share", () => {
	it("is one for everybody who came before it began, and a new one for who came later", async () => {
		const name = repository();
		const first = gate();
		let asked = 0;
		const ask = (turn: RepositoryTurn) =>
			turn.shared("fetch", async () => {
				asked += 1;
				const answer = `answer ${String(asked)}`;
				await first.opened;
				return answer;
			});
		// Together: all three have come before the first of them asks.
		const together = [thisMoment(), thisMoment(), thisMoment()].map((moment) =>
			inRepositoryTurn(name, moment, ask),
		);
		await nextMoment();
		// While it is on its way: it may miss what this caller knows is there.
		const later = inRepositoryTurn(name, thisMoment(), ask);
		first.open();
		expect(await Promise.all(together)).toEqual([
			"answer 1",
			"answer 1",
			"answer 1",
		]);
		expect(await later).toBe("answer 2");
	});

	it("is the failure too, for each of them", async () => {
		const name = repository();
		let asked = 0;
		const outcomes = await Promise.allSettled(
			[thisMoment(), thisMoment(), thisMoment()].map((moment) =>
				inRepositoryTurn(name, moment, (turn) =>
					turn.shared("fetch", () => {
						asked += 1;
						return Promise.reject(new Error("unreachable"));
					}),
				),
			),
		);
		expect(asked).toBe(1);
		for (const outcome of outcomes)
			expect(outcome).toMatchObject({
				status: "rejected",
				reason: { message: "unreachable" },
			});
	});

	it("is not one its own caller stopped", async () => {
		const name = repository();
		const cancel = new CancellationToken();
		const moments = [thisMoment(), thisMoment()] as const;
		const stopped = inRepositoryTurn(
			name,
			moments[0],
			(turn) =>
				turn.shared("fetch", async () => {
					await nextMoment();
					cancel.check();
					return "stopped";
				}),
			cancel,
		);
		const other = inRepositoryTurn(name, moments[1], (turn) =>
			turn.shared("fetch", () => Promise.resolve("its own")),
		);
		cancel.cancel();
		await expect(stopped).rejects.toMatchObject({ code: "cancelled" });
		expect(await other).toBe("its own");
	});
});
