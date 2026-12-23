import type { TaskId } from "../../../../model/orchestrationIds.js";
/**
 * The plan in an answer: what waits on what, and the gates between.
 */

import { type NodeRef, refWords, taskRef } from "../../../../model/plan.js";
import { dateTime } from "../../../../model/clockTime.js";
import { priorityWords } from "../../../../model/priority.js";
import {
	byState,
	TASK_STATE_WORDS,
	taskStateWords,
} from "../../../../model/taskState.js";
import { waitWords } from "../../../../model/wait.js";
import { retryWords } from "../../../../model/failedAct.js";
import type {
	GateWire,
	OrchestratorBoardWire,
	TaskWire,
} from "../../../../ipc/orchestratorBoard.js";
import { pendingBefore } from "../../../../model/boardReading.js";
import { whenWords } from "./time.js";

/**
 * The header of `task plan` and `orchestrator status`: `run_background`'s
 * counts, globally, each by what it counts — how many run, of how many at
 * once, and how many wait for a place: the one place its limits show, for no
 * task's state says it waits for a slot — then how many tasks are in each
 * state.
 */
export function countsWords(board: OrchestratorBoardWire): string {
	const filed = byState(board.tasks);
	return [
		...(board.plan.run === undefined ? [] : [runWords(board.plan.run)]),
		...(filed.length === 0
			? ["開いているタスクはありません"]
			: filed.map(
					({ state, tasks }) =>
						`${TASK_STATE_WORDS[state]} ${String(tasks.length)}`,
				)),
	].join(" · ");
}

function runWords(
	run: NonNullable<OrchestratorBoardWire["plan"]["run"]>,
): string {
	const counts = (running: number, limit: number, waiting: number) =>
		`実行中 ${String(running)} (上限 ${String(limit)})、空き待ち ${String(waiting)}`;
	return [
		`メンバー: ${counts(run.running.length, run.limit, (run.accepted ?? []).length)}`,
		...(run.checks === undefined
			? []
			: [
					`リーダー: ${counts(run.checks.running, run.checks.limit, run.checks.waiting)}`,
				]),
	].join(" · ");
}

const RISK_WORDS: Readonly<
	Record<NonNullable<TaskWire["plan"]["risk"]>, string>
> = {
	overdue: "期限超過",
	late: "間に合わない",
	behind: "遅れ気味",
	scope_conflict: "範囲衝突",
};

/** A task's place in the plan, a line each: what it waits on, its deadline, its risk. */
export function planLines(task: TaskWire, now: number): string[] {
	const plan = task.plan;
	const pending = pendingBefore(task);
	return [
		...(plan.after.length === 0
			? []
			: [
					`after: ${plan.after.map((one) => `${one.words}${one.kind === "task" && one.title !== undefined ? `「${one.title}」` : ""}${one.urls === undefined ? "" : ` ${one.urls.join(" ")}`}${one.by === undefined ? "" : ` (by ${one.by})`}${one.satisfied ? " [satisfied]" : ""}`).join("; ")}`,
				]),
		...(plan.before.length === 0 ? [] : [`before: ${plan.before.join(" ")}`]),
		...(task.state.kind === "done"
			? []
			: [
					`plan: ${pending.length > 0 ? `${waitWords({ kind: "gated" })} (${pending.map((one) => one.words).join(", ")})` : "待つものなし"}${plan.priority === undefined ? "" : `, priority ${priorityWords(plan.priority)}`}${plan.estimate === undefined ? "" : `, estimate ${plan.estimate}`}${plan.scope === undefined ? "" : `, scope ${plan.scope.join(" ")}`}`,
				]),
		...(task.pinned === true
			? [
					"ピン留め (マスター): モードによらず full と同じに配信・開始し、上限を越えても進む (上限には数える) — 最後までやり切ってください",
				]
			: []),
		...(task.retry === undefined
			? []
			: [`再試行: ${retryWords(task.retry, now, "message")}`]),
		...(task.questionQueued === true
			? [
					"保留中の質問: メンバーがオフの間に聞いた (オンにするとリーダーに届く)",
				]
			: []),
		...(task.instruction === undefined
			? []
			: task.instruction.map(
					(one) =>
						`指示 (${one.from === "person" ? "マスター" : one.from === "devhub" ? "DevHub" : "リーダー"}, ${task.instructionHeld === true ? "保留中: 担当がターミナルのエージェントで届かない" : "担当に届け中"}): ${one.text}`,
				)),
		...(task.events ?? []).map((one) => `知らせ (担当に届け中): ${one.text}`),
		...(plan.deadline === undefined
			? []
			: [`deadline: ${whenWords(plan.deadline.at, now)}`]),
		...(plan.latestFinish === undefined ||
		plan.latestFinish.from === task.id ||
		task.state.kind === "done"
			? []
			: [
					`latest finish: ${whenWords(plan.latestFinish.at, now)} (%${String(plan.latestFinish.from)} の期限から)`,
				]),
		...(plan.risk === undefined
			? []
			: [`risk: ${RISK_WORDS[plan.risk]} (${plan.risk})`]),
	];
}

/** `gate=3 open (#123 が閉じたら) by upstream maintainer → t7`. */
export function gateLine(gate: GateWire): string {
	const check =
		gate.check === undefined
			? ""
			: ` — ${String(Math.round(gate.check.everyMs / 60_000))} 分ごとに確認${gate.check.last === undefined ? "、まだ一度もなし" : `、最後は ${dateTime(gate.check.last.at)}`}`;
	const unmet = gate.conditions.flatMap((one) =>
		one.unmet === undefined
			? []
			: [
					` — ${one.short} は ${dateTime(one.unmet.at)} に満たされていません: ${one.unmet.words}`,
				],
	);
	return `gate=${String(gate.id)} ${gate.state} (${gate.conditions.map((one) => one.words).join(" | ")}) by ${gate.by}${gate.before.length === 0 ? "" : ` → ${gate.before.join(" ")}`}${check}${unmet.join("")}${gate.stalled === true ? " — 予定超過" : ""}`;
}

/**
 * `task plan`: the DAG as text — each tree from its goals (a node with no
 * open successor) down through what it comes after, one node a line,
 * marked ▶ runnable, ⏸ waiting, ◇ gate (◆ met), ✓ done, with deadlines,
 * risk and stalls; a node reached twice (a join) is named again with ↑.
 * Then the deadlines at risk, the scope conflicts and the stalled roots.
 */
export function planText(
	tasks: readonly TaskWire[],
	board: OrchestratorBoardWire,
	nextAt: number | undefined,
	now: number,
): string {
	const byRef = new Map<NodeRef, TaskWire>();
	for (const task of tasks) byRef.set(taskRef(task.id), task);
	const gates = new Map(board.plan.gates.map((one) => [one.ref, one]));
	const open = tasks.filter((one) => one.state.kind !== "done");
	const shown = new Set<NodeRef>();
	const lines: string[] = [];
	const preds = (ref: NodeRef): readonly NodeRef[] => {
		const task = byRef.get(ref);
		if (task !== undefined) return task.plan.after.map((one) => one.ref);
		return [...(gates.get(ref)?.after ?? [])];
	};
	const succs = (ref: NodeRef): readonly NodeRef[] => {
		const task = byRef.get(ref);
		if (task !== undefined) return [...task.plan.before];
		return [...(gates.get(ref)?.before ?? [])];
	};
	const visible = (ref: NodeRef) => {
		const task = byRef.get(ref);
		if (task !== undefined) return task.state.kind !== "done";
		const gate = gates.get(ref);
		return gate !== undefined;
	};
	const nodeLine = (ref: NodeRef): string => {
		const task = byRef.get(ref);
		if (task !== undefined) {
			const mark =
				task.state.kind === "done"
					? "✓"
					: pendingBefore(task).length > 0
						? "⏸"
						: "▶";
			const deadline =
				task.plan.deadline !== undefined
					? ` ⏰ ${whenWords(task.plan.deadline.at, now)}`
					: task.plan.latestFinish !== undefined && task.state.kind !== "done"
						? ` (遅くとも ${whenWords(task.plan.latestFinish.at, now)})`
						: "";
			const risk =
				task.plan.risk === undefined ? "" : ` ⚠ ${RISK_WORDS[task.plan.risk]}`;
			return `${mark} %${String(task.id)} ${taskStateWords(task.state)} 「${task.title}」${task.plan.priority === undefined ? "" : ` 優先度 ${priorityWords(task.plan.priority)}`}${task.plan.estimate === undefined ? "" : ` [${task.plan.estimate}]`}${deadline}${risk}${task.pinned === true ? " · ピン留め" : ""}`;
		}
		const gate = gates.get(ref);
		if (gate === undefined) return `◇ ${ref}`;
		const urls = gate.conditions.flatMap((one) => one.urls ?? []);
		return `◇ gate=${String(gate.id)} ${gate.state} 「${gate.conditions.map((one) => one.short).join(" / ")}」${urls.length === 0 ? "" : ` ${urls.join(" ")}`} by ${gate.by}${gate.expectAt === undefined ? "" : ` (予定 ${whenWords(gate.expectAt, now)})`}${gate.check === undefined ? "" : ` (確認 ${gate.check.last === undefined ? "まだ" : whenWords(gate.check.last.at, now)}${gate.check.nextAt === undefined ? "" : ` → 次 ${whenWords(gate.check.nextAt, now)}`})`}${gate.stalled === true ? " ⚠ 予定超過" : ""}`;
	};
	const walk = (ref: NodeRef, depth: number) => {
		const indent = "  ".repeat(depth);
		if (shown.has(ref)) {
			lines.push(`${indent}↑ ${refWords(ref)} (上に)`);
			return;
		}
		shown.add(ref);
		lines.push(`${indent}${nodeLine(ref)}`);
		for (const pred of preds(ref)) if (visible(pred)) walk(pred, depth + 1);
	};
	const goals = [
		...open.map((one) => taskRef(one.id)),
		...[...gates.keys()].filter(visible),
	].filter((ref) => !succs(ref).some(visible));
	// The roots in the plan order (highest priority first), then the gates.
	const rankOf = new Map<NodeRef, number>(
		(board.plan.run?.order ?? []).map((id, at) => [taskRef(id), at]),
	);
	const rank = (ref: NodeRef) => rankOf.get(ref) ?? Infinity;
	for (const goal of goals.sort(
		(a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0),
	))
		walk(goal, 0);
	const section = (head: string, items: readonly { line: string }[]) =>
		items.length === 0
			? []
			: ["", head, ...items.map((one) => `  ${one.line}`)];
	const task = (id: TaskId) => byRef.get(taskRef(id));
	const risky = (risk: string) =>
		open
			.filter((one) => one.plan.risk === risk)
			.map((one) => ({ line: `%${String(one.id)}「${one.title}」` }));
	const run = board.plan.run;
	return [
		...(run === undefined
			? []
			: [
					`${countsWords(board)}${(() => {
						const lists = ([["実行中", run.running]] as const).flatMap(
							([word, ids]) =>
								ids === undefined || ids.length === 0
									? []
									: [`${word} ${ids.map((id) => `%${String(id)}`).join(", ")}`],
						);
						return lists.length === 0 ? "" : ` (${lists.join("; ")})`;
					})()}`,
					`優先度順: ${run.order.length === 0 ? "なし" : run.order.map((id) => `%${String(id)}${task(id)?.plan.priority === undefined ? "" : ` (${priorityWords(task(id)!.plan.priority!)})`}`).join(" → ")}`,
					"",
				]),
		...(lines.length === 0
			? ["計画は空です。task new でノードを作れます。"]
			: lines),
		...section("期限が危ういもの:", [
			...risky("behind"),
			...risky("late"),
			...risky("overdue"),
		]),
		...section("スコープの衝突:", risky("scope_conflict")),
		...(nextAt === undefined
			? []
			: ["", `次の確認: ${whenWords(nextAt, now)}`]),
	].join("\n");
}
