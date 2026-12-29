import { describe, expect, it } from "vitest";
import { LetGo, standing, unlessLetGo } from "./standing.js";
import { Refusal } from "../model/refusal.js";

describe("standing", () => {
	it("gives what was waited for while the act stands, and the thing as it is now", async () => {
		let name = "before";
		const one = standing(() => name);
		const waited = Promise.resolve().then(() => {
			name = "after";
			return 1;
		});
		expect(one.after(await waited)).toBe(1);
		expect(one.look()).toBe("after");
	});

	it("refuses at once, and after a wait", async () => {
		let open = false;
		const look = () => {
			if (!open) throw new Refusal("closed");
		};
		expect(() => standing(look)).toThrow("closed");
		open = true;
		const one = standing(look);
		await Promise.resolve().then(() => {
			open = false;
		});
		expect(() => one.after(undefined)).toThrow("closed");
	});

	it("lets one alone go on, of two that waited for the same", async () => {
		let taken = 0;
		const same = Promise.resolve();
		const act = async () => {
			const free = standing(() => {
				if (taken > 0) throw new Refusal("taken");
			});
			free.after(await same);
			taken += 1;
		};
		const ended = await Promise.allSettled([act(), act()]);
		expect(ended.map(({ status }) => status)).toEqual([
			"fulfilled",
			"rejected",
		]);
		expect(taken).toBe(1);
	});

	it("ends an act that was let go silently, and no other", async () => {
		await expect(
			unlessLetGo(() => Promise.reject(new LetGo())),
		).resolves.toBeUndefined();
		await expect(
			unlessLetGo(() => Promise.reject(new Error("lost"))),
		).rejects.toThrow("lost");
	});
});
