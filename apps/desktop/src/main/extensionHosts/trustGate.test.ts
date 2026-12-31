import { ok, refused } from "../../model/result.js";
import { describe, expect, it } from "vitest";
import { TrustEpoch, whyNotRun } from "./trustGate.js";

describe("a question asked of the trust", () => {
	it("is asked again while trust changes, and has no answer when it changes each of three times", async () => {
		const epoch = new TrustEpoch();
		const asked = async (changes: number) => {
			let times = 0;
			let overtaken = 0;
			const answer = await epoch.settled(
				() => {
					times += 1;
					if (times <= changes) epoch.changed();
					return Promise.resolve(times);
				},
				() => (overtaken += 1),
			);
			return { answer, times, overtaken };
		};
		expect(await asked(0)).toEqual({
			answer: ok(1),
			times: 1,
			overtaken: 0,
		});
		expect(await asked(2)).toEqual({
			answer: ok(3),
			times: 3,
			overtaken: 2,
		});
		const { answer, times, overtaken } = await asked(3);
		expect(answer).toEqual(
			refused("確かめるたびに、信頼するフォルダが変わりました（3 回）"),
		);
		expect([times, overtaken]).toEqual([3, 3]);
	});

	it("counts every program as not allowed when it fails, or is answered for other than each", async () => {
		const both = ["/a", "/b"];
		expect(
			await whyNotRun(both, () => Promise.resolve([undefined, "no"])),
		).toEqual([undefined, "no"]);
		for (const ask of [
			() => Promise.resolve([undefined]),
			() => Promise.reject(new Error("gone")),
		]) {
			const answers = await whyNotRun(both, ask);
			expect(answers).toHaveLength(2);
			for (const why of answers)
				expect(why).toContain(
					"信頼されていないフォルダにあるものとして扱います",
				);
		}
	});

	it("does not run a program whose path climbs above the root, whatever is answered", async () => {
		const [there, climbs] = await whyNotRun(["/a/../b", "/a/../../b"], () =>
			Promise.resolve([undefined, undefined]),
		);
		expect(there).toBeUndefined();
		expect(climbs).toContain("ルート（/）より上");
	});
});
