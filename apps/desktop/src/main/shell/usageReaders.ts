/**
 * DevHub's own readers of Claude's, Codex's and Antigravity's plan limits, so
 * the Sidebar's readout is there without a GUI Agent having run a turn.
 *
 * One reader per CLI, reading with the first profile of that CLI in
 * Settings' order — its command and its environment, the account a launch from
 * it would use. The profile's own arguments are not passed: they are for a
 * conversation (a model, a permission mode, a session to resume), and the
 * reader must never load or start one. With several profiles of a CLI, the
 * first is the one read; the others are assumed to share its account.
 * Claude's and Codex's are the profiles of their kind. Antigravity's is the
 * first ACP profile (`kind = "acp"`) whose agent says it is Antigravity in
 * ACP's `initialize` (`agentInfo.name`, `acp/antigravityUsage.ts`): each ACP
 * profile is started once per start of DevHub, with its arguments — they
 * are what start its ACP server — sent `initialize` alone, which opens no
 * session, and stopped.
 *
 * **A process per reading.** Each attempt starts the CLI, does the
 * handshake, reads once and stops it, however the attempt ends (a reading, no
 * reading, a failure, the timeout, the readers stopping). Nothing is kept
 * between readings: a start of `claude -p` costs about 0.5–0.7 s of CPU, which
 * is taken over keeping an idle one at about 180 MB resident per reader
 * (claude 2.1.336, Linux). Claude's reader starts no MCP server
 * (`CLAUDE_USAGE_FLAGS`).
 *
 * - **Claude**: `claude -p` in stream-json (`CLAUDE_USAGE_FLAGS`), sent the
 *   control requests `initialize` and then `get_usage` — the SDK's
 *   `SDKControlGetUsageRequest`, which the SDK marks experimental. No model is
 *   called and no message is ever written.
 * - **Codex**: `codex app-server`, sent `initialize`, `initialized`,
 *   `account/read` and — for a ChatGPT sign-in — the public
 *   `account/rateLimits/read`, the request Codex's own TUI polls. No thread is
 *   opened.
 * - **Antigravity**: `agy usage --json`, the CLI's documented quota command
 *   (1.5.22 and later), read whole once it has ended with exit code 0. Sent
 *   nothing, its stdin closed; no conversation is started and no model
 *   called. An `agy` older than `ANTIGRAVITY_USAGE_SINCE` (which says why) by its
 *   `agentInfo.version` is not started with `usage` at all.
 *
 * A sign-in with no plan limits (an API key, Bedrock) is an answer, said in
 * the Sidebar as a state. A CLI whose command is not on this machine is not
 * started, and the readout says so too.
 *
 * # How often
 *
 * By the most used window of the reader's latest reading: 60 s, 15 s from 90%,
 * 5 s from 99% (Codex's TUI rule also has 30 s from 75%; Claude's endpoint is
 * experimental, so it stays at 60 s until a window reaches 90%). Antigravity's
 * is 60 s whatever it reads: each reading is a start of its CLI beside the
 * live `agy acp` Agents, which share its sign-in. The first
 * reading is at start, and is always taken. Then, when a reading is due:
 *
 * - **Live Agents first.** It is skipped while a GUI Agent of the CLI moved
 *   the readout within the cadence (`agentReadAt`; see `usageLimits.ts`):
 *   their rate-limit reports are the same limits, already in the readout. Not
 *   for longer than `AGENT_SKIP_MAX_MS` since the reader's last attempt: an
 *   Agent's report may name one window only, and only the reader reads the
 *   extra usage. A reader given no `agentReadAt` (a `[claude] accounts`
 *   reader, whose account no Agent's report names) never skips.
 * - **Nobody looking.** While nobody is (`quiet`: no window on screen, or
 *   the machine idle or locked) the wait is at least `QUIET_INTERVAL_MS`.
 *   `wake()` — somebody may be again — ends such a wait: the reading is taken at once if the usual cadence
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
 * Not retried: a command that is not on this machine (the readout says so; a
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

import { tookSeconds, limitLength } from "../../model/amounts.js";
import {
	PlaintextSecretRefused,
	processProfileOf,
	profileRun,
	withSecretReader,
} from "../secrets/secretLaunch.js";
import { withinDeadline } from "../withDeadline.js";

import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { UsageReading } from "../../model/usage.js";
import {
	LIMITED_CLI_NAMES,
	LIMITED_CLIS,
	type LimitedCli,
} from "../../model/usageClis.js";
import {
	errorWireAt,
	failureText,
	NamedFailure,
	reasonOf,
	withReason,
	saysItself,
} from "../../model/failure.js";
import { CLAUDE_USAGE_FLAGS } from "../agent/conversation/claude/argv.js";
import { APP_SERVER } from "../agent/conversation/codex/argv.js";
import type { MachineCommand, Runtime } from "../runtime/runtime.js";
import { acpAgentInfo } from "../agent/conversation/acp/agentInfo.js";
import type { AcpAgentInfo } from "../agent/conversation/acp/initialize.js";
import { ClaudeUsageSource } from "../agent/conversation/claude/usageSource.js";
import { CodexUsageSource } from "../agent/conversation/codex/usageSource.js";
import type { LineProcess } from "../process/lineProcess.js";
import type { UsageSource } from "../agent/conversation/usageSource.js";
import {
	ANTIGRAVITY_USAGE_ARGS,
	ANTIGRAVITY_USAGE_SINCE,
	AntigravityUsageSource,
	hasUsageCommand,
} from "../agent/conversation/acp/antigravityUsage.js";
import { ANTIGRAVITY_AGENT_NAME } from "../../model/cliDefaults.js";
import {
	describeWindow,
	LOG_AGAIN_MS,
	type UsageNote,
	type UsageProblem,
	type UsageLimits,
} from "./usageLimits.js";
import { type Reason, reasonIn, Refusal } from "../../model/refusal.js";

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
	// A start of the CLI each time, beside live Agents of the same sign-in.
	antigravity: [],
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

function usageUnreadable(
	cli: LimitedCli,
	profile: string,
	failure: unknown,
): NamedFailure {
	return new NamedFailure(
		withReason(
			errorWireAt("usage_unreadable"),
			reasonIn(
				reasonOf(failure),
				(why) =>
					`${LIMITED_CLI_NAMES[cli]}, read with the profile “${profile}”: ${why}`,
				(why) =>
					`${LIMITED_CLI_NAMES[cli]}（プロファイル「${profile}」）: ${why}`,
			),
		),
		{ cause: failure },
	);
}

/** What one attempt came to. */
type Outcome =
	| { readonly kind: "read"; readonly reading: UsageReading }
	| { readonly kind: "none"; readonly reason: Reason }
	| { readonly kind: "failed"; readonly failure: unknown }
	| { readonly kind: "not_found" };

/** Why an attempt that the CLI answered had no reading. */
const NO_READING: Readonly<Record<LimitedCli, Reason>> = {
	claude: {
		message:
			"no reading: Claude could not fetch its limits just now (its usage endpoint rate-limited it or could not be reached)",
		shown:
			"Claude が今は上限を取得できませんでした（使用量の問い合わせ先が、レート制限中か、つながりません）。",
	},
	codex: {
		message: "no reading: Codex had no limits to say just now",
		shown: "Codex が今は上限を答えませんでした。",
	},
	antigravity: {
		message: "no reading: Antigravity had no quota to say just now",
		shown: "Antigravity が今は残量を答えませんでした。",
	},
};

/**
 * The shortest wait while nobody is looking. A floor of the readers' own, not
 * the blind polls' stretch (`pollCadence.ts`): a full window is read every
 * 5 s, and ten times that is still far more than its vendor should be asked
 * for a readout nobody sees.
 */
export const QUIET_INTERVAL_MS = 10 * 60_000;

/** The longest a reader skips for live Agents, since its own last attempt. */
export const AGENT_SKIP_MAX_MS = 10 * 60_000;

export interface UsageReadersDeps {
	/** Settings' profiles, in its order. */
	readonly profiles: readonly ConfiguredAgentProfile[];
	/** This Mac. */
	readonly runtime: Pick<
		Runtime,
		"resolveProgram" | "environment" | "home" | "exec" | "names"
	>;
	/** This Mac's launch PATH, which `resolveProgram` searches. */
	readonly searchPath: string;
	/** DevHub's own version, which Codex is told. */
	readonly clientVersion: string;
	readonly spawn: (command: MachineCommand, cwd: string) => LineProcess;
	/** A reading, taken just now. */
	readonly deliver: (cli: LimitedCli, reading: UsageReading) => void;
	readonly note: (cli: LimitedCli, note: UsageNote) => void;
	/** An attempt gave nothing: when, and why. */
	readonly problem: (cli: LimitedCli, problem: UsageProblem) => void;
	/** The root surface: a reader's failure, once per streak. */
	readonly report: (failure: NamedFailure) => void;
	/**
	 * When a live GUI Agent of the CLI last moved the readout (epoch ms, by
	 * `now`); absent: this reader never skips for Agents.
	 */
	readonly agentReadAt?: UsageLimits["agentReadAt"];
	/** Whether nobody can be looking (`pollCadence.ts`, `nobodyLooking`). */
	readonly quiet: () => boolean;
	readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
	/** Which account these read, where the log has readers of more than one. */
	readonly account?: string;
	/** Main's log; `console.log` by default. */
	readonly log?: (line: string) => void;
	/** The clock; `Date.now` by default. */
	readonly now?: () => number;
}

/** What a reader of each CLI runs after the profile's program. */
const USAGE_ARGS: Readonly<Record<LimitedCli, readonly string[]>> = {
	claude: CLAUDE_USAGE_FLAGS,
	codex: [APP_SERVER],
	antigravity: ANTIGRAVITY_USAGE_ARGS,
};

function usageSource(
	cli: LimitedCli,
	child: LineProcess,
	clientVersion: string,
): UsageSource {
	switch (cli) {
		case "claude":
			return new ClaudeUsageSource(child);
		case "codex":
			return new CodexUsageSource(child, clientVersion);
		case "antigravity":
			return new AntigravityUsageSource(child);
	}
}

function delay(ms: number): string {
	return ms >= 60_000
		? limitLength(Math.round(ms / 60_000) * 60_000, "en")
		: tookSeconds(ms);
}

/** The readers, once started. */
export interface UsageReaders {
	stop(): void;
	/**
	 * Somebody may be looking again: a wait stretched while nobody was ends
	 * early.
	 */
	wake(): void;
}

/** The profile whose account Claude's or Codex's readout is of: the first of its kind. */
export function readProfile(
	cli: Exclude<LimitedCli, "antigravity">,
	profiles: readonly ConfiguredAgentProfile[],
): ConfiguredAgentProfile | undefined {
	return profiles.find((one) => one.kind === cli);
}

/**
 * Start a reader loop for each CLI with plan limits that has a profile; stop
 * them all with the answer. Everything a reader does — finding its command,
 * asking an ACP profile what it is, starting it, reading — happens after
 * this returns.
 */
export function startUsageReaders(deps: UsageReadersDeps): UsageReaders {
	const stopped = new AbortController();
	/** The processes alive now: an attempt's, at most one per CLI. */
	const live = new Set<UsageSource>();
	/** The ACP servers being asked what they are now. */
	const asking = new Set<LineProcess>();
	/** The waits a `wake()` may end: each reader's current one. */
	const wakers = new Set<AbortController>();
	const wait = deps.wait ?? waitFor;
	const log =
		deps.log ??
		((line: string) => {
			console.log(line);
		});
	const now = deps.now ?? Date.now;
	/**
	 * What starts `profile`'s program, found at `program`, with `args`. The
	 * caller starts it and listens in one turn: nothing it says is missed.
	 */
	const starter = async (
		profile: ConfiguredAgentProfile,
		program: string,
		args: readonly string[],
		signal: AbortSignal,
	): Promise<() => LineProcess> => {
		const { env, secrets } = await profileRun(
			processProfileOf(profile),
			deps.runtime,
		);
		const home = await deps.runtime.home();
		signal.throwIfAborted();
		stopped.signal.throwIfAborted();
		const [file, ...rest] = withSecretReader([program, ...args], secrets);
		return () => deps.spawn({ file: file!, args: rest, env }, home);
	};
	const start = (cli: LimitedCli, profile: ConfiguredAgentProfile): void => {
		const say = (line: string) => {
			log(
				`[devhub] usage reader ${cli}${deps.account === undefined ? "" : ` (${deps.account})`}: ${line}`,
			);
		};
		let program: string | undefined;
		// One reading on a process of its own, started for it and stopped
		// once it is over, however it ends; every step of it under the one
		// timeout.
		const attempt = async (signal: AbortSignal): Promise<Outcome> => {
			if (program === undefined) {
				const resolved = await deps.runtime.resolveProgram(
					profile.command,
					deps.searchPath,
				);
				if (resolved.kind === "unavailable") return { kind: "not_found" };
				program = resolved.value;
			}
			let launch: () => LineProcess;
			try {
				launch = await starter(profile, program, USAGE_ARGS[cli], signal);
			} catch (failure) {
				// Said once, standing, by the settings' own notice
				// (`profile-plaintext:<id>`): here it is only why there is
				// no reading, not a failure to say again.
				if (failure instanceof PlaintextSecretRefused)
					return { kind: "none", reason: reasonOf(failure) };
				throw failure;
			}
			const source = usageSource(cli, launch(), deps.clientVersion);
			live.add(source);
			const end = () => {
				live.delete(source);
				source.close();
			};
			signal.addEventListener("abort", end, { once: true });
			try {
				await source.open();
				const reading = await source.read();
				return reading === undefined
					? { kind: "none", reason: NO_READING[cli] }
					: { kind: "read", reading };
			} catch (failure) {
				// What a CLI answers and DevHub does not read is said as such,
				// with what was wrong with it for the log.
				throw saysItself(failure)
					? failure
					: new Refusal(
							"the answer is not one DevHub reads",
							`${LIMITED_CLI_NAMES[cli]} の返事が、DevHub の読める形ではありませんでした。`,
							{ cause: failure },
						);
			} finally {
				signal.removeEventListener("abort", end);
				end();
			}
		};
		/** Wait `ms`, or until `wake()`; whether it was woken. */
		const pause = async (ms: number): Promise<boolean> => {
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
					outcome = await withinDeadline(
						attempt,
						READ_TIMEOUT_MS,
						() =>
							new Refusal(
								`the usage read was not answered within ${limitLength(READ_TIMEOUT_MS, "en")}`,
								`${LIMITED_CLI_NAMES[cli]} が ${limitLength(READ_TIMEOUT_MS)}以内に答えませんでした。`,
							),
					);
				} catch (failure) {
					outcome = { kind: "failed", failure };
				}
				if (stopped.signal.aborted) return;
				const took = now() - started;
				if (outcome.kind === "not_found") {
					say(
						`the command ${profile.command} is not on this machine; not read`,
					);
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
						`read in ${tookSeconds(took)}: ${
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
					// The person's words go to the readout, all that is known to the log.
					const { message: text, shown } =
						outcome.kind === "none"
							? outcome.reason
							: reasonOf(outcome.failure);
					deps.problem(cli, { at: now(), text: shown });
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
							`failed after ${tookSeconds(took)}: ${text}${tail}`,
						);
					} else {
						note("none", `${text} (in ${tookSeconds(took)})${tail}`);
					}
				}
				// Until the next reading is due: the wait stretched while
				// quiet, cut short by a wake, and a due reading skipped while
				// live Agents keep the readout moving.
				const attempted = now();
				let ms = next;
				for (;;) {
					const woken = await pause(
						deps.quiet() ? Math.max(ms, QUIET_INTERVAL_MS) : ms,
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
							`skipped: an Agent moved the readout ${tookSeconds(now() - agentAt)} ago`,
						);
						ms = next;
						continue;
					}
					break;
				}
			}
		};
		void loop().catch((failure: unknown) => {
			// Nothing above throws; if it ever does, the log says the reader
			// ended rather than it going quiet.
			say(`stopped reading: ${failureText(failure)}`);
		});
	};
	/**
	 * Whether `profile`'s agent is Antigravity, by what it says in ACP's
	 * `initialize`; `undefined` when it could not be asked (said in the log).
	 */
	const askWhat = async (
		profile: ConfiguredAgentProfile,
		signal: AbortSignal,
	): Promise<AcpAgentInfo | undefined> => {
		const resolved = await deps.runtime.resolveProgram(
			profile.command,
			deps.searchPath,
		);
		if (resolved.kind === "unavailable") return undefined;
		const launch = await starter(profile, resolved.value, profile.args, signal);
		const child = launch();
		asking.add(child);
		const end = () => {
			asking.delete(child);
			child.kill();
		};
		signal.addEventListener("abort", end, { once: true });
		try {
			return await acpAgentInfo(child, deps.clientVersion);
		} finally {
			signal.removeEventListener("abort", end);
			end();
		}
	};
	/** Antigravity's reader: the first ACP profile that says it is Antigravity. */
	const findAntigravity = async (
		candidates: readonly ConfiguredAgentProfile[],
	): Promise<void> => {
		const say = (line: string) => {
			log(`[devhub] usage reader antigravity: ${line}`);
		};
		for (const profile of candidates) {
			if (stopped.signal.aborted) return;
			let info: AcpAgentInfo | undefined;
			try {
				info = await withinDeadline(
					(signal) => askWhat(profile, signal),
					READ_TIMEOUT_MS,
					() =>
						new Error(
							`initialize of the ACP profile “${profile.display_name}” was not answered within ${limitLength(READ_TIMEOUT_MS, "en")}`,
						),
				);
			} catch (failure) {
				if (stopped.signal.aborted) return;
				say(
					`could not ask the ACP profile “${profile.display_name}” what it is: ${failureText(failure)}`,
				);
				continue;
			}
			if (info === undefined) {
				say(
					`the ACP profile “${profile.display_name}”'s command ${profile.command} is not on this machine; not asked what it is`,
				);
				continue;
			}
			if (info.name !== ANTIGRAVITY_AGENT_NAME) continue;
			if (stopped.signal.aborted) return;
			if (!hasUsageCommand(info.version)) {
				// Not started: an older CLI may take `usage` for a prompt.
				const since = ANTIGRAVITY_USAGE_SINCE.join(".");
				const old = new Refusal(
					`Antigravity ${info.version ?? "(no version said)"} of the profile “${profile.display_name}” is older than ${since}, the first Antigravity whose \`agy usage\` DevHub reads: update it (\`agy update\`), then restart DevHub.`,
					`Antigravity${info.version === undefined ? "" : ` ${info.version}`} は古いため、上限を読めません（${since} 以降が要ります）。\`agy update\` で更新してから、DevHub を再起動してください。`,
				);
				say(`not read: ${old.message}`);
				deps.problem("antigravity", { at: now(), text: old.shown });
				deps.report(usageUnreadable("antigravity", profile.display_name, old));
				return;
			}
			say(
				`the ACP profile “${profile.display_name}” is Antigravity ${info.version ?? ""}`.trimEnd(),
			);
			start("antigravity", profile);
			return;
		}
		say("no ACP profile is Antigravity; not read");
	};
	for (const cli of LIMITED_CLIS) {
		if (cli === "antigravity") {
			const acp = deps.profiles.filter((one) => one.kind === "acp");
			if (acp.length > 0)
				void findAntigravity(acp).catch((failure: unknown) => {
					log(
						`[devhub] usage reader antigravity: stopped looking: ${failureText(failure)}`,
					);
				});
			continue;
		}
		const profile = readProfile(cli, deps.profiles);
		if (profile !== undefined) start(cli, profile);
	}
	return {
		stop() {
			stopped.abort();
			for (const source of live) source.close();
			for (const child of asking) child.kill();
		},
		wake() {
			for (const waking of wakers) waking.abort();
		},
	};
}
