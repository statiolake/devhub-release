/**
 * The background usage readers, against scripted CLIs: what each one is sent
 * (control requests and account reads only — never anything that starts a
 * turn), how its answers are decoded, how often it asks, how its readings
 * merge with a GUI Agent's, that each reading is its own process, killed
 * after, that a failure is said once per streak and retried with a backoff,
 * that the reader's status reaches the wire, and what the log says.
 */

import { textOrJson } from "../../model/jsonValue.js";
import { anAgentProfileId } from "../../model/ids.testKit.js";
import type { ConfiguredProgram } from "../../model/configuredProgram.js";
import { describe, expect, it, vi } from "vitest";
import type { UsageLimitsWire } from "../../ipc/usageLimits.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { UsageReading } from "../../model/usage.js";
import { NamedFailure } from "../../model/failure.js";
import { decodeUsage } from "../agent/conversation/claude/usageWindows.js";
import { rateLimits } from "../agent/conversation/codex/decode.js";
import { Reader } from "../agent/conversation/codex/reader.js";
import { ProtocolMismatch } from "../agent/conversation/protocolAdapter.js";
import type { MachineCommand } from "../runtime/runtime.js";
import {
	UsageLimits,
	type UsageNote,
	type UsageProblem,
	usageReadingListener,
} from "./usageLimits.js";
import {
	AGENT_SKIP_MAX_MS,
	BACKOFF_MS,
	pollInterval,
	QUIET_INTERVAL_MS,
	READ_TIMEOUT_MS,
	startUsageReaders,
} from "./usageReaders.js";
import { Refusal } from "../../model/refusal.js";
import { type LineProcess, ProcessEnded } from "../process/lineProcess.js";
import { wrong } from "../../model/fake.testKit.js";

// ---------------------------------------------------------------------------
// Scripted CLIs.

type Answer = (message: Record<string, unknown>) => readonly object[] | "end";

class ScriptedProcess implements LineProcess {
	readonly sent: Record<string, unknown>[] = [];
	readonly #lines: ((line: string) => void)[] = [];
	readonly #ended = new AbortController();
	readonly ended = this.#ended.signal;
	killed = false;

	constructor(
		readonly command: MachineCommand,
		private readonly answer: Answer,
		start?: (process: ScriptedProcess) => void,
	) {
		if (start !== undefined)
			queueMicrotask(() => {
				start(this);
			});
	}

	send(message: object): void {
		const sent = message as Record<string, unknown>;
		this.sent.push(sent);
		queueMicrotask(() => {
			const said = this.answer(sent);
			if (said === "end") {
				this.end("exit code 1");
				return;
			}
			for (const line of said) this.say(line);
		});
	}

	onLine(listener: (line: string) => void): void {
		this.#lines.push(listener);
	}

	say(line: object | string): void {
		const text = textOrJson(line);
		for (const listener of this.#lines) listener(text);
	}

	end(why: string | Error): void {
		if (!this.#ended.signal.aborted)
			this.#ended.abort(
				typeof why === "string" ? new Refusal(why, "終了しました。") : why,
			);
	}

	inputClosed = false;

	closeInput(): void {
		this.inputClosed = true;
	}

	kill(): void {
		this.killed = true;
		this.end("killed");
	}
}

/** Claude's answer to a control request, succeeding with `response`. */
function claudeSuccess(message: Record<string, unknown>, response: object) {
	return {
		type: "control_response",
		response: {
			subtype: "success",
			request_id: message["request_id"],
			response,
		},
	};
}

const CLAUDE_USAGE = {
	subscription_type: "max",
	rate_limits_available: true,
	rate_limits: {
		five_hour: {
			utilization: 91,
			resets_at: "2026-09-28T14:59:59.559705+00:00",
			limit_dollars: null,
		},
		seven_day: {
			utilization: 34,
			resets_at: "2026-10-04T13:59:59.559729+00:00",
			limit_dollars: null,
		},
		seven_day_opus: null,
		some_internal_cap: { utilization: 0.7, resets_at: null },
	},
	limits: [],
	model_scoped: [],
};

function claude(usage: () => object): Answer {
	return (message) => {
		const request = message["request"] as { subtype: string };
		switch (request.subtype) {
			case "initialize":
				return [
					// What a hook or the CLI says unasked is not an answer.
					{ type: "system", subtype: "status", session_id: "x" },
					claudeSuccess(message, { commands: [] }),
				];
			case "get_usage":
				return [claudeSuccess(message, usage())];
			default:
				throw new Error(`unexpected ${request.subtype}`);
		}
	};
}

const CODEX_LIMITS = {
	rateLimits: {
		limitId: "codex",
		limitName: null,
		primary: {
			usedPercent: 76,
			windowDurationMins: 300,
			resetsAt: 1_790_625_408,
		},
		secondary: {
			usedPercent: 2,
			windowDurationMins: 10_080,
			resetsAt: 1_791_091_364,
		},
		credits: null,
		planType: "plus",
		rateLimitReachedType: null,
	},
	rateLimitsByLimitId: {},
};

function codex(
	account: string | null,
	limits: () => object = () => CODEX_LIMITS,
): Answer {
	return (message) => {
		const id = message["id"];
		switch (message["method"]) {
			case "initialize":
				return [
					{ id, result: { userAgent: "devhub/0.154.0 (Mac OS)" } },
					// A notification is not an answer.
					{ method: "remoteControl/status/changed", params: {} },
				];
			case "initialized":
				return [];
			case "account/read":
				return [
					{
						id,
						result: {
							account: account === null ? null : { type: account },
							requiresOpenaiAuth: true,
						},
					},
				];
			case "account/rateLimits/read":
				return [{ id, result: limits() }];
			default:
				throw new Error(`unexpected ${String(message["method"])}`);
		}
	};
}

function profile(
	kind: ConfiguredAgentProfile["kind"],
	display_name = kind === "claude" ? "Claude" : "Codex",
): ConfiguredAgentProfile {
	return {
		id: anAgentProfileId(`${kind}-${display_name}`),
		display_name,
		kind,
		command: kind,
		args: ["--model", "something", "--resume", "abc"],
		env: { PROFILE_VAR: "1" },
	};
}

function acpProfile(
	display_name: string,
	command: string,
): ConfiguredAgentProfile {
	return {
		id: anAgentProfileId(`acp-${display_name}`),
		display_name,
		kind: "acp",
		command,
		args: ["acp"],
		env: { PROFILE_VAR: "1" },
	};
}

/** An ACP server answering `initialize` with `agentInfo`; nothing else. */
function acpServer(agentInfo: object): Answer {
	return (message) => {
		if (message["method"] !== "initialize")
			throw new Error(`unexpected ${String(message["method"])}`);
		return [
			{ jsonrpc: "2.0", method: "session/update", params: {} },
			{
				jsonrpc: "2.0",
				id: message["id"],
				result: { protocolVersion: 1, agentInfo },
			},
		];
	};
}

/** `agy usage --json` as Antigravity CLI 1.5.32 documents it, signed in. */
const AGY_USAGE = {
	command: {
		name: "usage",
		data: {
			description: "Model quota",
			groups: [
				{
					name: "Gemini Models",
					description: "Models within this group",
					buckets: [
						{
							id: "gemini-weekly",
							name: "Weekly Limit Remaining",
							window: "weekly",
							remaining_fraction: 0.75,
							reset_time: "2026-12-16T12:16:58Z",
						},
						{
							id: "gemini-5h",
							name: "5h Limit Remaining",
							window: "5h",
							remaining_fraction: 0.5,
							reset_time: "2026-12-16T01:24:32Z",
						},
					],
				},
			],
		},
	},
};

/**
 * `agy`: an ACP server when started with `acp`; with `usage`, it writes
 * `output` and ends with `code`, sent nothing.
 */
function agy(
	output: () => {
		readonly lines: readonly string[];
		readonly code: number;
		readonly stderr?: string;
	},
) {
	return (process: ScriptedProcess) => {
		if (process.command.args[0] !== "usage") return;
		const { lines, code, stderr } = output();
		for (const line of lines) process.say(line);
		process.end(
			new ProcessEnded(
				`/opt/bin/agy stopped (exit code ${String(code)})${stderr === undefined ? "" : `: ${stderr}`}`,
				code,
				`agy が終了しました（終了コード ${String(code)}）${stderr === undefined ? "" : `（agy: ${stderr}）`}。`,
			),
		);
	};
}

/**
 * Readers over scripted CLIs, `reads` reads each before they are stopped by
 * the test's clock, which records each interval asked for.
 */
function harness(options: {
	readonly profiles: readonly ConfiguredAgentProfile[];
	readonly answers: Partial<Record<string, Answer>>;
	/** What a process of that name does as it starts, unasked. */
	readonly starts?: Partial<Record<string, (process: ScriptedProcess) => void>>;
	readonly missing?: readonly string[];
	readonly environment?: () => Promise<Record<string, string>>;
	readonly spawnThrows?: () => boolean;
	readonly now?: () => number;
	readonly quiet?: () => boolean;
	readonly agentReadAt?: () => number | undefined;
}) {
	const limits = new UsageLimits(options.now);
	const published: UsageLimitsWire[] = [];
	const listener = usageReadingListener(limits, (wire) => published.push(wire));
	const processes: ScriptedProcess[] = [];
	const intervals: number[] = [];
	const reports: NamedFailure[] = [];
	const readings: UsageReading[] = [];
	const notes: UsageNote[] = [];
	const problems: UsageProblem[] = [];
	const logs: string[] = [];
	const resolved: string[] = [];
	const ticks: (() => void)[] = [];
	/** How many processes were alive when each one was started. */
	const aliveAtSpawn: number[] = [];
	const readers = startUsageReaders({
		profiles: options.profiles,
		runtime: {
			resolveProgram: (configured) => {
				resolved.push(configured);
				return Promise.resolve<ConfiguredProgram>(
					options.missing?.includes(configured)
						? {
								kind: "unavailable",
								configured,
								lookup: { kind: "path", directories: [] },
							}
						: { kind: "absolute_path", value: `/opt/bin/${configured}` },
				);
			},
			environment:
				options.environment ??
				(() => Promise.resolve({ PATH: "/usr/bin", HOME: "/home/testuser" })),
			home: () => Promise.resolve("/home/testuser"),
			// Asked for a profile's secrets alone, and these have none.
			exec: () => Promise.reject(new Error("no secrets here")),
			names: {},
		},
		searchPath: "/usr/bin",
		clientVersion: "0.1.0",
		spawn: (command) => {
			if (options.spawnThrows?.() === true) {
				throw new Error(`spawn ${command.file} ENOENT`);
			}
			const name = command.file.split("/").at(-1)!;
			const answer = options.answers[name];
			if (answer === undefined) throw new Error(`no script for ${name}`);
			aliveAtSpawn.push(processes.filter((one) => !one.killed).length);
			const process = new ScriptedProcess(
				command,
				answer,
				options.starts?.[name],
			);
			processes.push(process);
			return process;
		},
		deliver: (cli, reading) => {
			readings.push(reading);
			listener.deliver(cli, reading);
		},
		note: (cli, note) => {
			notes.push(note);
			listener.note(cli, note);
		},
		problem: (cli, problem) => {
			problems.push(problem);
			listener.problem(cli, problem);
		},
		report: (failure) => reports.push(failure),
		log: (line) => logs.push(line),
		...(options.now === undefined ? {} : { now: options.now }),
		quiet: options.quiet ?? (() => false),
		...(options.agentReadAt === undefined
			? {}
			: { agentReadAt: options.agentReadAt }),
		// The test's clock: every reader's next read waits for `next()`.
		wait: (ms, signal) => {
			intervals.push(ms);
			return new Promise<void>((resolve) => {
				ticks.push(resolve);
				signal.addEventListener("abort", () => resolve(), { once: true });
			});
		},
	});
	return {
		limits,
		published,
		processes,
		aliveAtSpawn,
		intervals,
		reports,
		readings,
		notes,
		problems,
		logs,
		resolved,
		readers,
		next: () => {
			for (const tick of ticks.splice(0)) tick();
		},
	};
}

// ---------------------------------------------------------------------------

describe("decoding a usage reading", () => {
	it("reads Claude's get_usage: already 0–100, the reset an ISO time, its five-hour and seven-day windows", () => {
		expect(decodeUsage(CLAUDE_USAGE, "2.1.0")).toEqual({
			kind: "windows",
			windows: [
				{
					window: "5-hour",
					durationMinutes: 300,
					usedPercent: 91,
					resetsAt: Date.parse("2026-09-28T14:59:59.559Z"),
				},
				{
					window: "7-day",
					durationMinutes: 10_080,
					usedPercent: 34,
					resetsAt: Date.parse("2026-10-04T13:59:59.559Z"),
				},
			],
		});
	});

	it("reads Claude's extra usage: enabled, the monthly limit and what is used, in cents", () => {
		const reading = decodeUsage(
			{
				...CLAUDE_USAGE,
				rate_limits: {
					...CLAUDE_USAGE.rate_limits,
					extra_usage: {
						is_enabled: true,
						monthly_limit: 10_000,
						used_credits: 2_714,
						utilization: 27,
						currency: "USD",
					},
				},
			},
			undefined,
		);
		expect(reading?.kind === "windows" && reading.extraUsage).toEqual({
			enabled: true,
			monthlyLimit: 10_000,
			used: 2_714,
			utilization: 27,
			currency: "USD",
		});
		// No limit set: the limit and utilization are null, not 0.
		const unlimited = decodeUsage(
			{
				...CLAUDE_USAGE,
				rate_limits: {
					...CLAUDE_USAGE.rate_limits,
					extra_usage: {
						is_enabled: true,
						monthly_limit: null,
						used_credits: 1_240,
						utilization: null,
						currency: null,
					},
				},
			},
			undefined,
		);
		expect(unlimited?.kind === "windows" && unlimited.extraUsage).toEqual({
			enabled: true,
			monthlyLimit: undefined,
			used: 1_240,
			utilization: undefined,
			currency: undefined,
		});
		// None said, or null: no extra usage on the reading.
		const none = decodeUsage(CLAUDE_USAGE, undefined);
		expect(none?.kind === "windows" && "extraUsage" in none).toBe(false);
		expect(() =>
			decodeUsage(
				{
					...CLAUDE_USAGE,
					rate_limits: {
						...CLAUDE_USAGE.rate_limits,
						extra_usage: { is_enabled: "yes" },
					},
				},
				undefined,
			),
		).toThrow(/extra_usage\.is_enabled/u);
	});

	it("carries the extra usage to the readout's wire", () => {
		const limits = new UsageLimits(() => 5_000);
		const published: UsageLimitsWire[] = [];
		const listener = usageReadingListener(
			limits,
			(wire) => published.push(wire),
			() => {},
		);
		listener.deliver("claude", {
			kind: "windows",
			windows: [],
			extraUsage: {
				enabled: true,
				monthlyLimit: 10_000,
				used: 2_000,
				utilization: 20,
				currency: "USD",
			},
		});
		expect(
			published.at(-1)?.clis.find((one) => one.cli === "claude")?.extraUsage,
		).toEqual({
			enabled: true,
			monthlyLimit: 10_000,
			used: 2_000,
			utilization: 20,
			currency: "USD",
			readAt: 5_000,
		});
	});

	it("names Claude's windows as the stream's rate_limit_event does, so the two are one window", () => {
		const reading = decodeUsage(CLAUDE_USAGE, undefined);
		expect(
			reading?.kind === "windows" && reading.windows.map((one) => one.window),
		).toEqual(["5-hour", "7-day"]);
	});

	it("reads a Claude sign-in without plan limits as that, not as a failure", () => {
		expect(
			decodeUsage(
				{
					subscription_type: null,
					rate_limits_available: false,
					rate_limits: null,
				},
				undefined,
			),
		).toEqual({ kind: "no_plan_limits" });
	});

	it("leaves out a Claude window the account has not started", () => {
		expect(
			decodeUsage(
				{
					rate_limits_available: true,
					rate_limits: {
						five_hour: null,
						seven_day: { utilization: 3, resets_at: null },
					},
				},
				undefined,
			),
		).toEqual({
			kind: "windows",
			windows: [
				{
					window: "7-day",
					durationMinutes: 10_080,
					usedPercent: 3,
					resetsAt: undefined,
				},
			],
		});
	});

	it("reads a plan without a five-hour limit (Ultra) whose five-hour window is there with nothing in it", () => {
		// The SDK's types allow `utilization: null`; the CLI's own /usage
		// leaves such a window out. It was a mismatch, and so no reading at all.
		expect(
			decodeUsage(
				{
					subscription_type: "ultra",
					rate_limits_available: true,
					rate_limits: {
						five_hour: { utilization: null, resets_at: null },
						seven_day: {
							utilization: 12,
							resets_at: "2026-10-04T13:59:59.559729+00:00",
						},
						seven_day_opus: null,
					},
				},
				undefined,
			),
		).toEqual({
			kind: "windows",
			windows: [
				{
					window: "7-day",
					durationMinutes: 10_080,
					usedPercent: 12,
					resetsAt: Date.parse("2026-10-04T13:59:59.559Z"),
				},
			],
		});
	});

	it("reads every week the plan has: per-model ones by key and by model_scoped, after the account's, each by its own name", () => {
		const reading = decodeUsage(
			{
				subscription_type: "ultra",
				rate_limits_available: true,
				rate_limits: {
					seven_day: {
						utilization: 30,
						resets_at: "2026-10-04T13:59:59Z",
						limit_dollars: null,
					},
					seven_day_sonnet: { utilization: 5, resets_at: null },
					seven_day_oauth_apps: { utilization: 1, resets_at: null },
					seven_day_opus: {
						utilization: 60,
						resets_at: "2026-10-05T00:00:00Z",
					},
					model_scoped: [
						{
							display_name: "Fable",
							utilization: 80,
							resets_at: "2026-10-06T00:00:00Z",
						},
						// The same model's week as `seven_day_opus`: read once.
						{ display_name: "Opus", utilization: 60, resets_at: null },
						{ display_name: "Haiku", utilization: null, resets_at: null },
					],
					// The endpoint's body is passed through: not read.
					limits: [{ kind: "weekly_all", percent: 30 }],
				},
			},
			undefined,
		);
		expect(
			reading?.kind === "windows" &&
				reading.windows.map(({ window, of, durationMinutes, usedPercent }) => ({
					window,
					of,
					durationMinutes,
					usedPercent,
				})),
		).toEqual([
			{ window: "7-day", durationMinutes: 10_080, usedPercent: 30 },
			{
				window: "7-day Opus",
				of: "Opus",
				durationMinutes: 10_080,
				usedPercent: 60,
			},
			{
				window: "7-day Sonnet",
				of: "Sonnet",
				durationMinutes: 10_080,
				usedPercent: 5,
			},
			{
				window: "7-day OAuth apps",
				of: "OAuth apps",
				durationMinutes: 10_080,
				usedPercent: 1,
			},
			{
				window: "7-day Fable",
				of: "Fable",
				durationMinutes: 10_080,
				usedPercent: 80,
			},
		]);
	});

	it("reads a plan with per-model weeks alone", () => {
		const reading = decodeUsage(
			{
				rate_limits_available: true,
				rate_limits: {
					five_hour: null,
					seven_day: null,
					model_scoped: [
						{ display_name: "Fable", utilization: 7, resets_at: null },
					],
				},
			},
			undefined,
		);
		expect(reading?.kind === "windows" && reading.windows).toEqual([
			{
				window: "7-day Fable",
				of: "Fable",
				durationMinutes: 10_080,
				usedPercent: 7,
				resetsAt: undefined,
			},
		]);
	});

	it("refuses a Claude answer in any other shape, saying where", () => {
		const bad = (payload: object) => () => decodeUsage(wrong(payload), "2.1.0");
		expect(bad({ rate_limits: {} })).toThrow(ProtocolMismatch);
		expect(bad({ rate_limits: {} })).toThrow(
			/rate_limits_available: expected a boolean/u,
		);
		expect(
			bad({
				rate_limits_available: true,
				rate_limits: { five_hour: { utilization: "91%", resets_at: null } },
			}),
		).toThrow(
			/rate_limits\.five_hour\.utilization: expected a number \(CLI 2\.1\.0\)/u,
		);
		expect(
			bad({
				rate_limits_available: true,
				rate_limits: { five_hour: { utilization: 1, resets_at: "tomorrow" } },
			}),
		).toThrow(/five_hour\.resets_at: expected an ISO 8601 time/u);
		expect(
			bad({
				rate_limits_available: true,
				rate_limits: { seven_day_opus: { utilization: "60" } },
			}),
		).toThrow(/rate_limits\.seven_day_opus\.utilization: expected a number/u);
		expect(
			bad({
				rate_limits_available: true,
				rate_limits: { model_scoped: [{ utilization: 1, resets_at: null }] },
			}),
		).toThrow(/model_scoped\[0\]\.display_name: expected a string/u);
		expect(bad({ rate_limits_available: true })).toThrow(
			/rate_limits: expected an object/u,
		);
	});

	it("reads Codex's account/rateLimits/read: the reset in seconds becomes milliseconds, windows named by length", () => {
		expect(rateLimits(new Reader(undefined), CODEX_LIMITS, "result")).toEqual({
			windows: [
				{
					window: "5-hour",
					durationMinutes: 300,
					usedPercent: 76,
					resetsAt: 1_790_625_408_000,
				},
				{
					window: "7-day",
					durationMinutes: 10_080,
					usedPercent: 2,
					resetsAt: 1_791_091_364_000,
				},
			],
		});
		// A window whose length Codex does not say is named by its slot, and
		// has no length.
		expect(
			rateLimits(
				new Reader(undefined),
				{
					rateLimits: {
						primary: {
							usedPercent: 5,
							windowDurationMins: null,
							resetsAt: null,
						},
					},
				},
				"result",
			),
		).toEqual({
			windows: [
				{
					window: "primary",
					durationMinutes: undefined,
					usedPercent: 5,
					resetsAt: undefined,
				},
			],
		});
		expect(() =>
			rateLimits(
				new Reader("0.154.0"),
				{ rateLimits: { primary: { usedPercent: "a" } } },
				"result",
			),
		).toThrow(/result\.rateLimits\.primary\.usedPercent: expected a number/u);
	});
});

describe("how often a reader asks", () => {
	const at = (...used: number[]): UsageReading => ({
		kind: "windows",
		windows: used.map((usedPercent, index) => ({
			window: String(index),
			durationMinutes: undefined,
			usedPercent,
			resetsAt: undefined,
		})),
	});

	it("follows Codex's TUI: 60 s, 30 s from 75%, 15 s from 90%, 5 s from 99%, by the most used window", () => {
		expect(pollInterval("codex", at(10, 74.9))).toBe(60_000);
		expect(pollInterval("codex", at(75, 1))).toBe(30_000);
		expect(pollInterval("codex", at(1, 90))).toBe(15_000);
		expect(pollInterval("codex", at(99))).toBe(5_000);
		expect(pollInterval("codex", at())).toBe(60_000);
		expect(pollInterval("codex", { kind: "no_plan_limits" })).toBe(60_000);
	});

	it("asks Claude's experimental endpoint once a minute until a window reaches 90%", () => {
		expect(pollInterval("claude", at(89.9))).toBe(60_000);
		expect(pollInterval("claude", at(75))).toBe(60_000);
		expect(pollInterval("claude", at(90))).toBe(15_000);
		expect(pollInterval("claude", at(50, 99.5))).toBe(5_000);
		expect(pollInterval("claude", { kind: "no_plan_limits" })).toBe(60_000);
	});
});

describe("the background usage readers", () => {
	it("send Claude control requests only, never a message, and start it without the profile's arguments", async () => {
		const h = harness({
			profiles: [profile("claude")],
			answers: { claude: claude(() => CLAUDE_USAGE) },
		});
		await vi.waitFor(() => expect(h.intervals).toHaveLength(1));
		h.next();
		await vi.waitFor(() => expect(h.intervals).toHaveLength(2));
		h.readers.stop();
		const [process] = h.processes;
		expect(process!.command).toEqual({
			file: "/opt/bin/claude",
			args: [
				"-p",
				"--input-format",
				"stream-json",
				"--output-format",
				"stream-json",
				"--verbose",
				"--no-session-persistence",
				"--strict-mcp-config",
				"--settings",
				'{"disableAllHooks":true}',
			],
			env: { PATH: "/usr/bin", HOME: "/home/testuser", PROFILE_VAR: "1" },
		});
		// A process per reading: a handshake and one read each, then stopped.
		expect(h.processes).toHaveLength(2);
		for (const each of h.processes) {
			expect(each.sent).toEqual([
				{
					type: "control_request",
					request_id: "devhub-usage-1",
					request: { subtype: "initialize" },
				},
				{
					type: "control_request",
					request_id: "devhub-usage-2",
					request: { subtype: "get_usage", skip_behaviors: true },
				},
			]);
			expect(each.killed).toBe(true);
		}
		expect(h.aliveAtSpawn).toEqual([0, 0]);
		// 91% of the five-hour window: 15 s.
		expect(h.intervals).toEqual([15_000, 15_000]);
		expect(h.reports).toEqual([]);
	});

	it("send Codex its handshake, account reads and rate-limit reads only, never a thread or a turn", async () => {
		const h = harness({
			profiles: [profile("codex")],
			answers: { codex: codex("chatgpt") },
		});
		await vi.waitFor(() => expect(h.intervals).toHaveLength(1));
		h.next();
		await vi.waitFor(() => expect(h.intervals).toHaveLength(2));
		h.readers.stop();
		const [process] = h.processes;
		expect(process!.command.args).toEqual(["app-server"]);
		// A process per reading: a handshake and one read each, then stopped.
		expect(h.processes).toHaveLength(2);
		for (const each of h.processes) {
			expect(each.sent).toEqual([
				{
					id: 0,
					method: "initialize",
					params: {
						clientInfo: { name: "devhub", title: "DevHub", version: "0.1.0" },
						capabilities: { experimentalApi: false, requestAttestation: false },
					},
				},
				{ method: "initialized" },
				{ id: 1, method: "account/read", params: {} },
				{
					id: 2,
					method: "account/rateLimits/read",
					params: { excludeResetCreditDetails: true },
				},
			]);
			expect(each.killed).toBe(true);
		}
		// 76% of the five-hour window: 30 s.
		expect(h.intervals).toEqual([30_000, 30_000]);
		expect(h.limits.wire().clis[1]).toEqual({
			cli: "codex",
			read: { at: expect.any(Number) as number, by: "reader" },
			windows: [
				{
					window: "5-hour",
					durationMinutes: 300,
					usedPercent: 76,
					resetsAt: 1_790_625_408_000,
				},
				{
					window: "7-day",
					durationMinutes: 10_080,
					usedPercent: 2,
					resetsAt: 1_791_091_364_000,
				},
			],
		});
	});

	it("read each kind once, with its first profile", async () => {
		const h = harness({
			profiles: [
				profile("cursor"),
				profile("claude", "First"),
				profile("claude", "Second"),
				profile("codex"),
			],
			answers: { claude: claude(() => CLAUDE_USAGE), codex: codex("chatgpt") },
		});
		await vi.waitFor(() => expect(h.intervals).toHaveLength(2));
		h.readers.stop();
		expect(h.processes.map((one) => one.command.file)).toEqual([
			"/opt/bin/claude",
			"/opt/bin/codex",
		]);
	});

	it("merge a reading with a GUI Agent's by the one rule: per window, the later reset, then the more used", async () => {
		const h = harness({
			profiles: [profile("claude")],
			answers: { claude: claude(() => CLAUDE_USAGE) },
		});
		const fiveHourReset = Date.parse("2026-09-28T14:59:59.559Z");
		// A GUI Agent's journal replays: more used of the same window, and a
		// seven-day reading from before its last reset.
		h.limits.observe("claude", {
			window: "5-hour",
			durationMinutes: 300,
			usedPercent: 95,
			resetsAt: fiveHourReset,
		});
		h.limits.observe("claude", {
			window: "7-day",
			durationMinutes: 10_080,
			usedPercent: 80,
			resetsAt: 1_000,
		});
		await vi.waitFor(() => expect(h.intervals).toHaveLength(1));
		h.readers.stop();
		expect(h.limits.wire().clis[0]).toEqual({
			cli: "claude",
			read: { at: expect.any(Number) as number, by: "reader" },
			windows: [
				{
					window: "5-hour",
					durationMinutes: 300,
					usedPercent: 95,
					resetsAt: fiveHourReset,
				},
				{
					window: "7-day",
					durationMinutes: 10_080,
					usedPercent: 34,
					resetsAt: Date.parse("2026-10-04T13:59:59.559Z"),
				},
			],
		});
		expect(h.published.at(-1)).toEqual(h.limits.wire());
	});

	it("say a sign-in without plan limits as a state, quietly, and take it back when windows are read", async () => {
		let available = false;
		const h = harness({
			profiles: [profile("claude"), profile("codex")],
			answers: {
				claude: claude(() =>
					available
						? CLAUDE_USAGE
						: { rate_limits_available: false, rate_limits: null },
				),
				codex: codex("apiKey"),
			},
		});
		await vi.waitFor(() => expect(h.intervals).toHaveLength(2));
		expect(h.limits.wire()).toEqual({
			clis: [
				{
					cli: "claude",
					note: "no_plan_limits",
					read: { at: expect.any(Number) as number, by: "reader" },
				},
				{
					cli: "codex",
					note: "no_plan_limits",
					read: { at: expect.any(Number) as number, by: "reader" },
				},
			],
		});
		// An API-key Codex is not asked for limits it cannot have.
		const codexProcess = h.processes.find((one) =>
			one.command.file.endsWith("codex"),
		)!;
		expect(codexProcess.sent.map((one) => one["method"])).not.toContain(
			"account/rateLimits/read",
		);
		expect(h.reports).toEqual([]);
		available = true;
		h.next();
		await vi.waitFor(() =>
			expect(h.limits.wire().clis[0]).toMatchObject({
				cli: "claude",
				windows: [{}, {}],
			}),
		);
		h.readers.stop();
		expect(h.limits.wire().clis[0]).not.toHaveProperty("note");
	});

	it("say a CLI whose command is not on this Mac, and start nothing for it", async () => {
		const h = harness({
			profiles: [profile("claude"), profile("codex")],
			answers: { claude: claude(() => CLAUDE_USAGE) },
			missing: ["codex"],
		});
		await vi.waitFor(() => expect(h.notes).toEqual(["cli_not_found"]));
		h.readers.stop();
		expect(h.processes).toHaveLength(1);
		expect(h.limits.wire().clis[1]).toEqual({
			cli: "codex",
			note: "cli_not_found",
		});
		expect(h.reports).toEqual([]);
	});

	it("start nothing for a profile that gives a key as plain text, and leave saying it to the settings' standing notice", async () => {
		const h = harness({
			profiles: [
				{ ...profile("codex"), env: { OPENAI_API_KEY: "sk-in-settings" } },
			],
			answers: { codex: codex("chatgpt") },
		});
		await vi.waitFor(() => expect(h.problems).toHaveLength(1));
		h.next();
		await vi.waitFor(() => expect(h.problems).toHaveLength(2));
		h.readers.stop();
		expect(h.processes).toEqual([]);
		expect(h.reports).toEqual([]);
		expect(h.problems[0]!.text).toContain("OPENAI_API_KEY");
		expect(JSON.stringify(h.problems)).not.toContain("sk-in-settings");
	});

	it("say a process that stops once, and read again with a new process at the next tick", async () => {
		let healthy = false;
		const h = harness({
			profiles: [profile("claude")],
			answers: {
				claude: (m) => (healthy ? claude(() => CLAUDE_USAGE)(m) : "end"),
			},
		});
		await vi.waitFor(() => expect(h.reports).toHaveLength(1));
		const [failure] = h.reports;
		expect(failure).toBeInstanceOf(NamedFailure);
		expect(failure!.wire.code).toBe("usage_unreadable");
		expect(failure!.wire.actions).toEqual([]);
		expect(failure!.wire.detail).toBe(
			"Claude（プロファイル「Claude」）: 終了しました。",
		);
		expect(failure!.wire.technical).toBe(
			"Claude, read with the profile “Claude”: exit code 1",
		);
		await vi.waitFor(() => expect(h.intervals).toHaveLength(1));
		expect(h.processes).toHaveLength(1);
		expect(h.processes[0]!.killed).toBe(true);
		healthy = true;
		h.next();
		await vi.waitFor(() => expect(h.readings).toHaveLength(1));
		expect(h.processes).toHaveLength(2);
		expect(h.processes[1]!.sent[0]).toMatchObject({
			request: { subtype: "initialize" },
		});
		expect(h.reports).toHaveLength(1);
		h.readers.stop();
	});

	it("retry a failure at the cadence of the latest reading, then back off to 2, 5 and 10 minutes, saying it once per streak", async () => {
		let healthy = true;
		const h = harness({
			profiles: [profile("codex")],
			answers: { codex: (m) => (healthy ? codex("chatgpt")(m) : "end") },
		});
		await vi.waitFor(() => expect(h.readings).toHaveLength(1));
		await vi.waitFor(() => expect(h.intervals).toHaveLength(1));
		healthy = false;
		for (let n = 2; n <= 7; n += 1) {
			h.next();
			await vi.waitFor(() => expect(h.intervals).toHaveLength(n));
		}
		// 76% of the five-hour window: 30 s after the reading and the first
		// failure, then the backoff, which stays at its last step.
		expect(h.intervals).toEqual([
			30_000,
			30_000,
			...BACKOFF_MS,
			BACKOFF_MS.at(-1)!,
			BACKOFF_MS.at(-1)!,
		]);
		// A process for the reading and one for each attempt after it.
		expect(h.processes).toHaveLength(7);
		expect(h.reports).toHaveLength(1);
		// It comes back: a reading ends the streak, so the next failure is news
		// and the cadence is the reading's again.
		healthy = true;
		h.next();
		await vi.waitFor(() => expect(h.readings).toHaveLength(2));
		await vi.waitFor(() => expect(h.intervals).toHaveLength(8));
		expect(h.intervals.at(-1)).toBe(30_000);
		healthy = false;
		h.next();
		await vi.waitFor(() => expect(h.reports).toHaveLength(2));
		h.readers.stop();
	});

	it("back off the same way while Claude cannot fetch its limits, keeping the last reading shown", async () => {
		let fetched = true;
		const h = harness({
			profiles: [profile("claude")],
			answers: {
				claude: claude(() =>
					fetched
						? {
								...CLAUDE_USAGE,
								rate_limits: {
									...CLAUDE_USAGE.rate_limits,
									five_hour: {
										utilization: 40,
										resets_at: "2026-09-28T14:59:59.559705+00:00",
									},
								},
							}
						: { rate_limits_available: true, rate_limits: null },
				),
			},
		});
		await vi.waitFor(() => expect(h.intervals).toEqual([60_000]));
		const shown = h.limits.wire().clis[0]!.windows;
		fetched = false;
		for (let n = 2; n <= 5; n += 1) {
			h.next();
			await vi.waitFor(() => expect(h.intervals).toHaveLength(n));
		}
		expect(h.intervals).toEqual([60_000, 60_000, ...BACKOFF_MS]);
		expect(h.limits.wire().clis[0]!.windows).toEqual(shown);
		expect(h.reports).toEqual([]);
		h.readers.stop();
	});

	it("kill a read that is not finished in time and read again at the next tick, never two at once", async () => {
		vi.useFakeTimers();
		try {
			let hang = true;
			const h = harness({
				profiles: [profile("claude")],
				answers: {
					claude: (message) =>
						hang &&
						(message["request"] as { subtype: string }).subtype === "get_usage"
							? []
							: claude(() => CLAUDE_USAGE)(message),
				},
			});
			await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
			expect(h.processes).toHaveLength(1);
			expect(h.processes[0]!.killed).toBe(false);
			expect(h.reports).toHaveLength(0);
			await vi.advanceTimersByTimeAsync(1);
			expect(h.reports).toHaveLength(1);
			expect(h.reports[0]!.wire.detail).toContain(
				"Claude が 30 秒以内に答えませんでした。",
			);
			expect(h.processes[0]!.killed).toBe(true);
			// Nothing read yet: the usual 60 s, not a backoff.
			expect(h.intervals).toEqual([60_000]);
			hang = false;
			h.next();
			await vi.advanceTimersByTimeAsync(0);
			expect(h.processes).toHaveLength(2);
			expect(h.readings).toHaveLength(1);
			expect(h.reports).toHaveLength(1);
			expect(h.aliveAtSpawn).toEqual([0, 0]);
			h.readers.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("say an answer in an unexpected shape once, and kill its process", async () => {
		const h = harness({
			profiles: [profile("claude")],
			answers: {
				claude: claude(() => ({
					rate_limits_available: true,
					rate_limits: { five_hour: { utilization: "lots" } },
				})),
			},
		});
		await vi.waitFor(() => expect(h.reports).toHaveLength(1));
		expect(h.reports[0]!.wire.detail).toBe(
			"Claude（プロファイル「Claude」）: Claude の返事が、DevHub の読める形ではありませんでした。",
		);
		expect(h.reports[0]!.wire.technical).toMatch(
			/^Claude, read with the profile “Claude”: the answer is not one DevHub reads; caused by: control_response\(get_usage\)\.response\.response\.rate_limits\.five_hour\.utilization: expected a number$/u,
		);
		expect(h.processes[0]!.killed).toBe(true);
		expect(h.readings).toEqual([]);
		// Nothing read yet: the usual cadence before the retry.
		expect(h.intervals).toEqual([60_000]);
		h.readers.stop();
	});

	it("take a plan whose limits the CLI could not fetch just now as no reading, not a failure", async () => {
		let fetched = false;
		const h = harness({
			profiles: [profile("claude")],
			answers: {
				claude: claude(() =>
					fetched
						? CLAUDE_USAGE
						: { rate_limits_available: true, rate_limits: null },
				),
			},
		});
		await vi.waitFor(() => expect(h.intervals).toEqual([60_000]));
		expect(h.readings).toEqual([]);
		expect(h.reports).toEqual([]);
		fetched = true;
		h.next();
		await vi.waitFor(() => expect(h.readings).toHaveLength(1));
		h.readers.stop();
		expect(h.reports).toEqual([]);
		// No reading is not a failure, and its process is stopped all the same.
		expect(h.processes).toHaveLength(2);
		expect(h.processes.every((each) => each.killed)).toBe(true);
	});

	it("say a refused request and a Codex that is not signed in as failures", async () => {
		const refusing = harness({
			profiles: [profile("claude")],
			answers: {
				claude: (message) => {
					const request = message["request"] as { subtype: string };
					return request.subtype === "initialize"
						? [claudeSuccess(message, {})]
						: [
								{
									type: "control_response",
									response: {
										subtype: "error",
										request_id: message["request_id"],
										error: "Unsupported control request subtype: get_usage",
									},
								},
							];
				},
			},
		});
		await vi.waitFor(() => expect(refusing.reports).toHaveLength(1));
		expect(refusing.reports[0]!.wire.technical).toContain(
			"claude refused get_usage: Unsupported control request subtype: get_usage",
		);
		// The readout's line and the notice: DevHub's sentence, the CLI's words
		// named as the CLI's.
		expect(refusing.problems[0]!.text).toBe(
			"Claude が使用量の問い合わせを断りました（Claude: Unsupported control request subtype: get_usage）。",
		);
		expect(refusing.reports[0]!.wire.detail).toBe(
			`Claude（プロファイル「Claude」）: ${refusing.problems[0]!.text}`,
		);
		const signedOut = harness({
			profiles: [profile("codex")],
			answers: { codex: codex(null) },
		});
		await vi.waitFor(() => expect(signedOut.reports).toHaveLength(1));
		expect(signedOut.reports[0]!.wire.technical).toContain(
			"codex is not signed in",
		);
		expect(signedOut.problems[0]!.text).toContain("`codex login`");
	});

	it("say a process that could not start", async () => {
		const h = harness({
			profiles: [profile("codex")],
			answers: { codex: () => "end" },
		});
		await vi.waitFor(() => expect(h.reports).toHaveLength(1));
		expect(h.reports[0]!.wire.technical).toBe(
			"Codex, read with the profile “Codex”: exit code 1",
		);
	});

	it("end quietly when stopped, whatever the stop does to a read in flight", async () => {
		const h = harness({
			profiles: [profile("claude")],
			// Never answers get_usage.
			answers: {
				claude: (message) =>
					(message["request"] as { subtype: string }).subtype === "initialize"
						? [claudeSuccess(message, {})]
						: [],
			},
		});
		await vi.waitFor(() => expect(h.processes[0]?.sent).toHaveLength(2));
		h.readers.stop();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(h.processes[0]!.killed).toBe(true);
		expect(h.reports).toEqual([]);
	});
	it("keep following the reader when Claude's resets differ by a fraction of a second from one reading to the next (the frozen readout)", async () => {
		// What Claude's usage endpoint answers: the same window's reset with
		// a fraction that changes on every request, and usage that grows.
		const answers = [
			{ used: 40, reset: "2026-09-28T14:59:59.912345+00:00" },
			{ used: 45, reset: "2026-09-28T14:59:59.103456+00:00" },
			{ used: 52, reset: "2026-09-28T14:59:59.559705+00:00" },
		];
		let n = 0;
		const h = harness({
			profiles: [profile("claude")],
			answers: {
				claude: claude(() => {
					const one = answers[Math.min(n, answers.length - 1)]!;
					return {
						rate_limits_available: true,
						rate_limits: {
							five_hour: { utilization: one.used, resets_at: one.reset },
							seven_day: null,
						},
					};
				}),
			},
		});
		const shown = () => h.limits.wire().clis[0]!.windows?.[0]?.usedPercent;
		await vi.waitFor(() => expect(shown()).toBe(40));
		n = 1;
		h.next();
		await vi.waitFor(() => expect(h.readings).toHaveLength(2));
		// Compared exactly, 14:59:59.103 is "older" than 14:59:59.912, and the
		// readout stayed at 40% until the window reset.
		expect(shown()).toBe(45);
		// A GUI Agent's rate_limit_event says the same reset in whole
		// seconds, 15:00:00: it no longer holds the window against the reader.
		h.limits.observe("claude", {
			window: "5-hour",
			durationMinutes: 300,
			usedPercent: 47,
			resetsAt: Date.parse("2026-09-28T15:00:00Z"),
		});
		expect(shown()).toBe(47);
		n = 2;
		h.next();
		await vi.waitFor(() => expect(h.readings).toHaveLength(3));
		expect(shown()).toBe(52);
		h.readers.stop();
	});

	it("put on the wire when the limits were last read and by what, and why the reader's latest attempt gave nothing", async () => {
		let clock = 1_000_000;
		let fetched = true;
		const h = harness({
			profiles: [profile("claude")],
			now: () => clock,
			answers: {
				claude: claude(() =>
					fetched
						? CLAUDE_USAGE
						: { rate_limits_available: true, rate_limits: null },
				),
			},
		});
		await vi.waitFor(() => expect(h.readings).toHaveLength(1));
		expect(h.limits.wire().clis[0]).toMatchObject({
			read: { at: 1_000_000, by: "reader" },
		});
		fetched = false;
		clock = 1_060_000;
		h.next();
		await vi.waitFor(() => expect(h.problems).toHaveLength(1));
		expect(h.limits.wire().clis[0]).toMatchObject({
			read: { at: 1_000_000, by: "reader" },
			problem: {
				at: 1_060_000,
				text: expect.stringMatching(
					/^Claude が今は上限を取得できませんでした/u,
				) as string,
			},
		});
		expect(h.published.at(-1)).toEqual(h.limits.wire());
		// A live Agent's report that moves the readout is a read, by it.
		clock = 1_090_000;
		h.limits.observe("claude", {
			window: "5-hour",
			durationMinutes: 300,
			usedPercent: 93,
			resetsAt: Date.parse("2026-09-28T14:59:59.559Z"),
		});
		h.limits.read("claude", "agent");
		expect(h.limits.wire().clis[0]!.read).toEqual({
			at: 1_090_000,
			by: "agent",
		});
		expect(h.limits.wire().clis[0]!.problem).toBeDefined();
		fetched = true;
		clock = 1_120_000;
		h.next();
		await vi.waitFor(() => expect(h.readings).toHaveLength(2));
		expect(h.limits.wire().clis[0]!.read).toEqual({
			at: 1_120_000,
			by: "reader",
		});
		expect(h.limits.wire().clis[0]).not.toHaveProperty("problem");
		h.readers.stop();
	});

	it("log each kind of outcome when it changes, and the same outcome again only every 15 minutes", async () => {
		let clock = 0;
		let healthy = true;
		const h = harness({
			profiles: [profile("claude")],
			now: () => clock,
			answers: {
				claude: (m) => (healthy ? claude(() => CLAUDE_USAGE)(m) : "end"),
			},
		});
		const step = async (ms: number) => {
			clock += ms;
			const before = h.intervals.length;
			h.next();
			await vi.waitFor(() => expect(h.intervals).toHaveLength(before + 1));
		};
		await vi.waitFor(() => expect(h.intervals).toHaveLength(1));
		await step(60_000);
		await step(60_000);
		healthy = false;
		await step(60_000);
		await step(60_000);
		await step(16 * 60_000);
		h.readers.stop();
		expect(h.logs).toEqual([
			"[devhub] usage reader claude: read in 0.0 s: 5-hour 91% resets 2026-09-28T14:59:59.559Z, 7-day 34% resets 2026-10-04T13:59:59.559Z",
			"[devhub] usage reader claude: failed after 0.0 s: exit code 1 (1 in a row; next in 15.0 s) [2 attempts not logged since the last line]",
			"[devhub] usage reader claude: failed after 0.0 s: exit code 1 (3 in a row; next in 5 min) [1 attempts not logged since the last line]",
		]);
	});

	it("put finding the environment under the timeout too, and go on reading after it hangs", async () => {
		vi.useFakeTimers();
		try {
			let hang = true;
			const h = harness({
				profiles: [profile("claude")],
				answers: { claude: claude(() => CLAUDE_USAGE) },
				environment: () =>
					hang
						? new Promise<Record<string, string>>(() => undefined)
						: Promise.resolve({ PATH: "/usr/bin" }),
			});
			await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
			expect(h.reports).toHaveLength(1);
			expect(h.reports[0]!.wire.technical).toContain(
				"not answered within 30 s",
			);
			expect(h.problems.map((one) => one.text)).toEqual([
				"Claude が 30 秒以内に答えませんでした。",
			]);
			expect(h.intervals).toEqual([60_000]);
			// The hung attempt never starts a process afterwards.
			expect(h.processes).toHaveLength(0);
			hang = false;
			h.next();
			await vi.advanceTimersByTimeAsync(0);
			expect(h.readings).toHaveLength(1);
			expect(h.processes).toHaveLength(1);
			h.readers.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("take a start that throws as a failure, and look the command up again after it", async () => {
		let throws = true;
		const h = harness({
			profiles: [profile("claude")],
			answers: { claude: claude(() => CLAUDE_USAGE) },
			spawnThrows: () => throws,
		});
		await vi.waitFor(() => expect(h.reports).toHaveLength(1));
		expect(h.reports[0]!.wire.technical).toContain("ENOENT");
		throws = false;
		h.next();
		await vi.waitFor(() => expect(h.readings).toHaveLength(1));
		expect(h.resolved).toEqual(["claude", "claude"]);
		// A reading keeps the command it found.
		h.next();
		await vi.waitFor(() => expect(h.readings).toHaveLength(2));
		expect(h.resolved).toHaveLength(2);
		h.readers.stop();
	});
	it("stretch the wait while quiet, and end that wait at a wake", async () => {
		let clock = 0;
		let quiet = false;
		const h = harness({
			profiles: [profile("claude")],
			now: () => clock,
			quiet: () => quiet,
			// 40%: the usual 60 s.
			answers: {
				claude: claude(() => ({
					...CLAUDE_USAGE,
					rate_limits: {
						...CLAUDE_USAGE.rate_limits,
						five_hour: {
							utilization: 40,
							resets_at: "2026-09-28T14:59:59.559705+00:00",
						},
					},
				})),
			},
		});
		await vi.waitFor(() => expect(h.intervals).toEqual([60_000]));
		// Hidden: the next wait is the quiet one.
		quiet = true;
		clock += 60_000;
		h.next();
		await vi.waitFor(() => expect(h.readings).toHaveLength(2));
		await vi.waitFor(() => expect(h.intervals).toHaveLength(2));
		expect(h.intervals[1]).toBe(QUIET_INTERVAL_MS);
		// Shown again 10 s later: the rest of the usual cadence, not 10 min.
		quiet = false;
		clock += 10_000;
		h.readers.wake();
		await vi.waitFor(() => expect(h.intervals).toHaveLength(3));
		expect(h.intervals[2]).toBe(50_000);
		expect(h.readings).toHaveLength(2);
		// A wake past the cadence reads at once.
		clock += 50_000;
		h.readers.wake();
		await vi.waitFor(() => expect(h.readings).toHaveLength(3));
		expect(h.processes).toHaveLength(3);
		h.readers.stop();
		expect(h.reports).toEqual([]);
	});

	it("skip a reading while a live Agent moves the readout, but not for longer than AGENT_SKIP_MAX_MS", async () => {
		let clock = 0;
		let agentAt: number | undefined;
		const h = harness({
			profiles: [profile("codex")],
			now: () => clock,
			agentReadAt: () => agentAt,
			answers: { codex: codex("chatgpt") },
		});
		// The first reading is always taken, whatever the Agents said.
		agentAt = 0;
		await vi.waitFor(() => expect(h.readings).toHaveLength(1));
		await vi.waitFor(() => expect(h.intervals).toEqual([30_000]));
		// Due, and an Agent moved the readout 5 s ago: skipped.
		for (let n = 2; ; n += 1) {
			clock += 30_000;
			agentAt = clock - 5_000;
			h.next();
			if (clock + 30_000 > AGENT_SKIP_MAX_MS) break;
			await vi.waitFor(() => expect(h.intervals).toHaveLength(n));
			expect(h.readings).toHaveLength(1);
		}
		// Never more than AGENT_SKIP_MAX_MS since the reader's own attempt.
		await vi.waitFor(() => expect(h.readings).toHaveLength(2));
		expect(clock).toBeLessThanOrEqual(AGENT_SKIP_MAX_MS);
		expect(h.logs.some((line) => line.includes("skipped: an Agent"))).toBe(
			true,
		);
		// No Agent since: read at the cadence.
		agentAt = clock - 60_000;
		await vi.waitFor(() => expect(h.intervals.length).toBeGreaterThan(0));
		const before = h.intervals.length;
		clock += 30_000;
		h.next();
		await vi.waitFor(() => expect(h.readings).toHaveLength(3));
		expect(h.intervals.length).toBe(before + 1);
		h.readers.stop();
	});
});

describe("Antigravity's reader", () => {
	it("finds Antigravity by what its ACP server says in initialize, and reads `agy usage --json` with that profile's program alone", async () => {
		const h = harness({
			profiles: [
				acpProfile("OpenCode", "opencode"),
				acpProfile("Antigravity", "agy"),
				acpProfile("Antigravity again", "agy"),
			],
			answers: {
				opencode: acpServer({ name: "OpenCode", version: "1.0.0" }),
				agy: acpServer({ name: "Antigravity ACP Server", version: "1.6.1" }),
			},
			starts: {
				agy: agy(() => ({
					lines: JSON.stringify(AGY_USAGE, null, 2).split("\n"),
					code: 0,
				})),
			},
		});
		await vi.waitFor(() => expect(h.intervals).toHaveLength(1));
		h.readers.stop();
		// Each ACP profile up to Antigravity asked once, with its arguments;
		// the reading is the program alone with `usage --json`, sent nothing.
		expect(
			h.processes.map((one) => [one.command.file, one.command.args]),
		).toEqual([
			["/opt/bin/opencode", ["acp"]],
			["/opt/bin/agy", ["acp"]],
			["/opt/bin/agy", ["usage", "--json"]],
		]);
		for (const asked of h.processes.slice(0, 2)) {
			expect(asked.sent).toEqual([
				{
					jsonrpc: "2.0",
					id: 0,
					method: "initialize",
					params: {
						protocolVersion: 1,
						clientCapabilities: {
							fs: { readTextFile: false, writeTextFile: false },
							terminal: false,
						},
						clientInfo: { name: "devhub", title: "DevHub", version: "0.1.0" },
					},
				},
			]);
		}
		expect(h.processes[2]!.sent).toEqual([]);
		expect(h.processes[2]!.inputClosed).toBe(true);
		expect(h.processes[2]!.command.env).toEqual({
			PATH: "/usr/bin",
			HOME: "/home/testuser",
			PROFILE_VAR: "1",
		});
		expect(h.processes.every((one) => one.killed)).toBe(true);
		// Once a minute, whatever it reads.
		expect(h.intervals).toEqual([60_000]);
		expect(
			h.limits.wire().clis.find((one) => one.cli === "antigravity"),
		).toEqual({
			cli: "antigravity",
			read: { at: expect.any(Number) as number, by: "reader" },
			windows: [
				{
					window: "7-day Gemini Models",
					of: "Gemini Models",
					durationMinutes: 10_080,
					usedPercent: 25,
					resetsAt: Date.parse("2026-12-16T12:16:58Z"),
				},
				{
					window: "5-hour Gemini Models",
					of: "Gemini Models",
					durationMinutes: 300,
					usedPercent: 50,
					resetsAt: Date.parse("2026-12-16T01:24:32Z"),
				},
			],
		});
		expect(h.reports).toEqual([]);
	});

	it("starts no reader, and lists no Antigravity, when no ACP profile says it is Antigravity", async () => {
		const h = harness({
			profiles: [acpProfile("OpenCode", "opencode")],
			answers: { opencode: acpServer({ name: "OpenCode", version: "1.0.0" }) },
		});
		await vi.waitFor(() =>
			expect(h.logs).toContain(
				"[devhub] usage reader antigravity: no ACP profile is Antigravity; not read",
			),
		);
		h.readers.stop();
		expect(h.processes).toHaveLength(1);
		expect(h.limits.wire().clis.map((one) => one.cli)).toEqual([
			"claude",
			"codex",
		]);
		expect(h.reports).toEqual([]);
	});

	it("never starts `usage` on an Antigravity older than 1.6.1, and says why", async () => {
		const h = harness({
			profiles: [acpProfile("Antigravity", "agy")],
			answers: {
				agy: acpServer({ name: "Antigravity ACP Server", version: "1.5.32" }),
			},
		});
		await vi.waitFor(() => expect(h.problems).toHaveLength(1));
		h.readers.stop();
		expect(h.processes.map((one) => one.command.args)).toEqual([["acp"]]);
		expect(h.problems[0]!.text).toContain("1.6.1 以降が要ります");
		expect(h.reports).toHaveLength(1);
		expect(
			h.limits.wire().clis.find((one) => one.cli === "antigravity")?.problem
				?.text,
		).toContain("agy update");
	});

	it("says a signed-out Antigravity in its own words, as a failure", async () => {
		const h = harness({
			profiles: [acpProfile("Antigravity", "agy")],
			answers: {
				agy: acpServer({ name: "Antigravity ACP Server", version: "1.6.1" }),
			},
			starts: {
				agy: agy(() => ({
					lines: [],
					code: 1,
					stderr:
						"Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.",
				})),
			},
		});
		await vi.waitFor(() => expect(h.reports).toHaveLength(1));
		h.readers.stop();
		expect(h.problems[0]!.text).toContain("（agy: Error: Please sign in");
		expect(h.readings).toEqual([]);
	});
});
