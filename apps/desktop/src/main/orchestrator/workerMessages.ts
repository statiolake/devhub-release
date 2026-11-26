/**
 * Every text DevHub itself puts into a worker's conversation, in one place.
 *
 * The team is an organisation, and each worker-bound text says who speaks,
 * by role, as its first words (`<role>より: `, or `システム通知: `):
 *
 * - マスター: the person — their own words and answers, quoted;
 * - リーダー: the router (the orchestrator's own session);
 * - タスクリーダー: a handler, leading one task;
 * - システム通知: DevHub's own rule-based notice no role owns.
 *
 * The worker is a メンバー; the master's word wins (its skill says so).
 * Nobody but the master speaks in the person's name: a decision taken
 * for the person is the leader's or the task leader's, said as theirs.
 * `workerMessages.test.ts` holds every builder here to these rules.
 */

export const MASTER = "マスター";
export const LEADER = "リーダー";
export const TASK_LEADER = "タスクリーダー";
export const SYSTEM_NOTICE = "システム通知";

/** Every speaker a worker-bound text may start with. */
export const WORKER_SPEAKERS = [
	MASTER,
	LEADER,
	TASK_LEADER,
	SYSTEM_NOTICE,
] as const;
export type WorkerSpeaker = (typeof WORKER_SPEAKERS)[number];

/** `text`, said by `speaker`. */
export function spoken(speaker: WorkerSpeaker, text: string): string {
	return `${speaker === SYSTEM_NOTICE ? speaker : `${speaker}より`}: ${text}`;
}

/** The speaker of an answer DevHub's orchestrator side gave. */
export function answererOf(kind: "router" | "handler"): WorkerSpeaker {
	return kind === "router" ? LEADER : TASK_LEADER;
}

/**
 * The old vague framings, gone from every worker-bound text: who speaks is
 * said by role, never as "the user's input" or "the orchestrator's order".
 */
export const VAGUE_FRAMINGS: readonly RegExp[] = [
	/ユーザーからの入力/u,
	/オーケストレーター(から|の指示)/u,
	/処理役/u,
	/ルーター/u,
	/人の代わり/u,
	/\[DevHub\]/u,
	/DevHub より/u,
	/from the orchestrator/iu,
];

/** Said as the person starts talking with the agent directly. */
export const DIRECT_ENTER = spoken(
	SYSTEM_NOTICE,
	[
		"マスターとの直接対話になりました。マスターはこの会話にいるので、確認や相談はエスカレーションにせず、ここで直接してください。",
		"この間 `devhub --tell escalation new` とリーダーへの `agent send` は断られます。",
	].join("\n"),
);

/** Said as the person leaves direct mode. */
export const DIRECT_LEAVE = spoken(
	SYSTEM_NOTICE,
	[
		"マスターとの直接対話が終わりました。",
		"以後の確認や相談はエスカレーション (`devhub --tell escalation new`) でしてください。リーダー・タスクリーダーからの連絡も再び届きます。",
	].join("\n"),
);

function executedLine(executed: string | undefined): string[] {
	return executed === undefined ? [] : [`実行済み: ${executed}`];
}

/** The person took the recommendation as it was ("yes", no words). */
export function recommendationTakenMessage(
	id: number,
	title: string,
	recommendation: string,
	executed: string | undefined,
): string {
	return spoken(
		MASTER,
		[
			`esc=${String(id)}「${title}」は推奨どおりに: ${recommendation}`,
			...executedLine(executed),
			"これに沿って作業を続けてください。",
		].join("\n"),
	);
}

/** The person's own words to the worker's question, as typed. */
export function wordsAnswerMessage(
	id: number,
	title: string,
	words: string,
	option: string | undefined,
): string {
	return [
		spoken(
			MASTER,
			`esc=${String(id)}「${title}」への回答${option === undefined ? "" : ` (選択肢「${option}」)`}:`,
		),
		words,
		"これに沿って作業を続けてください。足りなければ、新しいエスカレーションで聞いてください。",
	].join("\n");
}

/** The leader's or a task leader's decision on the worker's question (`escalation answer`). */
export function decidedMessage(
	speaker: WorkerSpeaker,
	id: number,
	title: string,
	words: string,
	reason: string,
	executed: string | undefined,
): string {
	return spoken(
		speaker,
		[
			`esc=${String(id)}「${title}」は ${words} とします。理由: ${reason}`,
			...executedLine(executed),
			"これに沿って作業を続けてください。",
		].join("\n"),
	);
}

/** The person answered a completion report with words: not done yet. */
export function completionRejectedMessage(
	id: number,
	title: string,
	words: string,
): string {
	return [
		spoken(
			MASTER,
			`esc=${String(id)}「${title}」の完了報告への回答。完了は却下 (タスクは閉じていません):`,
		),
		words,
		"これに沿って同じタスクで作業を続けてください。終わったら、あらためて task done で完了報告を出してください。",
	].join("\n");
}

/** The leader returned an escalation to its writer, to be written again. */
export function returnedMessage(
	id: number,
	title: string,
	why: string,
): string {
	return spoken(
		LEADER,
		[
			`esc=${String(id)}「${title}」は差し戻します (マスターには上げていません)。理由: ${why}`,
			"本文は経緯を何も知らない人が単独で読んで判断できるように、根拠 (実機の確認・スクリーンショット・テスト出力・PR の URL) を添え、選択肢と --option を合わせて、escalation new で書き直してください。",
		].join("\n"),
	);
}

/** A prompt with its task's memo after it, whole. */
export function memoAppended(
	prompt: string,
	task: { readonly id: number; readonly title: string },
	when: string,
	memo: string,
): string {
	return `${prompt}\n\n---\nこのタスク (task=${String(task.id)}「${task.title}」) のメモ (${when}):\n${memo}`;
}

// --- the review loop (`model/reviewLoop.ts`) --------------------------------

/** What the reviewer is told of the work, and where it is. */
export interface ReviewBrief {
	readonly task: { readonly id: number; readonly title: string };
	readonly round: number;
	readonly depth: "review_light" | "review_deep";
	/** The person's request the task was made from, when it was. */
	readonly request?: string;
	readonly memo?: string;
	/** The task's links: Issues, pull requests, cards. */
	readonly links: readonly string[];
	/** Where the work is: the solver's branch and worktree. */
	readonly branch?: string;
	readonly folder?: string;
	/** What the solver said of this round. */
	readonly note?: string;
	/** Every earlier round's verdict and findings, when there were. */
	readonly history?: string;
}

const REVIEW_FOCUS: Readonly<Record<ReviewBrief["depth"], string>> = {
	review_light:
		"素直な見落としを探す軽いレビュー: 依頼どおりか、明らかなバグ・抜け・テスト不足・壊れた既存動作がないか。",
	review_deep:
		"設計・分析まで踏み込むレビュー: 依頼どおりかに加え、設計の妥当性、境界条件、不可逆な領域 (データ・移行・公開)、セキュリティ、性能、テストの十分さ。",
};

/** How a reviewer answers: the one parseable form. */
const VERDICT_HOW = [
	"結論は必ず次のどちらかのコマンドで返してください (チャットの返事だけでは届きません):",
	`- 問題なし: devhub --tell review verdict ok --task ${"{T}"}`,
	`- 差し戻し: devhub --tell review verdict ng --task ${"{T}"} --findings - (標準入力に指摘: 何が・どこで・どうなれば OK か)`,
	"あなたは成果物を直さず、読んで確かめるだけにしてください (直すのは実装者)。",
].join("\n");

/** The reviewer's brief: the first round's, or a re-review's. */
export function reviewBriefMessage(brief: ReviewBrief): string {
	const t = String(brief.task.id);
	const again = brief.round > 1;
	return spoken(
		TASK_LEADER,
		[
			again
				? `task=${t}「${brief.task.title}」の修正 (ラウンド ${String(brief.round)}) ができました。前回の指摘が直っているか、新しい問題がないかを再レビューしてください。`
				: `task=${t}「${brief.task.title}」の実装ができました。レビューをお願いします。`,
			"",
			"## 依頼されたこと",
			...(brief.request === undefined
				? []
				: [`マスターの依頼: ${brief.request}`]),
			`タスク: ${brief.task.title}`,
			...(brief.memo === undefined ? [] : [`メモ: ${brief.memo}`]),
			...(brief.links.length === 0
				? []
				: ["関連カード・リンク:", ...brief.links.map((one) => `- ${one}`)]),
			"",
			"## 成果物の場所",
			...(brief.branch === undefined ? [] : [`ブランチ: ${brief.branch}`]),
			...(brief.folder === undefined ? [] : [`作業ツリー: ${brief.folder}`]),
			...(brief.note === undefined ? [] : [`実装者の報告: ${brief.note}`]),
			...(brief.history === undefined || brief.history === ""
				? []
				: ["", "## これまでのレビュー", brief.history]),
			"",
			"## 確かめること",
			REVIEW_FOCUS[brief.depth],
			"",
			VERDICT_HOW.replaceAll("{T}", t),
		].join("\n"),
	);
}

/** The reviewer sent the round back: its findings, to the solver. */
export function reviewRejectedMessage(
	task: { readonly id: number; readonly title: string },
	ng: number,
	findings: string,
): string {
	const t = String(task.id);
	return [
		spoken(
			TASK_LEADER,
			`レビューで差し戻し (${String(ng)} 回目): task=${t}「${task.title}」`,
		),
		findings,
		"",
		`指摘を直し、終わったら devhub --tell review done --task ${t} --note - (何を直したか) で知らせてください。同じレビュアーが再レビューします。`,
	].join("\n");
}

/** The reviewer said OK: the solver may raise the completion report. */
export function reviewApprovedMessage(
	task: { readonly id: number; readonly title: string },
	round: number,
): string {
	const t = String(task.id);
	return spoken(
		TASK_LEADER,
		`レビュー OK (ラウンド ${String(round)}): task=${t}「${task.title}」。完了報告 (escalation new --review --task ${t}、根拠つき) を出してください。`,
	);
}

/** The loop guard stopped the loop: the master is asked. */
export function reviewStuckMessage(
	task: { readonly id: number; readonly title: string },
	ng: number,
	escalation: number | undefined,
): string {
	return spoken(
		TASK_LEADER,
		`レビューの差し戻しが ${String(ng)} 回続いたため、task=${String(task.id)}「${task.title}」の往復を止め、実装とレビューの食い違いとしてマスターに判断を仰ぎました${escalation === undefined ? "" : ` (esc=${String(escalation)})`}。回答が届くまで、この件の作業は待ってください。`,
	);
}
