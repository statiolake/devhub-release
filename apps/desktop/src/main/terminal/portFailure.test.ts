/**
 * What a machine's failure is drawn as when it reaches the one conversion
 * outside an Agent's pane — opening a dev container, a folder on a host.
 *
 * It used to be a plain `Error` there, so "DevHub could not reach the Docker
 * daemon… Start Docker" was drawn under "The native app shell is
 * unavailable."
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { errorWire, failureText } from "../../model/failure.js";
import { LocalRuntime } from "../runtime/local.js";
import { portFailure, type PortErrorCode, spawnFailure } from "./ports.js";
import { bothRead } from "../../model/refusal.js";

describe("a machine's failure, drawn", () => {
	it.each([
		["unavailable", "machine_unavailable"],
		["incompatible", "machine_unavailable"],
		["timed_out", "machine_timed_out"],
		["cancelled", "operation_cancelled"],
		["conflict", "machine_command_failed"],
		["failed", "machine_command_failed"],
		["root_missing", "workspace_unavailable"],
		["root_inaccessible", "workspace_unavailable"],
	] as const)("is a %s port failure as %s, with its sentence", (port, code) => {
		expect(
			errorWire(
				portFailure(port as PortErrorCode, {
					reason: { message: "It said so.", shown: "そう言いました。" },
				}),
			),
		).toMatchObject({
			code,
			detail: "そう言いました。",
			technical: "It said so.",
		});
	});

	it("reads as its title and its sentence where it is text", () => {
		expect(
			failureText(
				portFailure("unavailable", { reason: bothRead("It said so.") }),
			),
		).toBe("マシンを使用できません。It said so.");
		// The program's words are nobody's sentence: after the title, for a log.
		expect(failureText(portFailure("failed", { technical: "EPIPE" }))).toBe(
			`${errorWire(portFailure("failed")).summary} (EPIPE)`,
		);
		expect(failureText(portFailure("timed_out"))).toBe(
			"マシンが時間内に応答しませんでした。 (terminal runtime timed out)",
		);
	});
});

describe("a program that did not start, drawn", () => {
	it.each([
		[
			"git",
			"ENOENT",
			"git か作業フォルダが見つからないため、起動できませんでした。",
		],
		// Of a name, the system says EACCES where a directory of PATH cannot be
		// searched and the program is in none of the others.
		[
			"git",
			"EACCES",
			"git が見つからないか、作業フォルダを開く権限がないため、起動できませんでした。",
		],
		[
			"/opt/bin/git",
			"EACCES",
			"/opt/bin/git を実行する権限がないか、作業フォルダを開く権限がないため、起動できませんでした。",
		],
	])("names what %s with %s can be", (file, code, detail) => {
		expect(
			errorWire(spawnFailure(file, { code, message: `spawn ${code}` })),
		).toMatchObject({
			code: "machine_unavailable",
			detail,
			technical: `${file} could not be started: spawn ${code}`,
		});
	});
});

describe("a file or folder the machine could not read, drawn", () => {
	it("is its own failure, naming the path, with why in plain words and the errno kept", async () => {
		const dir = await mkdtemp(join(tmpdir(), "devhub-unreadable-"));
		try {
			const missing = join(dir, "not-there");
			const thrown = await new LocalRuntime().realpath(missing).then(
				() => undefined,
				(failure: unknown) => failure,
			);
			expect(errorWire(thrown)).toMatchObject({
				code: "file_unreadable",
				detail: `${missing}: ファイルかフォルダがありません`,
				technical: `${missing}: ENOENT`,
			});
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
