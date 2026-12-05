/**
 * DevHub's own readers of Claude's and Codex's plan limits, so the Sidebar's
 * readout is there without a GUI Agent having run a turn.
 *
 * One reader per CLI kind, reading with the first profile of that kind in
 * Settings' order — its command and its environment, the account a launch from
 * it would use. The profile's own arguments are not passed: they are for a
 * conversation (a model, a permission mode, a session to resume), and the
 * reader must never load or start one. With several profiles of a kind, the
 * first is the one read; the others are assumed to share its account.
 *
 * **One process per CLI, kept between readings.** The reader starts the CLI,
 * does the handshake, and asks again at each reading on the same process: a
 * start of `claude -p` costs about 0.5–0.7 s of CPU, a `get_usage` on a
 * running one next to nothing, and an idle one about 0.1–0.2% of a core but
 * about 180 MB resident (claude 2.1.336, Linux) — per reader, so each
 * `[claude] accounts` reader keeps one too. Claude's reader starts no MCP
 * server (`CLAUDE_USAGE_FLAGS`), so none is held with it. The process is let go when the next reading is far
 * off (over `KEEP_OPEN_MS`: DevHub quiet, a backoff), when an attempt fails,
 * and when the readers stop. One that ended between two readings is said in
 * the log and started again.
 *
 * - **Claude**: `claude -p` in stream-json (`CLAUDE_USAGE_FLAGS`), sent the
 *   control requests `initialize` and then `get_usage` — the SDK's
 *   `SDKControlGetUsageRequest`, which the SDK marks experimental. No model is
 *   called and no message is ever written.
 * - **Codex**: `codex app-server`, sent `initialize`, `initialized`,
 *   `account/read` and — for a ChatGPT sign-in — the public
 *   `account/rateLimits/read`, the request Codex's own TUI polls. No thread is
 *   opened.
 *
 * A sign-in with no plan limits (an API key, Bedrock) is an answer, said in
 * the Sidebar as a state. A CLI whose command is not on this Mac is not
 * started, and the readout says so too.
 *
 * # How often
 *
 * By the most used window of the reader's latest reading: 60 s, 15 s from 90%,
 * 5 s from 99% (Codex's TUI rule also has 30 s from 75%; Claude's endpoint is
 * experimental, so it stays at 60 s until a window reaches 90%). The first
 * reading is at start, and is always taken. Then, when a reading is due:
 *
 * - **Live Agents first.** It is skipped while a GUI Agent of the CLI moved
 *   the readout within the cadence (`agentReadAt`; see `usageLimits.ts`):
 *   their rate-limit reports are the same limits, already in the readout. Not
 *   for longer than `AGENT_SKIP_MAX_MS` since the reader's last attempt: an
 *   Agent's report may name one window only, and only the reader reads the
 *   extra usage. A reader given no `agentReadAt` (a `[claude] accounts`
 *   reader, whose account no Agent's report names) never skips.
 * - **Nobody looking.** While DevHub is quiet (`activity`: no window shown, or
 *   the machine idle or locked) the wait is at least `QUIET_INTERVAL_MS`, and
 *   the process is let go. `wake()` — a window shown or focused, the machine
 *   back — ends such a wait: the reading is taken at once if the usual cadence
 *   has passed since the last attempt, and otherwise when it has.
 *
 * # When there is no reading
 *
 * Two kinds of attempt give nothing:
 *
 * - **A failure**: a process that will not start or stops, a request the CLI
 *   refuses, a response in a shape DevHub does not read, or a whole attempt —
 *   finding the command, the environment, the start, the handshake and the
 *   read — not done within 30 s (`READ_TIMEOUT_MS`). That attempt's process is
 *   killed (and a process that will not go is killed hard); the next attempt
 *   starts another.
 * - **No reading**: Claude answering that the plan has limits but it could
 *   not fetch them just now (`rate_limits: null`: its usage endpoint answered
 *   429, or could not be reached) — asking again every minute only keeps the
 *   endpoint saying no.
 *
 * Either way the next attempt backs off: after the first, at the usual
 * cadence; then 2, 5 and 10 minutes (`BACKOFF_MS`), staying at 10 until an
 * attempt reads. A reading ends the streak. Readings already taken stay in the
 * readout meanwhile, which goes on with what GUI Agents report, and why the
 * latest attempt gave nothing (`deps.problem`) goes on the wire beside when
 * the limits were last read, so the readout fades and its tooltip says when
 * it last read and why it could not since. Readings are one at a time per
 * CLI, so a slow one never overlaps or holds up the next. A failure to start
 * also looks the command up again at the next attempt, in case it moved.
 *
 * A failure is also said once as `usage_unreadable` at the root — on the first
 * failure of a streak, not on each retry (the root surface has no way to take
 * a notice back, so a recovery says nothing). No reading is not said there.
 *
 * Not retried: a command that is not on this Mac (the readout says so; a
 * settings change is picked up at the next start of DevHub). A sign-in with no
 * plan limits is an answer, asked again at the usual cadence.
 *
 * # The log
 *
 * Every attempt's outcome goes to main's log (`devhub-main.log`), as
 * `[devhub] usage reader <cli>: …` — `read in 1.2 s: 5-hour 34% resets …`,
 * `no reading in 0.9 s: …`, `failed after 30.0 s: …`, with the next attempt's
 * delay — and so does a skipped reading (`skipped: …`) — but only when it is
 * not the same kind of outcome as the line before (or a failure with other
 * words), and otherwise once every 15 minutes with how many went unsaid, so a
 * reader that reads every minute adds four lines an hour. (`usageLimits.ts`
 * logs, as `[devhub] usage <cli>: kept …`, a window the readout kept over the
 * reader's reading of it.)
 */

import {
	PlaintextSecretRefused,
	processProfileOf,
	profileProcess,
	withSecretReader,
	type SecretLocations,
} from "../secrets/secretLaunch.js";
import { localRuntime } from "../runtime/registry.js";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import type { UsageNoteWire } from "../../ipc/contract.js";
import type { ConfiguredAgentProfile } from "../../model/config.js";
import type { UsageReading } from "../../model/conversation.js";
import {
	errorWireAt,
	failureText,
	NamedFailure,
	withDetail,
} from "../../model/wire.js";
import { CLAUDE_USAGE_FLAGS } from "../agent/conversation/claude/argv.js";
import {
	decodeReceived,
	decodeUsage,
} from "../agent/conversation/claude/decode.js";
import {
	accountResponse,
	decodeLine,
	rateLimits,
	Reader,
} from "../agent/conversation/codex/decode.js";
import type { GetAccountParams } from "../agent/conversation/codex/protocol/v2/GetAccountParams.js";
import type { InitializeParams } from "../agent/conversation/codex/protocol/InitializeParams.js";
import type { MachineCommand, Runtime } from "../runtime/runtime.js";
import {
	describeWindow,
	LIMITED_CLIS,
	LOG_AGAIN_MS,
	type LimitedCli,
	type UsageReaderProblem,
} from "./usageLimits.js";

const CLI_NAMES: Readonly<Record<LimitedCli, string>> = {
	claude: "Claude",
	codex: "Codex",
};

// ---------------------------------------------------------------------------
// The process.

/** A program spoken to in lines of JSON, one each way. */
export interface LineProcess {
	send(message: object): void;
	/** Every line the program writes on stdout, in order. */
	onLine(listener: (line: string) => void): void;
	/**
	 * Aborted once the program is gone or could not start, with the sentence
	 * why as its reason. A signal rather than a promise, so that an end nobody
	 * is waiting on at that moment is still read, and never unhandled.
	 */
	readonly ended: AbortSignal;
	/** Stop it. Idempotent. */
	kill(): void;
}

/** How much of stderr a failure quotes: the end is where a reason is. */
const STDERR_TAIL = 2048;

/** How long a killed process has to go before it is killed hard. */
const KILL_GRACE_MS = 5_000;

export function spawnLineProcess(
	command: MachineCommand,
	cwd: string,
): LineProcess {
	const child = spawn(command.file, [...command.args], {
		cwd,
		env: command.env,
		stdio: ["pipe", "pipe", "pipe"],
	});
	const ended = new AbortController();
	let stderr = "";
	const end = (why: string) => {
		if (ended.signal.aborted) return;
		const said = stderr.trim();
		ended.abort(new Error(said === "" ? why : `${why}: ${said}`));
	};
	child.on("error", (error) => {
		end(`${command.file} could not be started: ${error.message}`);
	});
	child.on("exit", (code, signal) => {
		end(
			`${command.file} stopped (${signal === null ? `exit code ${String(code)}` : signal})`,
		);
	});
	child.stdin.on("error", (error) => {
		end(`${command.file} stopped reading: ${error.message}`);
	});
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk: string) => {
		stderr = (stderr + chunk).slice(-STDERR_TAIL);
	});
	const lines = createInterface({ input: child.stdout });
	return {
		send(message) {
			child.stdin.write(`${JSON.stringify(message)}\n`);
		},
		onLine(listener) {
			lines.on("line", listener);
		},
		ended: ended.signal,
		kill() {
			child.stdin.end();
			child.kill();
			// A CLI that does not go on SIGTERM is not left behind.
			if (child.exitCode === null && child.signalCode === null) {
				const timer = setTimeout(() => {
					if (child.exitCode === null && child.signalCode === null) {
						child.kill("SIGKILL");
					}
				}, KILL_GRACE_MS);
				(timer as unknown as { unref?: () => void }).unref?.();
			}
		},
	};
}

// ---------------------------------------------------------------------------
// The two protocols.

/** One CLI's account, asked over its process. */
export interface UsageSource {
	/** The handshake. */
	open(): Promise<void>;
	/** `undefined`: the CLI had no reading this time (not a failure). */
	read(): Promise<UsageReading | undefined>;
	/** Stop its process. Idempotent. */
	close(): void;
	/**
	 * Aborted once it can answer nothing more: its process ended, or said
	 * something that could not be read. The reason says which.
	 */
	readonly ended: AbortSignal;
}

/**
 * Requests a process answers by id, and the one rule for their failure: when
 * the process ends, or says something that cannot be read, every request
 * waiting fails with that reason, and so does every request after it.
 */
class Pending<Answer> {
	readonly #waiting = new Map<
		string,
		{
			readonly resolve: (answer: Answer) => void;
			readonly reject: (failure: unknown) => void;
		}
	>();
	readonly #broken = new AbortController();
	readonly ended = this.#broken.signal;

	constructor(child: LineProcess) {
		if (child.ended.aborted) this.fail(child.ended.reason);
		child.ended.addEventListener("abort", () => {
			this.fail(child.ended.reason);
		});
	}

	wait(id: string): Promise<Answer> {
		if (this.ended.aborted) return Promise.reject(this.ended.reason as Error);
		return new Promise((resolve, reject) => {
			this.#waiting.set(id, { resolve, reject });
		});
	}

	/** Answer `id`; a request never asked is a failure. */
	answer(id: string, answer: Answer): void {
		const waiting = this.#waiting.get(id);
		if (waiting === undefined) {
			this.fail(new Error(`the CLI answered ${id}, which DevHub did not ask`));
			return;
		}
		this.#waiting.delete(id);
		waiting.resolve(answer);
	}

	fail(failure: unknown): void {
		if (!this.ended.aborted) this.#broken.abort(failure);
		for (const waiting of this.#waiting.values()) {
			waiting.reject(this.ended.reason);
		}
		this.#waiting.clear();
	}
}

type ClaudeAnswer = Extract<
	ReturnType<typeof decodeReceived>,
	{ type: "control_response" }
>["outcome"];

/**
 * `claude -p` in stream-json, asked with control requests only.
 *
 * A line that is not a control response is not an answer to anything the
 * reader asked, and is not read: with no message ever sent, nothing a
 * conversation says can follow.
 */
export class ClaudeUsageSource implements UsageSource {
	readonly #pending: Pending<ClaudeAnswer>;
	#next = 0;

	constructor(private readonly child: LineProcess) {
		this.#pending = new Pending(child);
		child.onLine((line) => {
			this.#line(line);
		});
	}

	close(): void {
		this.child.kill();
	}

	get ended(): AbortSignal {
		return this.#pending.ended;
	}

	async open(): Promise<void> {
		await this.#request("initialize");
	}

	async read(): Promise<UsageReading | undefined> {
		return decodeUsage(await this.#request("get_usage"), undefined);
	}

	async #request(subtype: "initialize" | "get_usage") {
		// `skip_behaviors`: get_usage otherwise also scans the session history
		// for its "behaviors" recommendations, which a readout never shows.
		this.#next += 1;
		const id = `devhub-usage-${String(this.#next)}`;
		const answer = this.#pending.wait(id);
		this.child.send({
			type: "control_request",
			request_id: id,
			request:
				subtype === "get_usage"
					? { subtype, skip_behaviors: true }
					: { subtype },
		});
		const outcome = await answer;
		if (!outcome.ok) {
			throw new Error(`claude refused ${subtype}: ${outcome.error}`);
		}
		return outcome.payload;
	}

	#line(line: string): void {
		try {
			let type: unknown;
			try {
				type = (JSON.parse(line) as { type?: unknown }).type;
			} catch {
				throw new Error(
					`claude wrote a line that is not JSON: ${line.slice(0, 200)}`,
				);
			}
			if (type !== "control_response") return;
			const decoded = decodeReceived(line, undefined);
			if (decoded.type !== "control_response") {
				throw new Error(`a control response decoded as ${decoded.type}`);
			}
			this.#pending.answer(decoded.requestId, decoded.outcome);
		} catch (failure) {
			// Read where it arrived, said where it is waited on: the reader
			// stops on it.
			this.#pending.fail(failure);
		}
	}
}

/**
 * `codex app-server`, asked for its account and its rate limits.
 *
 * Notifications are not read — `account/rateLimits/updated` among them, which
 * says again what the next read says. A request *from* the server is refused
 * as a failure: a reader opens no thread, so there is nothing for Codex to
 * ask about, and leaving one unanswered could hold the server.
 */
export class CodexUsageSource implements UsageSource {
	readonly #pending: Pending<
		| { readonly ok: true; readonly result: unknown }
		| { readonly ok: false; readonly error: string }
	>;
	readonly #reader = new Reader(undefined);
	#next = 0;

	constructor(
		private readonly child: LineProcess,
		private readonly clientVersion: string,
	) {
		this.#pending = new Pending(child);
		child.onLine((line) => {
			this.#line(line);
		});
	}

	close(): void {
		this.child.kill();
	}

	get ended(): AbortSignal {
		return this.#pending.ended;
	}

	async open(): Promise<void> {
		await this.#call("initialize", {
			clientInfo: {
				name: "devhub",
				title: "DevHub",
				version: this.clientVersion,
			},
			capabilities: { experimentalApi: false, requestAttestation: false },
		} satisfies InitializeParams);
		this.child.send({ method: "initialized" });
	}

	async read(): Promise<UsageReading | undefined> {
		const account = accountResponse(
			this.#reader,
			await this.#call("account/read", {} satisfies GetAccountParams),
		);
		if (account.account === null) {
			throw new Error(
				"codex is not signed in, so it has no limits to read. Run `codex login` in a terminal.",
			);
		}
		// Only a ChatGPT sign-in has plan limits: an API key or Bedrock is
		// refused by the read ("chatgpt authentication required").
		if (account.account !== "chatgpt") return { kind: "no_plan_limits" };
		// `GetAccountRateLimitsParams` is not among the vendored types; the
		// one field is the protocol's, and leaves out the list of reset
		// credits, which DevHub does not show.
		const result = await this.#call("account/rateLimits/read", {
			excludeResetCreditDetails: true,
		});
		return {
			kind: "windows",
			windows: rateLimits(this.#reader, result, "result").windows,
		};
	}

	async #call(method: string, params: object): Promise<unknown> {
		const id = this.#next;
		this.#next += 1;
		const answer = this.#pending.wait(String(id));
		this.child.send({ id, method, params });
		const outcome = await answer;
		if (!outcome.ok)
			throw new Error(`codex refused ${method}: ${outcome.error}`);
		return outcome.result;
	}

	#line(line: string): void {
		try {
			const message = decodeLine(this.#reader, line);
			switch (message.kind) {
				case "notification":
					return;
				case "request":
					throw new Error(
						`codex asked ${message.method}, which a usage reader does not answer`,
					);
				case "restart":
					throw new Error(
						"codex app-server said it restarted, which only DevHub's host says",
					);
				case "response":
					return this.#pending.answer(String(message.id), {
						ok: true,
						result: message.result,
					});
				case "error":
					return this.#pending.answer(
						message.id === null ? "null" : String(message.id),
						{
							ok: false,
							error: `${message.message} (${String(message.code)})`,
						},
					);
			}
		} catch (failure) {
			this.#pending.fail(failure);
		}
	}
}

// ---------------------------------------------------------------------------
// How often.

/** From the most used window up: at or over `from` percent, every `ms`. */
const INTERVALS: Readonly<
	Record<LimitedCli, readonly { readonly from: number; readonly ms: number }[]>
> = {
	codex: [
		{ from: 99, ms: 5_000 },
		{ from: 90, ms: 15_000 },
		{ from: 75, ms: 30_000 },
	],
	// Experimental: at most once a minute until a window is at 90%.
	claude: [
		{ from: 99, ms: 5_000 },
		{ from: 90, ms: 15_000 },
	],
};

const USUAL_INTERVAL_MS = 60_000;

/** How long after `reading` the next read is. */
export function pollInterval(cli: LimitedCli, reading: UsageReading): number {
	const most =
		reading.kind === "windows"
			? Math.max(-1, ...reading.windows.map((one) => one.usedPercent ?? -1))
			: -1;
	return (
		INTERVALS[cli].find((step) => most >= step.from)?.ms ?? USUAL_INTERVAL_MS
	);
}

// ---------------------------------------------------------------------------
// Every reader.

/** Resolves after `ms`, or as soon as `signal` is aborted. */
function waitFor(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}

/**
 * How long one whole attempt (finding the command, the environment, the start,
 * the handshake and the read) may take before it is abandoned and killed.
 */
export const READ_TIMEOUT_MS = 30_000;

/**
 * The waits after the second, third and later attempts in a row with no
 * reading (the first waits the usual cadence), the last repeated.
 */
export const BACKOFF_MS: readonly number[] = [
	2 * 60_000,
	5 * 60_000,
	10 * 60_000,
];

/**
 * `work`, failing if it is not settled within `ms`; its signal is aborted
 * then, so that what it has not started yet is never started.
 */
function within<T>(
	work: (signal: AbortSignal) => Promise<T>,
	ms: number,
	what: string,
): Promise<T> {
	const abandoned = new AbortController();
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => {
			const failure = new Error(
				`${what} was not answered within ${String(ms / 1000)} s`,
			);
			abandoned.abort(failure);
			reject(failure);
		}, ms);
		// Started inside the promise, so a throw before its first await is a
		// rejection too.
		Promise.resolve()
			.then(() => work(abandoned.signal))
			.then(
				(value) => {
					clearTimeout(timer);
					resolve(value);
				},
				(failure: unknown) => {
					clearTimeout(timer);
					reject(failure as Error);
				},
			);
	});
}

function usageUnreadable(
	cli: LimitedCli,
	profile: string,
	failure: unknown,
): NamedFailure {
	return new NamedFailure(
		withDetail(
			errorWireAt("usage_unreadable"),
			`${CLI_NAMES[cli]}, read with the profile “${profile}”: ${failureText(failure)}`,
		),
		{ cause: failure },
	);
}

/** What one attempt came to. */
type Outcome =
	| { readonly kind: "read"; readonly reading: UsageReading }
	| { readonly kind: "none"; readonly why: string }
	| { readonly kind: "failed"; readonly failure: unknown }
	| { readonly kind: "not_found" };

/** Why an attempt that the CLI answered had no reading. */
const NO_READING: Readonly<Record<LimitedCli, string>> = {
	claude:
		"no reading: Claude could not fetch its limits just now (its usage endpoint rate-limited it or could not be reached)",
	codex: "no reading: Codex had no limits to say just now",
};

/** Whether anybody may be looking: a window shown and the machine in use. */
export type UsageActivity = "active" | "quiet";

/** The shortest wait while DevHub is quiet (no window shown, the machine idle). */
export const QUIET_INTERVAL_MS = 10 * 60_000;

/** A wait longer than this lets the reader's process go; it is started again after. */
export const KEEP_OPEN_MS = 2 * 60_000;

/** The longest a reader skips for live Agents, since its own last attempt. */
export const AGENT_SKIP_MAX_MS = 10 * 60_000;

export interface UsageReadersDeps {
	/** Settings' profiles, in its order. */
	readonly profiles: readonly ConfiguredAgentProfile[];
	/** This Mac. */
	readonly runtime: Pick<Runtime, "resolveProgram" | "environment" | "home">;
	/** This Mac's launch PATH, which `resolveProgram` searches. */
	readonly searchPath: string;
	/** DevHub's own version, which Codex is told. */
	readonly clientVersion: string;
	readonly spawn: (command: MachineCommand, cwd: string) => LineProcess;
	/** A reading, taken just now. */
	readonly deliver: (cli: LimitedCli, reading: UsageReading) => void;
	readonly note: (cli: LimitedCli, note: UsageNoteWire) => void;
	/** An attempt gave nothing: when, and why. */
	readonly problem: (cli: LimitedCli, problem: UsageReaderProblem) => void;
	/** The root surface: a reader's failure, once per streak. */
	readonly report: (failure: NamedFailure) => void;
	/**
	 * When a live GUI Agent of the CLI last moved the readout (epoch ms, by
	 * `now`); absent: this reader never skips for Agents.
	 */
	readonly agentReadAt?: (cli: LimitedCli) => number | undefined;
	/** Whether anybody may be looking; `"active"` by default. */
	readonly activity?: () => UsageActivity;
	readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
	/** Main's log; `console.log` by default. */
	readonly log?: (line: string) => void;
	/** The clock; `Date.now` by default. */
	readonly now?: () => number;
}

/** The command a reader of `cli` runs: the profile's program, never its arguments. */
function usageCommand(
	cli: LimitedCli,
	program: string,
	env: Readonly<Record<string, string>>,
	secrets: SecretLocations,
): MachineCommand {
	const [file, ...args] = withSecretReader(
		[program, ...(cli === "claude" ? CLAUDE_USAGE_FLAGS : ["app-server"])],
		secrets,
	);
	return { file: file!, args, env };
}

function seconds(ms: number): string {
	return `${(ms / 1000).toFixed(1)} s`;
}

function delay(ms: number): string {
	return ms >= 60_000 ? `${String(Math.round(ms / 60_000))} min` : seconds(ms);
}

/** The readers, once started. */
export interface UsageReaders {
	stop(): void;
	/**
	 * Somebody may be looking again (a window shown or focused, the machine
	 * back): a wait stretched while DevHub was quiet ends early.
	 */
	wake(): void;
}

/**
 * Start a reader loop for each CLI with plan limits that has a profile; stop
 * them all with the answer. Everything a reader does — finding its command,
 * starting it, reading — happens after this returns.
 */
export function startUsageReaders(deps: UsageReadersDeps): UsageReaders {
	const stopped = new AbortController();
	/** The processes alive now, at most one per CLI. */
	const live = new Set<UsageSource>();
	/** The waits a `wake()` may end: each reader's current one. */
	const wakers = new Set<AbortController>();
	const wait = deps.wait ?? waitFor;
	const activity = deps.activity ?? (() => "active" as const);
	const log =
		deps.log ??
		((line: string) => {
			console.log(line);
		});
	const now = deps.now ?? Date.now;
	for (const cli of LIMITED_CLIS) {
		const profile = deps.profiles.find((one) => one.kind === cli);
		if (profile === undefined) continue;
		const say = (line: string) => {
			log(`[devhub] usage reader ${cli}: ${line}`);
		};
		let program: string | undefined;
		/** The open process, kept between readings. */
		let source: UsageSource | undefined;
		const letGo = () => {
			if (source === undefined) return;
			live.delete(source);
			source.close();
			source = undefined;
		};
		// One reading, on the kept process or a new one; every step of it
		// under the one timeout. A failure lets the process go.
		const attempt = async (signal: AbortSignal): Promise<Outcome> => {
			if (source?.ended.aborted === true) {
				say(
					`its process ended between readings (${failureText(source.ended.reason)}); starting another`,
				);
				letGo();
			}
			if (source === undefined) {
				if (program === undefined) {
					const resolved = await deps.runtime.resolveProgram(
						profile.command,
						deps.searchPath,
					);
					if (resolved.kind === "unavailable") return { kind: "not_found" };
					program = resolved.value;
				}
				let started;
				try {
					started = await profileProcess(
						processProfileOf(profile),
						localRuntime,
					);
				} catch (failure) {
					// Said once, standing, by the settings' own notice
					// (`profile-plaintext:<id>`): here it is only why there is
					// no reading, not a failure to say again.
					if (failure instanceof PlaintextSecretRefused)
						return { kind: "none", why: failure.message };
					throw failure;
				}
				const env = { ...(await deps.runtime.environment()), ...started.env };
				const home = await deps.runtime.home();
				if (signal.aborted) throw signal.reason;
				if (stopped.signal.aborted) return { kind: "none", why: "stopped" };
				const child = deps.spawn(
					usageCommand(cli, program, env, started.secrets),
					home,
				);
				const opened =
					cli === "claude"
						? new ClaudeUsageSource(child)
						: new CodexUsageSource(child, deps.clientVersion);
				source = opened;
				live.add(opened);
				const abandon = () => {
					if (source === opened) letGo();
				};
				signal.addEventListener("abort", abandon, { once: true });
				try {
					await opened.open();
				} catch (failure) {
					abandon();
					throw failure;
				} finally {
					signal.removeEventListener("abort", abandon);
				}
			}
			const asked = source;
			const abandon = () => {
				if (source === asked) letGo();
			};
			signal.addEventListener("abort", abandon, { once: true });
			try {
				const reading = await asked.read();
				return reading === undefined
					? { kind: "none", why: NO_READING[cli] }
					: { kind: "read", reading };
			} catch (failure) {
				abandon();
				throw failure;
			} finally {
				signal.removeEventListener("abort", abandon);
			}
		};
		/**
		 * Wait `ms`, or until `wake()`; whether it was woken. The process is
		 * let go first when the wait is long.
		 */
		const pause = async (ms: number): Promise<boolean> => {
			if (ms > KEEP_OPEN_MS) letGo();
			const waking = new AbortController();
			const stop = () => {
				waking.abort();
			};
			stopped.signal.addEventListener("abort", stop, { once: true });
			wakers.add(waking);
			try {
				await wait(ms, waking.signal);
			} finally {
				wakers.delete(waking);
				stopped.signal.removeEventListener("abort", stop);
			}
			return waking.signal.aborted && !stopped.signal.aborted;
		};
		const loop = async (): Promise<void> => {
			let last: UsageReading | undefined;
			// Attempts in a row with no reading; whether this streak's failure was said.
			let streak = 0;
			let said = false;
			// What the log said last, and how many lines it has not said since.
			let logged: { key: string; at: number } | undefined;
			let unsaid = 0;
			const note = (key: string, line: string) => {
				const at = now();
				if (
					logged === undefined ||
					logged.key !== key ||
					at - logged.at >= LOG_AGAIN_MS
				) {
					say(
						unsaid === 0
							? line
							: `${line} [${String(unsaid)} attempts not logged since the last line]`,
					);
					logged = { key, at };
					unsaid = 0;
				} else {
					unsaid += 1;
				}
			};
			while (!stopped.signal.aborted) {
				const started = now();
				let outcome: Outcome;
				try {
					outcome = await within(attempt, READ_TIMEOUT_MS, "the usage read");
				} catch (failure) {
					outcome = { kind: "failed", failure };
				}
				if (stopped.signal.aborted) return;
				const took = now() - started;
				if (outcome.kind === "not_found") {
					say(`the command ${profile.command} is not on this Mac; not read`);
					deps.note(cli, "cli_not_found");
					return;
				}
				const cadence =
					last === undefined ? USUAL_INTERVAL_MS : pollInterval(cli, last);
				let next: number;
				if (outcome.kind === "read") {
					last = outcome.reading;
					streak = 0;
					said = false;
					next = pollInterval(cli, last);
					deps.deliver(cli, outcome.reading);
					note(
						"read",
						`read in ${seconds(took)}: ${
							outcome.reading.kind === "no_plan_limits"
								? "no plan limits"
								: outcome.reading.windows.length === 0
									? "no windows"
									: outcome.reading.windows.map(describeWindow).join(", ")
						}`,
					);
				} else {
					streak += 1;
					next =
						streak === 1
							? cadence
							: BACKOFF_MS[Math.min(streak - 1, BACKOFF_MS.length) - 1]!;
					const text =
						outcome.kind === "none"
							? outcome.why
							: failureText(outcome.failure);
					deps.problem(cli, { at: now(), text });
					const tail = ` (${String(streak)} in a row; next in ${delay(next)})`;
					if (outcome.kind === "failed") {
						// Looked up again next time: a command that would not
						// start may have moved.
						program = undefined;
						if (!said) {
							said = true;
							deps.report(
								usageUnreadable(cli, profile.display_name, outcome.failure),
							);
						}
						note(
							`failed: ${text}`,
							`failed after ${seconds(took)}: ${text}${tail}`,
						);
					} else {
						note("none", `${text} (in ${seconds(took)})${tail}`);
					}
				}
				// Until the next reading is due: the wait stretched while
				// quiet, cut short by a wake, and a due reading skipped while
				// live Agents keep the readout moving.
				const attempted = now();
				let ms = next;
				for (;;) {
					const quiet = activity() === "quiet";
					const woken = await pause(
						quiet ? Math.max(ms, QUIET_INTERVAL_MS) : ms,
					);
					if (stopped.signal.aborted) return;
					const since = now() - attempted;
					if (woken) {
						if (since >= next) break;
						ms = next - since;
						continue;
					}
					const agentAt = deps.agentReadAt?.(cli);
					if (
						agentAt !== undefined &&
						now() - agentAt < next &&
						since + next <= AGENT_SKIP_MAX_MS
					) {
						note(
							"skipped",
							`skipped: an Agent moved the readout ${seconds(now() - agentAt)} ago`,
						);
						ms = next;
						continue;
					}
					break;
				}
			}
		};
		void loop()
			.catch((failure: unknown) => {
				// Nothing above throws; if it ever does, the log says the reader
				// ended rather than it going quiet.
				say(`stopped reading: ${failureText(failure)}`);
			})
			.finally(letGo);
	}
	return {
		stop() {
			stopped.abort();
			for (const source of live) source.close();
		},
		wake() {
			for (const waking of wakers) waking.abort();
		},
	};
}
