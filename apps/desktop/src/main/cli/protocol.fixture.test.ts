/**
 * The `devhub` command's requests, as the Go command sends them
 * (`cli/testdata/requests.jsonl`, written and checked by `cli/fixture_test.go`),
 * accepted by the app as they are. One statement of the protocol, read by
 * both suites (`docs/devhub-cli.md`).
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseControlRequest } from "./protocol.js";
import { tellFromWords } from "./tell/request.js";

const FIXTURE = fileURLToPath(
	new URL("../../../../../cli/testdata/requests.jsonl", import.meta.url),
);
const lines = readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean);

describe("what the devhub command sends", () => {
	it("has every request kind the command uses", () => {
		const kinds = new Set(
			lines.map((line) => (JSON.parse(line) as { kind: string }).kind),
		);
		expect([...kinds].sort()).toEqual(
			[
				"activate",
				"add-agent",
				"clipboard",
				"metrics",
				"open",
				"ping",
				"tell",
				"toolchain",
				"version",
				"wait-ended",
			].sort(),
		);
	});

	for (const line of lines) {
		it(`is accepted as sent: ${line.slice(0, 60)}`, () => {
			// Exactly the object sent: nothing dropped, nothing defaulted.
			expect(parseControlRequest(line)).toEqual(JSON.parse(line));
		});
	}

	it("carries group ask's handles, in order, to the app's verb", () => {
		const asks = lines
			.map((line) => parseControlRequest(line))
			.flatMap((request) =>
				request.kind === "tell" && request.argv[0] === "group"
					? [tellFromWords(request.argv, request.cwd, request.home, undefined)]
					: [],
			);
		expect(asks).toEqual([
			{
				kind: "tell",
				command: { verb: "group-ask", handles: ["codex-b", "claude-a"] },
				json: false,
			},
		]);
	});

	it("puts trouble's piped --body - where the '-' stood (#185)", () => {
		const troubles = lines
			.map((line) => parseControlRequest(line))
			.flatMap((request) =>
				request.kind === "tell" && request.argv[0] === "trouble"
					? [
							tellFromWords(
								request.argv,
								request.cwd,
								request.home,
								request.stdin,
							),
						]
					: [],
			);
		expect(troubles).toEqual([
			{
				kind: "tell",
				command: {
					verb: "trouble-new",
					title: "Wrong pane",
					body: "what I saw",
					blocking: false,
				},
				json: false,
			},
		]);
	});

	it("carries --tell's words to a command the app can run", () => {
		for (const line of lines) {
			const request = parseControlRequest(line);
			if (request.kind !== "tell") continue;
			expect(
				tellFromWords(
					request.argv,
					request.cwd,
					request.home,
					request.stdin,
					request.files,
				).kind,
			).toBe("tell");
		}
	});
});
