/**
 * The SDK backend end to end with the real `@anthropic-ai/claude-agent-sdk`
 * `query()`, and DevHub's real Claude adapter on the other side: only Claude
 * Code itself is a fake, given to the SDK through its public
 * `spawnClaudeCodeProcess` option, playing the permission fixture
 * (`fixtures/claude-permission-turn.ndjson`). No API key is used and no
 * request leaves the machine.
 *
 * It pins what the SDK starts (the session resumed, the key in the env we
 * pass, nothing internal set by DevHub), and that one turn — the handshake,
 * a message, a permission asked in DevHub's UI and allowed, the answer, the
 * turn's end and its usage — reads in the transcript as it does from the CLI.
 */

import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { ClaudeAdapter } from "./adapter.js";
import { runSdkBridge, type BridgeQueryFunction } from "./sdkBridge.js";
import { sdkEnvironment } from "./sdkOptions.js";

const KEY = "sk-ant-api03-FAKE-for-a-test";
const FIXTURE = fileURLToPath(
	new URL("../fixtures/claude-permission-turn.ndjson", import.meta.url),
);

/** The fixture's lines the CLI printed, in order. */
function printed(): string[] {
	return readFileSync(FIXTURE, "utf8")
		.split("\n")
		.filter((line) => line.startsWith("< "))
		.map((line) => line.slice(2));
}

interface Spawned {
	command: string;
	args: string[];
	env: Record<string, string | undefined>;
}

/** Claude Code, faked: answers the SDK's control requests and plays the fixture's turn. */
function fakeClaude() {
	const lines = printed();
	const initialize = JSON.parse(lines[0]!).response.response;
	const turn = lines.slice(3, lines.length - 1); // after init, before the last mcp_status
	const permissionAt = turn.findIndex((line) =>
		line.includes('"can_use_tool"'),
	);
	const received: Record<string, unknown>[] = [];
	let spawned: Spawned | undefined;
	const spawn = (options: Spawned & { signal?: AbortSignal }) => {
		spawned = {
			command: options.command,
			args: options.args,
			env: options.env,
		};
		const stdin = new PassThrough();
		const stdout = new PassThrough();
		const events = new EventEmitter();
		let buffer = "";
		const print = (line: string) => stdout.write(`${line}\n`);
		const take = (message: Record<string, unknown>) => {
			received.push(message);
			if (message.type === "control_request") {
				const request = message.request as Record<string, unknown>;
				const payload =
					request.subtype === "initialize"
						? initialize
						: request.subtype === "mcp_status"
							? { mcpServers: [] }
							: {};
				print(
					JSON.stringify({
						type: "control_response",
						response: {
							subtype: "success",
							request_id: message.request_id,
							response: payload,
						},
					}),
				);
				if (request.subtype === "initialize") print(lines[2]!); // system/init
				return;
			}
			if (message.type === "user") {
				for (const line of turn.slice(0, permissionAt + 1)) {
					const echo = JSON.parse(line);
					print(
						echo.isReplay === true
							? JSON.stringify({ ...echo, uuid: message.uuid })
							: line,
					);
				}
				return;
			}
			if (message.type === "control_response") {
				for (const line of turn.slice(permissionAt + 1)) print(line);
			}
		};
		stdin.on("data", (chunk: Buffer) => {
			buffer += chunk.toString("utf8");
			let at: number;
			while ((at = buffer.indexOf("\n")) !== -1) {
				const line = buffer.slice(0, at);
				buffer = buffer.slice(at + 1);
				if (line.trim() !== "") take(JSON.parse(line));
			}
		});
		const process = Object.assign(events, {
			stdin,
			stdout,
			killed: false,
			exitCode: null as number | null,
			kill: () => {
				stdout.end();
				events.emit("exit", 0, null);
				return true;
			},
		});
		stdin.on("finish", () => {
			stdout.end();
			setTimeout(() => events.emit("exit", 0, null), 0);
		});
		return process;
	};
	return { spawn, received, spawned: () => spawned };
}

const until = async (condition: () => boolean, what: string) => {
	for (let i = 0; i < 400; i++) {
		if (condition()) return;
		await new Promise((r) => setTimeout(r, 5));
	}
	throw new Error(`timed out waiting for ${what}`);
};

describe("the SDK backend with the real Agent SDK", () => {
	it("runs one turn with a permission into the same transcript as the CLI, on the resumed session", async () => {
		const claude = fakeClaude();
		const adapter = new ClaudeAdapter("boot-a");
		const toAdapter: string[] = [];
		let input: ((line: string) => void) | undefined;
		const queue: string[] = [];
		const lines = {
			async *[Symbol.asyncIterator]() {
				for (;;) {
					const line = queue.shift();
					if (line !== undefined) {
						yield line;
						continue;
					}
					await new Promise<void>((resolve) => {
						input = () => resolve();
					});
				}
			},
		};
		/** What DevHub writes: into the bridge, and back through `sent`. */
		const write = (line: string) => {
			for (const reply of adapter.sent(line).replies) write(reply);
			queue.push(line);
			input?.(line);
		};
		const realQuery: BridgeQueryFunction = (params) =>
			query({
				prompt: params.prompt as never,
				options: {
					...(params.options as object),
					spawnClaudeCodeProcess: claude.spawn as never,
				},
			}) as never;
		const errors: string[] = [];
		const bridge = await runSdkBridge({
			argv: [
				"-p",
				"--input-format",
				"stream-json",
				"--output-format",
				"stream-json",
				"--verbose",
				"--include-partial-messages",
				"--replay-user-messages",
				"--permission-prompt-tool",
				"stdio",
				"--resume",
				"00000000-0000-4000-8000-000000000001",
			],
			cwd: "/home/testuser/project",
			env: sdkEnvironment({ PATH: "/bin", DEVHUB_ORIGIN: "o" }, KEY),
			query: realQuery,
			io: {
				lines,
				write: (line) => {
					toAdapter.push(line);
					for (const reply of adapter.received(line).replies) write(reply);
				},
				complain: (text) => errors.push(text),
			},
		});
		for (const line of adapter.opening()) write(line);
		await until(
			() => adapter.transcript.state.phase === "ready",
			"the handshake",
		);
		for (const line of adapter.encode({
			kind: "send",
			text: "Run pwd with Bash",
			images: [],
			origin: "person",
		}))
			write(line);
		await until(() => adapter.transcript.requests.length === 1, "the ask");
		const request = adapter.transcript.requests[0]!;
		for (const line of adapter.encode({
			kind: "answer",
			request: request.id,
			answer: { kind: "choice", choiceId: "allow", text: undefined },
		}))
			write(line);
		await until(
			() =>
				adapter.transcript.entries.some((entry) => entry.kind === "turn-end"),
			"the turn's end",
		);

		const transcript = adapter.transcript;
		const sent = claude.received.find((message) => message.type === "user");
		expect(sent).toHaveProperty("uuid", expect.any(String));
		expect(
			transcript.entries.find((entry) => entry.kind === "user"),
		).toMatchObject({
			id: `user:${sent?.uuid}`,
			origin: "person",
			send: "sent:1",
		});
		expect(transcript.session.sessionId).toBe(
			"00000000-0000-4000-8000-000000000001",
		);
		expect(JSON.stringify(transcript.entries)).toContain(
			"You are in `/home/testuser/project`.",
		);
		const end = transcript.entries.find((entry) => entry.kind === "turn-end");
		expect(end).toMatchObject({ outcome: "completed" });
		expect(transcript.usage).toBeDefined();
		// The permission went to the SDK as DevHub's answer.
		expect(
			claude.received.some(
				(message) =>
					message.type === "control_response" &&
					JSON.stringify(message).includes('"behavior":"allow"'),
			),
		).toBe(true);

		const spawned = claude.spawned()!;
		expect(spawned.command).toMatch(/claude-agent-sdk-[a-z0-9-]+\/claude$/u);
		// The same session the CLI had, the SDK's own bundled Claude Code.
		expect(spawned.args).toContain(
			"--resume=00000000-0000-4000-8000-000000000001",
		);
		expect(spawned.args).toContain("--replay-user-messages");
		expect(spawned.env.ANTHROPIC_API_KEY).toBe(KEY);
		expect(spawned.env.DEVHUB_ORIGIN).toBe("o");
		expect(errors.join("\n")).not.toContain(KEY);
		expect(toAdapter.join("\n")).not.toContain(KEY);

		// Interrupt reaches Claude Code as the SDK's own control request.
		for (const line of adapter.encode({ kind: "interrupt" })) write(line);
		await until(
			() =>
				claude.received.some(
					(message) =>
						message.type === "control_request" &&
						(message.request as { subtype?: string }).subtype === "interrupt",
				),
			"the interrupt",
		);
		bridge.stop();
	}, 20_000);
});
