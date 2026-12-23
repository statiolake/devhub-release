import { clockTime } from "../../model/clockTime.js";
import { because, type Wording } from "../../model/notice.js";
import type { Reason } from "../../model/refusal.js";
import type { PlanReview } from "./planReview.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { LeaderTurns } from "./leaderTurns.js";

/** DevHub's own failure, as the アプリ内通知 shows it (`OrchestratorPorts.condition`). */
export interface OwnFailure extends Wording {
	/** 「再試行」, when it has one: DevHub tries the operation again now. */
	readonly retry?: () => void;
}

export interface OwnFailuresPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "log" | "report" | "resolve">;
	readonly leaderTurns: Pick<LeaderTurns, "forks">;
	readonly reviews: () => PlanReview;
	readonly observe: () => void;
}

/**
 * DevHub's own failures (docs/orchestrator.md, "DevHub's own failures"): each
 * a standing condition on the アプリ内通知 under its key, up until what failed
 * is tried again and succeeds.
 */
export class OwnFailures {
	constructor(private readonly ports: OwnFailuresPorts) {}

	/**
	 * DevHub's own failure `key` holding (`OrchestratorPorts.condition`):
	 * up with `summary` and `detail`, and 「再試行」 when `retry` can try it
	 * again now; said on every change, never twice the same, never
	 * swallowed. `failureOver` takes it down.
	 */
	failure(key: string, said: Wording, retry?: () => void): void {
		const source = `orchestrator:${key}`;
		const was = this.#failures.get(source);
		this.#failures.set(source, {
			...said,
			...(retry === undefined ? {} : { retry }),
		});
		if (
			was !== undefined &&
			was.summary === said.summary &&
			was.detail === said.detail &&
			was.technical === said.technical &&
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

	/** DevHub's own failure `key` over: its notice taken down. */
	failureOver(key: string): void {
		const source = `orchestrator:${key}`;
		if (!this.#failures.delete(source)) return;
		this.ports.host.log(`[devhub] ${key}: over`);
		this.ports.host.resolve(source);
	}

	/** DevHub's own failures holding now, by source (`failure`). */
	readonly #failures = new Map<string, OwnFailure>();

	/**
	 * 「再試行」 pressed on one of DevHub's own failures' notices: the
	 * operation tried now — not at the next sweep. Succeeded, its source
	 * resolves the notice; failed again, it stands as it was. One no longer
	 * standing is nothing to try.
	 */
	#retryFailure(source: string): void {
		const one = this.#failures.get(source);
		if (one?.retry === undefined) return;
		this.ports.reviews().personActed();
		this.ports.host.log(`[devhub] ${source}: 再試行`);
		one.retry();
		this.ports.observe();
	}

	/**
	 * A step about no task that DevHub failed to carry out
	 * (docs/orchestrator.md, "DevHub's own failures"), a leader turn: no event
	 * and no escalation, a standing condition on the アプリ内通知 with
	 * 「再試行」 (`retry`); up until it is tried again and succeeds
	 * (`failureOver` with the same `key`). A task's own is kept on the task
	 * (`TaskActs.actFailed`).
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
	 * Every profile of a delivery's purpose, and of its fallbacks, unusable
	 * (`PurposesExhausted`): the fork pool holds what waits (`ForkPool.held`).
	 * `reported`: a task stands still on it, and the report of that cause says
	 * it (`StalledTasks.sayCauses`). Else nothing a task waits for is held, and it is
	 * DevHub's own failure (`no_profile`), on the アプリ内通知 — which providers
	 * are exhausted and until when — with 「再試行」 starting the held
	 * deliveries now; taken down once the hold lifts. Level: read each pass.
	 */
	observeNoProfile(reported: boolean): void {
		const failure = this.ports.leaderTurns.forks.held();
		if (failure === undefined || reported) {
			this.failureOver("no_profile");
			return;
		}
		const at = (ms: number | undefined) =>
			ms === undefined ? "復帰時刻不明" : `${clockTime(ms, Date.now())} まで`;
		this.failure(
			"no_profile",
			{
				summary:
					"使えるプロファイルがありません: リーダーを起動できず配信を保留しています",
				detail: [
					`${failure.until === undefined ? "いま" : at(failure.until)}使えるプロファイルがありません。急ぐなら、設定ウインドウの Orchestrator の「… のプロファイル」に別の CLI のプロファイルを足してください。`,
					...failure.skipped.map(
						(one) =>
							`- ${one.profile}（${one.unusable.provider}）: ${one.unusable.reason.shown}、${at(one.unusable.until)}`,
					),
				].join("\n"),
			},
			() => {
				this.ports.leaderTurns.forks.retryHeld();
			},
		);
	}

	/** The keys of those that stand now and begin with `prefix`. */
	keys(prefix: string): readonly string[] {
		return [...this.#failures.keys()].flatMap((source) =>
			source.startsWith(`orchestrator:${prefix}`)
				? [source.slice("orchestrator:".length)]
				: [],
		);
	}
}
