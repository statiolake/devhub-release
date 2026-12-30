import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { ADD_A_PROFILE } from "../../model/waitReports.js";
import { skippedList } from "../../model/orchestratorPurposes.js";
import { clockTime } from "../../model/clockTime.js";
import { because, type Wording, sameWording } from "../../model/notice.js";
import type { Reason } from "../../model/refusal.js";
import type { PlanReview } from "./planReview.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { LeaderTurns } from "./leaderTurns.js";

/** DevHub's own failure, as the アプリ内通知 shows it. */
export interface OwnFailure extends Wording {
	/** 「再試行」, when it has one: DevHub tries the operation again now. */
	readonly retry?: () => void;
}

/** What a failure's key is under among the アプリ内通知's sources. */
const SOURCE = "orchestrator:";
const sourceOf = (key: string) => `${SOURCE}${key}`;

export interface OwnFailuresPorts
	extends Pick<OrchestratorLoop, "now" | "observe"> {
	readonly host: Pick<OrchestratorServicePorts, "log" | "report" | "resolve">;
	readonly leaderTurns: Pick<LeaderTurns, "forks">;
	readonly reviews: () => PlanReview;
}

/**
 * DevHub's own failures (docs/orchestrator.md, "DevHub's own failures"): each
 * a standing condition on the アプリ内通知 under its key, up until what failed
 * is tried again and succeeds.
 */
export class OwnFailures {
	constructor(private readonly ports: OwnFailuresPorts) {}

	/**
	 * Failure `key` holding: said again on every change of its words, never twice
	 * the same, until `failureOver`.
	 */
	failure(key: string, said: Wording, retry?: () => void): void {
		const source = sourceOf(key);
		const was = this.#failures.get(source);
		this.#failures.set(source, {
			...said,
			...(retry === undefined ? {} : { retry }),
		});
		if (
			was !== undefined &&
			sameWording(was, said) &&
			(was.retry === undefined) === (retry === undefined)
		)
			return;
		if (was === undefined) {
			const more = [said.detail, said.technical].flatMap((one) =>
				one === undefined ? [] : one.split("\n"),
			);
			this.ports.host.log(
				`[devhub] ${key}: ${said.summary}${more.length === 0 ? "" : ` (${more.join("; ")})`}`,
			);
		}
		this.ports.host.report(source, {
			...said,
			...(retry === undefined
				? {}
				: {
						retry: () => {
							this.#retryFailure(source);
						},
					}),
		});
	}

	failureOver(key: string): void {
		const source = sourceOf(key);
		if (!this.#failures.delete(source)) return;
		this.ports.host.log(`[devhub] ${key}: over`);
		this.ports.host.resolve(source);
	}

	readonly #failures = new Map<string, OwnFailure>();

	/** Tried now, not at the next sweep. One no longer standing is nothing to try. */
	#retryFailure(source: string): void {
		const one = this.#failures.get(source);
		if (one?.retry === undefined) return;
		this.ports.reviews().personActed();
		this.ports.host.log(`[devhub] ${source}: 再試行`);
		one.retry();
		this.ports.observe();
	}

	/**
	 * A step about no task that DevHub failed to carry out; a task's own is kept
	 * on the task (`TaskActs.actFailed`).
	 */
	stepFailed(made: {
		readonly key: string;
		readonly what: Reason;
		readonly evidence: readonly string[];
		readonly did: string;
		readonly retry?: () => void;
	}): void {
		this.failure(
			`step:${made.key}`,
			{
				...because(made.what.shown, made.what),
				detail: [...made.evidence, `DevHub がしたこと: ${made.did}`].join("\n"),
			},
			made.retry,
		);
	}

	/**
	 * What waits because every profile of its purpose, fallbacks too, is unusable
	 * (`ForkPool.held`). `reported`: a task stands still on it, and the report of
	 * that cause says it (`StalledTasks.sayCauses`). 「再試行」 starts the held
	 * deliveries. Level: read each pass.
	 */
	observeNoProfile(reported: boolean): void {
		const failure = this.ports.leaderTurns.forks.held();
		if (failure === undefined || reported) {
			this.failureOver("no_profile");
			return;
		}
		const now = this.ports.now();
		this.failure(
			"no_profile",
			{
				summary:
					"使えるプロファイルがありません: リーダーを起動できず配信を保留しています",
				detail: [
					`${failure.until === undefined ? "いま" : `${clockTime(failure.until, now)} まで`}使えるプロファイルがありません。${ADD_A_PROFILE}`,
					...skippedList(failure.skipped, now),
				].join("\n"),
			},
			() => {
				this.ports.leaderTurns.forks.retryHeld();
			},
		);
	}
}
