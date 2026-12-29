/** Why something failed, inside a sentence that is kept (`failureReason.ts`). */

import { hushed } from "../model/console.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_ERROR_SUMMARY } from "../model/failureCatalogue.js";
import { Refusal } from "../model/refusal.js";
import { failureReason } from "./failureReason.js";
import { portFailure } from "./terminal/ports.js";

describe("the reason of a failure in a sentence that is kept", () => {
	const logged: string[] = [];
	beforeEach(() => {
		logged.length = 0;
		vi.spyOn(console, "warn").mockImplementation((line: string) => {
			logged.push(line);
		});
		hushed("error");
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("is a refusal's words for the person, and logs nothing they already say", () => {
		expect(failureReason(new Refusal("読めませんでした。"), "a read")).toBe(
			"読めませんでした。",
		);
		expect(logged).toEqual([]);
	});

	it("is a refusal's words for the person, and logs what it says to whoever asked", () => {
		expect(
			failureReason(
				new Refusal("pane %3 has no task (--force)", "タスクがありません。"),
				"a read",
			),
		).toBe("タスクがありません。");
		expect(logged).toEqual(["[devhub] a read: pane %3 has no task (--force)"]);
	});

	it("is what a file system said, in plain words", () => {
		expect(
			failureReason(
				new Error("ENOSPC: no space left on device, write"),
				"a write",
			),
		).toBe("ディスクに空きがありません");
		expect(logged[0]).toContain("ENOSPC");
	});

	it("is a machine's failure as it is drawn", () => {
		expect(failureReason(portFailure("timed_out"), "a read")).toBe(
			APP_ERROR_SUMMARY.machine_timed_out,
		);
	});

	it("is one sentence for what nobody worded, with the program's words on the log, a link cut to its host", () => {
		expect(
			failureReason(
				new Error("cannot read x of undefined at https://example.com/a/b"),
				"a read",
			),
		).toBe(APP_ERROR_SUMMARY.unexpected_failure);
		expect(logged).toHaveLength(1);
		expect(logged[0]).toContain("cannot read x of undefined");
		expect(logged[0]).not.toContain("/a/b");
	});
});
