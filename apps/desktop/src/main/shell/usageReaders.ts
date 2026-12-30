/**
 * DevHub's own readers of Claude's, Codex's and Antigravity's plan limits
 * (`docs/agent-gui.md`, "Usage limits in the Sidebar" and "Antigravity's
 * quota": what each is asked, how often, and what becomes of an attempt that
 * reads nothing).
 *
 * **A process per reading.** Nothing is kept between readings: a start of
 * `claude -p` costs about 0.5–0.7 s of CPU, which is taken over keeping an idle
 * one at about 180 MB resident per reader (claude 2.1.336, Linux).
 *
 * A profile's own arguments are not passed: they are for a conversation (a
 * model, a permission mode, a session to resume), and a reader must never load
 * or start one.
 *
 * A failure is said once per streak and not taken back: the root surface has no
 * way to, so a recovery says nothing. A command that is not on this machine is
 * not tried again before the next start of DevHub.
 *
 * Each attempt's outcome goes to main's log (`[devhub] usage reader <cli>: …`)
 * when it is another kind than the line before, or a failure with other words,
 * and else once every `LOG_AGAIN_MS`.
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

/** At or over `from` percent of the most used window, every `ms`. */
const INTERVALS: Readonly<
	Record<LimitedCli, readonly { readonly from: number; readonly ms: number }[]>
> = {
	codex: [
		{ from: 99, ms: 5_000 },
		{ from: 90, ms: 15_000 },
		{ from: 75, ms: 30_000 },
	],
	// The endpoint is experimental.
	claude: [
		{ from: 99, ms: 5_000 },
		{ from: 90, ms: 15_000 },
	],
	// A start of the CLI each time, beside live Agents of the same sign-in.
	antigravity: [],
};

const USUAL_INTERVAL_MS = 60_000;

export function pollInterval(cli: LimitedCli, reading: UsageReading): number {
	const most =
		reading.kind === "windows"
			? Math.max(-1, ...reading.windows.map((one) => one.usedPercent ?? -1))
			: -1;
	return (
		INTERVALS[cli].find((step) => most >= step.from)?.ms ?? USUAL_INTERVAL_MS
	);
}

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

/** Of a whole attempt, finding the command and the environment included. */
export const READ_TIMEOUT_MS = 30_000;

/**
 * The waits after the second, third and later attempts in a row with no
 * reading. After the first it is the usual cadence.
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

type Outcome =
	| { readonly kind: "read"; readonly reading: UsageReading }
	| { readonly kind: "none"; readonly reason: Reason }
	| { readonly kind: "failed"; readonly failure: unknown }
	| { readonly kind: "not_found" };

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
 * The shortest wait while nobody is looking. It is a floor of the readers' own
 * and not the blind polls' stretch (`pollCadence.ts`): a full window is read so
 * often that ten times its interval is still far more than its vendor should be
 * asked for a readout nobody sees.
 */
export const QUIET_INTERVAL_MS = 10 * 60_000;

/** Counted from the reader's own last attempt. */
export const AGENT_SKIP_MAX_MS = 10 * 60_000;

export interface UsageReadersDeps {
	readonly profiles: readonly ConfiguredAgentProfile[];
	readonly runtime: Pick<
		Runtime,
		"resolveProgram" | "environment" | "home" | "exec" | "names"
	>;
	readonly searchPath: string;
	readonly clientVersion: string;
	readonly spawn: (command: MachineCommand, cwd: string) => LineProcess;
	readonly deliver: (cli: LimitedCli, reading: UsageReading) => void;
	readonly note: (cli: LimitedCli, note: UsageNote) => void;
	readonly problem: (cli: LimitedCli, problem: UsageProblem) => void;
	readonly report: (failure: NamedFailure) => void;
	/**
	 * Absent: this reader never skips for Agents. A `[claude] accounts` reader's
	 * account is one no Agent's report names.
	 */
	readonly agentReadAt?: UsageLimits["agentReadAt"];
	/** Whether nobody can be looking. */
	readonly quiet: () => boolean;
	readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
	readonly account?: string;
	readonly log?: (line: string) => void;
	readonly now?: () => number;
}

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

export interface UsageReaders {
	stop(): void;
	/**
	 * Somebody may be looking again: the wait ends, and the reading is taken at
	 * once if the usual cadence has passed since the last attempt, otherwise when
	 * it has.
	 */
	wake(): void;
}

export function readProfile(
	cli: Exclude<LimitedCli, "antigravity">,
	profiles: readonly ConfiguredAgentProfile[],
): ConfiguredAgentProfile | undefined {
	return profiles.find((one) => one.kind === cli);
}

/** Everything a reader does happens after this returns. */
export function startUsageReaders(deps: UsageReadersDeps): UsageReaders {
	const stopped = new AbortController();
	const live = new Set<UsageSource>();
	const asking = new Set<LineProcess>();
	/** The waits a `wake()` may end. */
	const wakers = new Set<AbortController>();
	const wait = deps.wait ?? waitFor;
	const log =
		deps.log ??
		((line: string) => {
			console.log(line);
		});
	const now = deps.now ?? Date.now;
	/**
	 * The caller starts it and listens in one turn, so that nothing it says is
	 * missed.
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
				// The settings' own notice says it, standing (`profile-plaintext:<id>`).
				// Here it is only why there is no reading.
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
				// What was wrong with it is for the log.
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
			// Attempts in a row with no reading, and whether this streak's failure was
			// said.
			let streak = 0;
			let said = false;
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
						// A command that would not start may have moved.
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
			// Nothing above throws. If it ever does, the reader does not go quiet.
			say(`stopped reading: ${failureText(failure)}`);
		});
	};
	/** `undefined`: its command is not on this machine. */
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
				// An older CLI may take `usage` for a prompt.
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
