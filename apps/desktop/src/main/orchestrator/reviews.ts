/**
 * The reviewer (`[orchestrator] review = "on"`, with `delivery = "scratch"`):
 * the main orchestrator session no longer handles events — scratch
 * sessions do, on the model `[orchestrator.delivery_models]` gives them —
 * and stands where the person stands instead, judging each handler's
 * decisions against what the person wants.
 *
 * Each handler run becomes one **review item**: its summary and the
 * decision-log records it made (`Decision.by`: its actions with their
 * effects, refusals, its own `decisions add`), no transcript. Items are
 * batched — sent when `REVIEW_BATCH` gather or `REVIEW_EVERY_MS` after the
 * first — and a **high-impact** one goes at once with what waits
 * (`highImpact`). The reviewer answers `OK` and nothing else when all is
 * as the person would want; otherwise NG with a reason, then corrects:
 * `orchestrator forks stop`, `decisions revert`, `decisions ng`, a
 * redirection, or — unsure what the person wants — an escalation. It never
 * answers the person's escalations (no command does).
 */

import { NO_BACKGROUND_WAIT } from "./backgroundWait.js";

import type { Decision } from "./decisions.js";

/** Items gathered before the reviewer is sent them. */
export const REVIEW_BATCH = 5;
/** The longest an item waits for its batch. */
export const REVIEW_EVERY_MS = 5 * 60_000;
/** Refusals of one run (stale `--rev`) that make it high-impact. */
export const REFUSALS_HIGH = 2;

export interface ReviewItem {
	/** `fork-N`: what `orchestrator forks stop` names it by, while it runs. */
	readonly key: string;
	readonly label: string;
	readonly model?: string;
	readonly summary: string;
	readonly decisions: readonly Decision[];
	/** Why it went at once; undefined: it waits for its batch. */
	readonly high?: string;
}

/**
 * Why a run's decisions want the reviewer now: a re-plan (the run queue's
 * order, a gate), a change to a task other than its delivery's, an
 * escalation raised or withdrawn, an agent stopped or started elsewhere,
 * or its writes refused as stale more than once.
 */
export function highImpact(
	decisions: readonly Decision[],
	deliveryTasks: readonly number[],
): string | undefined {
	const reasons: string[] = [];
	const effects = decisions.flatMap((one) => one.effects ?? []);
	if (effects.some((one) => one.kind === "order"))
		reasons.push("実行順を変えた");
	if (effects.some((one) => one.kind === "gate"))
		reasons.push("ゲートを足した");
	if (effects.some((one) => one.kind === "escalation"))
		reasons.push("エスカレーションを起票した");
	if (decisions.some((one) => one.text.startsWith("escalation-withdraw")))
		reasons.push("エスカレーションを取り下げた");
	if (decisions.some((one) => one.text.startsWith("agent-stop")))
		reasons.push("エージェントを止めた");
	const elsewhere = [
		...new Set(
			decisions
				.map((one) => one.task)
				.filter(
					(task): task is number =>
						task !== undefined && !deliveryTasks.includes(task),
				),
		),
	];
	if (elsewhere.length > 0)
		reasons.push(
			`ほかのタスク (${elsewhere.map((one) => `task=${String(one)}`).join(", ")}) に手を入れた`,
		);
	const refused = decisions.filter((one) => one.kind === "action.refused");
	if (refused.length >= REFUSALS_HIGH)
		reasons.push(`古い --rev で ${String(refused.length)} 回断られた`);
	return reasons.length === 0 ? undefined : reasons.join("、");
}

/** One item as the reviewer reads it: the run, then each record. */
export function reviewLines(item: ReviewItem): readonly string[] {
	return [
		`- ${item.key} ${item.label}${item.model === undefined ? "" : ` (${item.model})`}${item.high === undefined ? "" : ` ★ ${item.high}`}`,
		`  要約: ${item.summary.replace(/^\[fork\] /u, "")}`,
		...item.decisions.map(
			(one) =>
				`  #${String(one.id)} [${one.kind}]${one.task === undefined ? "" : ` task=${String(one.task)}`} ${one.text.split("\n")[0] ?? ""}${(one.effects ?? []).some((effect) => effect.kind !== "irreversible") ? " (取り消し可)" : ""}`,
		),
	];
}

/** The reviewer's message: what to judge by, how to answer, the items. */
export function reviewMessage(items: readonly ReviewItem[]): string {
	return [
		"[review] あなたはレビュー係です。下は scratch のセッションが処理した結果 (決めたこと・したこと) です。マスターと同じ位置に立って、マスターの意図 — 人自身の言葉と依頼、エスカレーションへの答え、示された優先順位と計画の理由 (devhub --tell decisions search で引ける) — に合っているかだけを判断してください。",
		"すべて合っていれば **OK とだけ** 返す (ほかに何も書かない、了解も要約もしない)。",
		'合わないものがあれば、NG としてどれがなぜマスターの意図と違うかを 1〜2 文で書き、直す: まだ動いているなら devhub --tell orchestrator forks stop <fork-N>、取り消すなら devhub --tell decisions revert <#id> (取り消せないものは一覧で返る)、そのうえで devhub --tell decisions ng "<理由>" --of <#id> を必ず残す (以後のタスクリーダーが検索して学ぶ)。正しい方向は担当のエージェントに agent send で伝えるか、計画を組み直す。',
		"マスターが何を望むか分からなくても、マスターの過去の答えと訂正 (decisions search --kind person.correction) からマスターが選ぶものに決めて直す。タスクリーダーがマスターの代わりに答えたエスカレーション (DevHub が回答) は、理由と根拠がマスターの意図に合っているか、マスターの答えがほかの開いている件にも一貫して当てはめられているかを見る。マスターに残るのは取り返しのつかないものと、レビューを完了と受け入れることだけ。",
		NO_BACKGROUND_WAIT,
		"",
		...items.flatMap(reviewLines),
	].join("\n");
}

export interface ReviewQueuePorts {
	/** Send `text` to the reviewer (the main orchestrator session). */
	readonly send: (text: string) => void;
	readonly setTimer?: (ms: number, run: () => void) => { cancel(): void };
}

/** Items batched for the reviewer; a high-impact one goes at once. */
export class ReviewQueue {
	#waiting: ReviewItem[] = [];
	#timer: { cancel(): void } | undefined;

	constructor(private readonly ports: ReviewQueuePorts) {}

	get waiting(): readonly ReviewItem[] {
		return this.#waiting;
	}

	add(item: ReviewItem): void {
		this.#waiting.push(item);
		if (item.high !== undefined || this.#waiting.length >= REVIEW_BATCH) {
			this.flush();
			return;
		}
		if (this.#timer === undefined && this.ports.setTimer !== undefined)
			this.#timer = this.ports.setTimer(REVIEW_EVERY_MS, () => {
				this.#timer = undefined;
				this.flush();
			});
	}

	flush(): void {
		this.#timer?.cancel();
		this.#timer = undefined;
		if (this.#waiting.length === 0) return;
		const items = this.#waiting;
		this.#waiting = [];
		this.ports.send(reviewMessage(items));
	}
}
