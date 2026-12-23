/**
 * The Agent SDK backend (`sdkBridge.ts`), against a fake `query()`: what it
 * maps both ways, and that the API key goes nowhere but the SDK's `env`.
 */

import { EventEmitter } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BARE_INSTRUCTIONS } from "../bare.js";
import { guiAgentCli } from "../hostCommand.js";
import { guiAgentInstructions } from "../linkInstructions.js";
import {
	runSdkBridge,
	unsupportedOnSdk,
	type BridgeQuery,
	type BridgeQueryOptions,
} from "./sdkBridge.js";
import { sdkEnvironment, sdkOptionsFromArgv } from "./sdkOptions.js";
import {
	NoApiKey,
	bridgeArgv,
	readApiKey,
	runCliInstead,
} from "./sdkBridgeMain.js";
import { sdkBackendCommand } from "./sdkBackend.js";
import { claudeStructuredCommand } from "./argv.js";

const KEY = "sk-ant-api03-TEST-never-shown";

/** A pushable line source, like the host's FIFO. */
function lineSource() {
	const queue: string[] = [];
	let wake: (() => void) | undefined;
	let ended = false;
	return {
		push(line: string) {
			queue.push(line);
			wake?.();
		},
		end() {
			ended = true;
			wake?.();
		},
		async *[Symbol.asyncIterator]() {
			for (;;) {
				const line = queue.shift();
				if (line !== undefined) {
					yield line;
					continue;
				}
				if (ended) return;
				await new Promise<void>((resolve) => (wake = resolve));
				wake = undefined;
			}
		},
	};
}

const settle = async () => {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

/** A fake `query()`: yields what the test emits, records what it is asked. */
function fakeQuery() {
	const calls: string[] = [];
	const emitted = lineSource();
	let options: BridgeQueryOptions | undefined;
	const prompts: unknown[] = [];
	const make = (params: {
		prompt: AsyncIterable<Record<string, unknown>>;
		options: BridgeQueryOptions;
	}): BridgeQuery => {
		options = params.options;
		void (async () => {
			for await (const message of params.prompt) prompts.push(message);
		})();
		return {
			async *[Symbol.asyncIterator]() {
				for await (const line of emitted) yield JSON.parse(line);
			},
			initializationResult: async () => ({ commands: [], models: [] }),
			interrupt: async () => {
				calls.push("interrupt");
				return undefined;
			},
			setModel: async (model) => {
				calls.push(`setModel ${String(model)}`);
			},
			setPermissionMode: async (mode) => {
				calls.push(`setPermissionMode ${String(mode)}`);
			},
			stopTask: async (id) => {
				calls.push(`stopTask ${id}`);
			},
			backgroundTasks: async (id) => {
				calls.push(`backgroundTasks ${String(id)}`);
				return true;
			},
			mcpServerStatus: async () => [],
			reconnectMcpServer: async (name) => {
				calls.push(`reconnect ${name}`);
			},
			toggleMcpServer: async (name, enabled) => {
				calls.push(`toggle ${name} ${String(enabled)}`);
			},
			close: () => {
				calls.push("close");
				emitted.end();
			},
		};
	};
	return {
		make,
		calls,
		emitted,
		prompts,
		options: () => options!,
	};
}

async function bridge(argv: readonly string[] = []) {
	const fake = fakeQuery();
	const input = lineSource();
	const out: string[] = [];
	const err: string[] = [];
	const running = runSdkBridge({
		argv,
		cwd: "/work",
		env: sdkEnvironment({ PATH: "/bin", DEVHUB_ORIGIN: "o" }, KEY),
		query: fake.make,
		io: {
			lines: input,
			write: (line) => out.push(line),
			complain: (text) => err.push(text),
		},
	});
	return { fake, input, out, err, running };
}

const parsed = (lines: readonly string[]) =>
	lines.map((line) => JSON.parse(line) as Record<string, unknown>);

describe("the SDK backend maps the SDK's messages onto stream-json", () => {
	it("prints every message the query yields, one line each", async () => {
		const b = await bridge();
		const init = {
			type: "system",
			subtype: "init",
			session_id: "s1",
			apiKeySource: "ANTHROPIC_API_KEY",
		};
		const result = {
			type: "result",
			subtype: "success",
			session_id: "s1",
			usage: { input_tokens: 10, output_tokens: 5 },
		};
		b.fake.emitted.push(JSON.stringify(init));
		b.fake.emitted.push(JSON.stringify(result));
		await settle();
		expect(parsed(b.out)).toEqual([init, result]);
		b.fake.emitted.end();
		expect(await b.running.done).toBe(0);
	});

	it("takes DevHub's user lines as the streaming input", async () => {
		const b = await bridge();
		const user = {
			type: "user",
			message: { role: "user", content: "hi" },
			parent_tool_use_id: null,
			session_id: "",
		};
		b.input.push(JSON.stringify(user));
		await settle();
		expect(b.fake.prompts).toEqual([user]);
	});

	it("answers the handshake with the SDK's initialization result", async () => {
		const b = await bridge();
		b.input.push(
			JSON.stringify({
				type: "control_request",
				request_id: "boot:1",
				request: { subtype: "initialize" },
			}),
		);
		await settle();
		expect(parsed(b.out)).toEqual([
			{
				type: "control_response",
				response: {
					subtype: "success",
					request_id: "boot:1",
					response: { commands: [], models: [] },
				},
			},
		]);
	});

	it("carries out interrupt, model, mode, tasks and MCP with the query's methods", async () => {
		const b = await bridge();
		const requests: Record<string, unknown>[] = [
			{ subtype: "interrupt" },
			{ subtype: "set_model", model: "opus" },
			{ subtype: "set_permission_mode", mode: "plan" },
			{ subtype: "stop_task", task_id: "t1" },
			{ subtype: "background_tasks", tool_use_id: "toolu_1" },
			{ subtype: "mcp_reconnect", serverName: "x" },
			{ subtype: "mcp_toggle", serverName: "x", enabled: false },
			{ subtype: "mcp_status" },
		];
		requests.forEach((request, index) =>
			b.input.push(
				JSON.stringify({
					type: "control_request",
					request_id: `r${String(index)}`,
					request,
				}),
			),
		);
		await settle();
		expect(b.fake.calls).toEqual([
			"interrupt",
			"setModel opus",
			"setPermissionMode plan",
			"stopTask t1",
			"backgroundTasks toolu_1",
			"reconnect x",
			"toggle x false",
		]);
		const responses = parsed(b.out).map(
			(each) => each.response as Record<string, unknown>,
		);
		expect(responses.every((each) => each.subtype === "success")).toBe(true);
		expect(
			responses.find((each) => each.request_id === "r4")!.response,
		).toEqual({ backgrounded: true });
		expect(
			responses.find((each) => each.request_id === "r7")!.response,
		).toEqual({ mcpServers: [] });
	});

	it("refuses a control request it has no SDK method for, saying why", async () => {
		const b = await bridge();
		b.input.push(
			JSON.stringify({
				type: "control_request",
				request_id: "r1",
				request: { subtype: "rewind_files" },
			}),
		);
		await settle();
		expect(parsed(b.out)).toEqual([
			{
				type: "control_response",
				response: {
					subtype: "error",
					request_id: "r1",
					error: unsupportedOnSdk("rewind_files"),
				},
			},
		]);
	});

	it("asks DevHub's permission UI through can_use_tool, and hands its answer to the SDK", async () => {
		const b = await bridge();
		const controller = new AbortController();
		const answer = b.fake.options().canUseTool(
			"Bash",
			{ command: "pwd" },
			{
				signal: controller.signal,
				toolUseID: "toolu_1",
				suggestions: [{ type: "addRules" }],
				decisionReason: "asked",
			},
		);
		await settle();
		const [request] = parsed(b.out);
		expect(request).toEqual({
			type: "control_request",
			request_id: "sdk-1",
			request: {
				subtype: "can_use_tool",
				tool_name: "Bash",
				input: { command: "pwd" },
				permission_suggestions: [{ type: "addRules" }],
				tool_use_id: "toolu_1",
				decision_reason: "asked",
			},
		});
		b.input.push(
			JSON.stringify({
				type: "control_response",
				response: {
					subtype: "success",
					request_id: "sdk-1",
					response: { behavior: "allow", updatedInput: { command: "pwd" } },
				},
			}),
		);
		expect(await answer).toEqual({
			behavior: "allow",
			updatedInput: { command: "pwd" },
		});
	});

	it("cancels the ask in DevHub when the SDK aborts it", async () => {
		const b = await bridge();
		const controller = new AbortController();
		const answer = b.fake
			.options()
			.canUseTool("Bash", {}, { signal: controller.signal, toolUseID: "t" });
		await settle();
		controller.abort();
		expect((await answer).behavior).toBe("deny");
		expect(parsed(b.out)[1]).toEqual({
			type: "control_cancel_request",
			request_id: "sdk-1",
		});
	});

	it("asks MCP elicitations the same way", async () => {
		const b = await bridge();
		const answer = b.fake.options().onElicitation(
			{
				serverName: "srv",
				message: "Sign in?",
				mode: "url",
				url: "https://x",
			},
			{ signal: new AbortController().signal },
		);
		await settle();
		expect(parsed(b.out)[0]!.request).toEqual({
			subtype: "elicitation",
			mcp_server_name: "srv",
			message: "Sign in?",
			mode: "url",
			url: "https://x",
		});
		b.input.push(
			JSON.stringify({
				type: "control_response",
				response: {
					subtype: "success",
					request_id: "sdk-1",
					response: { action: "accept" },
				},
			}),
		);
		expect(await answer).toEqual({ action: "accept" });
	});

	it("stops the query when the host stops it", async () => {
		const b = await bridge();
		b.running.stop();
		expect(b.fake.calls).toContain("close");
		expect(b.fake.options().abortController.signal.aborted).toBe(true);
	});
});

describe("the argv the CLI would have run, as SDK options", () => {
	it("resumes the same session, at the same message for a rewind", () => {
		expect(
			sdkOptionsFromArgv(["--resume", "s1", "--resume-session-at", "u9"]),
		).toMatchObject({ resume: "s1", resumeSessionAt: "u9" });
		expect(sdkOptionsFromArgv(["--resume=s2"]).resume).toBe("s2");
		// A side question's fork (`asideFork.ts`).
		expect(
			sdkOptionsFromArgv(["--no-session-persistence", "--max-turns", "1"]),
		).toMatchObject({ persistSession: false, maxTurns: 1 });
	});

	it("keeps model, effort, mode, the devhub skill's folder and DevHub's instructions", () => {
		const cli = claudeStructuredCommand({
			file: "claude",
			args: [
				"--model",
				"opus",
				"--effort",
				"high",
				"--permission-mode",
				"acceptEdits",
				"--add-dir=/skills/devhub",
				"--resume",
				"s1",
			],
			env: {},
		});
		const options = sdkOptionsFromArgv(cli.args);
		expect(options).toMatchObject({
			model: "opus",
			effort: "high",
			permissionMode: "acceptEdits",
			additionalDirectories: ["/skills/devhub"],
			resume: "s1",
			includePartialMessages: true,
			forwardSubagentText: true,
			disallowedTools: ["CronCreate", "ScheduleWakeup"],
			extraArgs: { "replay-user-messages": null },
		});
		expect(options.systemPrompt).toMatchObject({
			type: "preset",
			preset: "claude_code",
		});
		expect(
			(options.systemPrompt as { append: string }).append.length,
		).toBeGreaterThan(0);
		// The SDK's own flags are not passed on twice.
		expect(Object.keys(options.extraArgs ?? {})).not.toContain("input-format");
		expect(Object.keys(options.extraArgs ?? {})).not.toContain(
			"permission-prompt-tool",
		);
	});
});

describe("a flag that takes several words", () => {
	it("takes every word up to the next flag, as Claude does, and only its own after `=`", () => {
		expect(
			sdkOptionsFromArgv([
				"--tools",
				"Read,Edit",
				"Bash",
				"--allowedTools",
				"Read",
				"Edit",
				"--add-dir",
				"/a",
				"/b",
				"--disallowedTools=CronCreate",
				"--model",
				"opus",
			]),
		).toMatchObject({
			tools: ["Read", "Edit", "Bash"],
			allowedTools: ["Read", "Edit"],
			additionalDirectories: ["/a", "/b"],
			disallowedTools: ["CronCreate"],
			model: "opus",
		});
	});
});

describe("a bare profile on the SDK backend", () => {
	it("starts with no built-in tools, no setting sources, no MCP server, no skills, and the bare prompt as the whole system prompt", async () => {
		const cli = guiAgentCli(
			{
				kind: "claude",
				command: "claude",
				args: ["--model", "haiku", "--effort", "low"],
				bare: true,
			},
			{ env: {} },
		);
		const { fake, running } = await bridge(cli.args);
		// What the bridge hands the SDK's query().
		const options = fake.options();
		running.stop();
		expect(options).toMatchObject({
			model: "haiku",
			effort: "low",
			tools: [],
			settingSources: [],
			strictMcpConfig: true,
			systemPrompt: BARE_INSTRUCTIONS,
			extraArgs: { "disable-slash-commands": null },
		});
		// None of DevHub's own instructions, skills or plugins.
		expect(options.additionalDirectories).toBeUndefined();
		expect(options.plugins).toBeUndefined();
		expect(JSON.stringify(options)).not.toContain(
			guiAgentInstructions(undefined).slice(0, 40),
		);
	});

	it("is not what an ordinary profile starts with", () => {
		const options = sdkOptionsFromArgv(
			guiAgentCli({ kind: "claude", command: "claude", args: [] }, { env: {} })
				.args,
		);
		expect(options.tools).toBeUndefined();
		expect(options.settingSources).toBeUndefined();
		expect(options.strictMcpConfig).toBeUndefined();
	});
});

describe("a leader's charter on the SDK backend", () => {
	/**
	 * A leader on API billing keeps its charter: the file flag is passed on to
	 * the SDK's Claude Code as it is, which adds its text to the appended
	 * prompt as the CLI does (`withOrchestratorSkill`).
	 */
	it("passes --append-system-prompt-file on, beside DevHub's appended instructions", () => {
		const cli = claudeStructuredCommand({
			file: "claude",
			args: ["--append-system-prompt-file", "/charters/c.md"],
			env: {},
		});
		const options = sdkOptionsFromArgv(cli.args);
		expect(options.extraArgs).toMatchObject({
			"append-system-prompt-file": "/charters/c.md",
		});
		expect(
			(options.systemPrompt as { append: string }).append.length,
		).toBeGreaterThan(0);
	});
});

describe("the API key goes into the SDK's env option only", () => {
	it("is put in env as ANTHROPIC_API_KEY, the Agent's DevHub variables kept, Claude Code's identity left to the SDK", () => {
		const env = sdkEnvironment(
			{
				PATH: "/devhub/bin:/bin",
				DEVHUB_ORIGIN: "origin",
				DEVHUB_CONTEXT: "context",
				CLAUDE_CODE_ENTRYPOINT: "inherited",
				CLAUDE_AGENT_SDK_VERSION: "inherited",
				CLAUDECODE: "1",
				ANTHROPIC_AUTH_TOKEN: "other",
				CLAUDE_CODE_OAUTH_TOKEN: "oauth",
				ELECTRON_RUN_AS_NODE: "1",
			},
			KEY,
		);
		expect(env).toEqual({
			PATH: "/devhub/bin:/bin",
			DEVHUB_ORIGIN: "origin",
			DEVHUB_CONTEXT: "context",
			ANTHROPIC_API_KEY: KEY,
		});
	});

	it("is never in the backend's argv, only where it is", () => {
		const command = sdkBackendCommand(
			{ file: "claude", args: ["--resume", "s1"], env: {} },
			{
				electron: "/App/DevHub",
				script: "/App/out/main/agent/conversation/claude/sdkBridgeMain.js",
				keyFile: "/home/user/.devhub/secrets/a1.ANTHROPIC_API_KEY",
			},
		);
		expect(command.file).toBe("/bin/sh");
		expect(command.args.slice(2)).toEqual([
			"devhub-agent-sdk",
			"/App/DevHub",
			"/App/out/main/agent/conversation/claude/sdkBridgeMain.js",
			"file",
			"/home/user/.devhub/secrets/a1.ANTHROPIC_API_KEY",
			"claude",
			"",
			"--resume",
			"s1",
		]);
		expect(JSON.stringify(command)).not.toContain(KEY);
		expect(command.env).toEqual({});
		expect(bridgeArgv(["--devhub-api-key", "file", "/k", "--", "-p"])).toEqual({
			place: { kind: "file", path: "/k" },
			cli: ["-p"],
		});
		// Nothing but a file the key was placed in: no variable, no Keychain.
		expect(() =>
			bridgeArgv(["--devhub-api-key", "env", "K", "--", "-p"]),
		).toThrow(/env is not a place an API key is handed over in/u);
	});

	it("is not in a line the bridge prints or a complaint it makes", async () => {
		const b = await bridge();
		b.input.push("not json");
		b.input.push(
			JSON.stringify({
				type: "control_request",
				request_id: "r",
				request: { subtype: "initialize" },
			}),
		);
		await settle();
		expect([...b.out, ...b.err].join("\n")).not.toContain(KEY);
		expect(b.fake.options().env.ANTHROPIC_API_KEY).toBe(KEY);
	});

	it("is read from the file placed for it, which is gone once read, and a file with none is refused without a key", async () => {
		// The gitignored scratch root; never the OS temp directory.
		const root = fileURLToPath(
			new URL("../../../../../../../.spike/", import.meta.url),
		);
		mkdirSync(root, { recursive: true });
		const directory = mkdtempSync(join(root, "sdk-key-"));
		try {
			const path = join(directory, "a1.ANTHROPIC_API_KEY");
			writeFileSync(path, `${KEY}\n`, { mode: 0o600 });
			expect(await readApiKey({ kind: "file", path })).toBe(KEY);
			expect(existsSync(path)).toBe(false);
			await expect(readApiKey({ kind: "file", path })).rejects.toThrow(
				/no API key could be read from the file/u,
			);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe("the bridge without a key", () => {
	it("reads the CLI and the fallback file from its argv", () => {
		expect(
			bridgeArgv([
				"--devhub-api-key",
				"file",
				"/k",
				"--devhub-cli",
				"/bin/claude",
				"--devhub-fallback",
				"/u/claude-backend-fallback/a1",
				"--",
				"--resume",
				"s1",
			]),
		).toEqual({
			place: { kind: "file", path: "/k" },
			cli: ["--resume", "s1"],
			program: "/bin/claude",
			fallback: "/u/claude-backend-fallback/a1",
		});
	});
	it("takes a key it cannot read (no file, an empty one) as no key", async () => {
		await expect(
			readApiKey({ kind: "file", path: "/nonexistent/devhub-key" }),
		).rejects.toBeInstanceOf(NoApiKey);
	});
	it("runs the CLI on the same session instead, and leaves the fallback file for main", async () => {
		const spawned: { program: string; args: string[]; env: unknown }[] = [];
		const written: string[] = [];
		const complaints: string[] = [];
		const status = await runCliInstead(
			"/bin/claude",
			["--resume", "s1", "--output-format", "stream-json"],
			"/u/claude-backend-fallback/a1",
			{
				spawn: ((
					program: string,
					args: string[],
					options: { env: unknown },
				) => {
					spawned.push({ program, args, env: options.env });
					const child = new EventEmitter() as EventEmitter & {
						kill: () => void;
					};
					child.kill = () => undefined;
					setTimeout(() => child.emit("exit", 0, null), 0);
					return child;
				}) as never,
				writeFile: async (path) => {
					written.push(path);
				},
				complain: (text) => complaints.push(text),
				environment: { PATH: "/bin", ELECTRON_RUN_AS_NODE: "1" },
			},
		);
		expect(status).toBe(0);
		expect(spawned).toEqual([
			{
				program: "/bin/claude",
				args: ["--resume", "s1", "--output-format", "stream-json"],
				env: { PATH: "/bin" },
			},
		]);
		expect(written).toEqual(["/u/claude-backend-fallback/a1"]);
		expect(complaints.join(" ")).not.toContain(KEY);
	});
});
