/**
 * The adapter against a real `claude`, opt-in: set `DEVHUB_REAL_CLAUDE` to
 * the binary (e.g. `/opt/claude-code/bin/claude`) on a machine signed in to
 * the API. It costs a few haiku requests, so CI and `pnpm test:local` skip
 * it.
 *
 * It pins the AskUserQuestion decline: the person declines with the text
 * form left empty, and the next turn must still reach the API. An empty deny
 * message used to leave an `is_error` tool_result with empty content in the
 * session, which the API refused with a 400 on every later request.
 */

import { needs } from "../../../../model/needs.testKit.js";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLAUDE_STRUCTURED_FLAGS } from "./argv.js";
import { ClaudeAdapter } from "./adapter.js";

const CLAUDE = process.env.DEVHUB_REAL_CLAUDE;

describe(
	"a real claude",
	needs(
		CLAUDE === undefined || CLAUDE === ""
			? "It asks a real model: name the claude to run in DEVHUB_REAL_CLAUDE."
			: undefined,
	),
	() => {
		it("goes on after the person declines AskUserQuestion without words", async () => {
			const adapter = new ClaudeAdapter("real");
			const cwd = mkdtempSync(join(tmpdir(), "devhub-real-claude-"));
			const child = spawn(
				CLAUDE!,
				[...CLAUDE_STRUCTURED_FLAGS, "--model", "haiku"],
				{ cwd, stdio: ["pipe", "pipe", "inherit"] },
			);
			const write = (lines: readonly string[]) => {
				for (const line of lines) {
					adapter.sent(line);
					child.stdin.write(`${line}\n`);
				}
			};
			const results: { isError: boolean; text: string }[] = [];
			const done = new Promise<void>((resolve, reject) => {
				let buffer = "";
				child.stdout.on("data", (chunk: Buffer) => {
					buffer += chunk.toString("utf8");
					for (;;) {
						const at = buffer.indexOf("\n");
						if (at < 0) break;
						const line = buffer.slice(0, at);
						buffer = buffer.slice(at + 1);
						if (line.trim() === "") continue;
						adapter.received(line);
						const parsed = JSON.parse(line) as {
							type?: string;
							is_error?: boolean;
							result?: string;
						};
						for (const request of adapter.transcript.requests) {
							write(
								adapter.encode({
									kind: "answer",
									request: request.id,
									answer: { kind: "choice", choiceId: "deny", text: "" },
								}),
							);
						}
						if (parsed.type === "result") {
							results.push({
								isError: parsed.is_error === true,
								text: parsed.result ?? "",
							});
							if (results.length === 1)
								write(
									adapter.encode({
										kind: "send",
										text: "Now reply with just OK.",
										images: [],
										origin: "person",
									}),
								);
							else child.stdin.end();
						}
					}
				});
				child.on("exit", () => resolve());
				child.on("error", reject);
			});
			write(
				adapter.encode({
					kind: "send",
					text: "Use the AskUserQuestion tool once to ask me whether I prefer tea or coffee, with those two options. Then, whatever the outcome, reply with just DONE.",
					images: [],
					origin: "person",
				}),
			);
			await done;
			expect(results).toHaveLength(2);
			for (const result of results) {
				expect(result.isError).toBe(false);
				expect(result.text).not.toMatch(/content cannot be empty/);
			}
		}, 180_000);
	},
);
