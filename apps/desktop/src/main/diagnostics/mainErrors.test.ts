/**
 * What main did not catch is written down, and Electron still decides what
 * happens (`mainErrors.ts`): the listener is a monitor, never the handler
 * whose presence would hide the dialog.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	installMainErrorLog,
	mainErrorRecord,
	noteMainError,
} from "./mainErrors.js";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("an error main did not catch", () => {
	it("is heard as a monitor, so Electron's own handling is unchanged", () => {
		const events: string[] = [];
		installMainErrorLog((event) => {
			events.push(event);
		});
		expect(events).toEqual(["uncaughtExceptionMonitor"]);
	});

	it("is a JSON line in the test's file, with where DevHub was", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const dir = mkdtempSync(join(tmpdir(), "main-errors-"));
		try {
			const file = join(dir, "errors.jsonl");
			noteMainError(
				"uncaught",
				new Error("the App Shell window has not been created yet"),
				file,
			);
			noteMainError("unhandled-rejection", "a bare reason", file);
			const lines = readFileSync(file, "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as Record<string, unknown>);
			expect(lines.map((one) => [one["kind"], one["message"]])).toEqual([
				["uncaught", "Error: the App Shell window has not been created yet"],
				["unhandled-rejection", "a bare reason"],
			]);
			expect(lines[0]?.["stack"]).toContain("mainErrors.test.ts");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("is on main's log always, test or not", () => {
		const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
		noteMainError("shutdown-step", new Error("tmux went"), undefined);
		expect(String(said.mock.calls[0]?.[0])).toContain(
			"a shutdown step failed in main while",
		);
	});

	it("records a reason that is not an Error as its text", () => {
		const record = mainErrorRecord(
			"unhandled-rejection",
			42,
			"stopping",
			new Date(0),
		);
		expect(record).toEqual({
			kind: "unhandled-rejection",
			phase: "stopping",
			message: "42",
			stack: undefined,
			at: "1970-01-01T00:00:00.000Z",
		});
	});
});
