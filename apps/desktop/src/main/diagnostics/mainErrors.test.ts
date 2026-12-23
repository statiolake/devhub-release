/**
 * What main did not catch is written down, shown in a native box, and the end
 * of the process (`mainErrors.ts`): main does not go on behind Electron's
 * stack-trace dialog.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	exitWithError,
	forgetExitForTest,
	installMainErrorExit,
	mainErrorRecord,
	noteMainError,
	STARTUP_FAILED_TITLE,
	StartupRefusal,
	UNCAUGHT_TITLE,
} from "./mainErrors.js";
import { Refusal } from "../../model/refusal.js";

afterEach(() => {
	vi.restoreAllMocks();
	forgetExitForTest();
});

describe("an error main did not catch", () => {
	it("is taken, noted, shown and the end of the process", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const listeners = new Map<string, (error: Error) => void>();
		const exits: [string, unknown][] = [];
		installMainErrorExit(
			(event, listener) => {
				listeners.set(event, listener);
			},
			(title, reason) => {
				exits.push([title, reason]);
			},
		);
		// The handler, not a monitor: Electron's own dialog (main goes on
		// behind it) is no longer what happens.
		expect([...listeners.keys()]).toEqual(["uncaughtException"]);
		const thrown = new Error("the App Shell window has not been created yet");
		listeners.get("uncaughtException")?.(thrown);
		expect(exits).toEqual([[UNCAUGHT_TITLE, thrown]]);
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

	it("ends the process with status 1 after showing the box, once", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const calls: string[] = [];
		const how = {
			showErrorBox: (title: string, content: string) => {
				calls.push(`box ${title}: ${content}`);
			},
			exit: (code: number) => {
				calls.push(`exit ${code}`);
			},
		};
		exitWithError("DevHub を起動できませんでした", "no tmux", how);
		exitWithError("DevHub を起動できませんでした", "again", how);
		expect(calls).toEqual([
			"box DevHub を起動できませんでした: no tmux",
			"exit 1",
		]);
	});

	it("shows a refused start under its own title, in its own words, with no stack", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const calls: string[] = [];
		exitWithError(
			STARTUP_FAILED_TITLE,
			new StartupRefusal("the file is refused", "state.json: why", {
				cause: new Error("inner"),
			}),
			{
				showErrorBox: (title, content) => {
					calls.push(`box ${title}: ${content}`);
				},
				exit: (code) => {
					calls.push(`exit ${code}`);
				},
			},
		);
		expect(calls).toEqual([
			"box the file is refused: state.json: why",
			"exit 1",
		]);
	});

	it("shows any refusal's own sentence, and logs its own words with the stack", () => {
		const logged = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const box = vi.fn();
		exitWithError(
			STARTUP_FAILED_TITLE,
			new Refusal("x.json was not opened: EISDIR", "x.json を開けません。"),
			{ showErrorBox: box, exit: () => undefined },
		);
		expect(box).toHaveBeenCalledWith(
			STARTUP_FAILED_TITLE,
			"x.json を開けません。",
		);
		expect(String(logged.mock.calls[0]?.[0])).toMatch(
			/x\.json was not opened: EISDIR\n\s+at /u,
		);
	});

	it("exits even when the box itself fails", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const exit = vi.fn();
		expect(() => {
			exitWithError("t", new Error("x"), {
				showErrorBox: () => {
					throw new Error("no display");
				},
				exit,
			});
		}).toThrow("no display");
		expect(exit).toHaveBeenCalledWith(1);
	});
});
