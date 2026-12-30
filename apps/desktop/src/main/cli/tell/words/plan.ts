/**
 * The plan in an answer: what waits on what, and the gates between.
 */

import type { TellAnswer } from "../ports.js";
import { WORDS_FROM_SAID } from "../../../../model/row.js";
import { byCodeUnit } from "../../../../model/nameOrder.js";
import { limitLength } from "../../../../model/amounts.js";
import {
	GATE_OVERDUE,
	gateTitle,
	gateUrls,
} from "../../../../model/gateTerms.js";
import type { TaskId } from "../../../../model/ids.js";
import {
	taskMark,
	gateMark,
	taskTag,
} from "../../../../model/orchestrationNumbers.js";
import {
	type NodeKey,
	type NodeRef,
	type PlanRisk,
	taskRef,
	nodeKey,
} from "../../../../model/plan.js";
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
	MarkedNode,
	OrchestratorBoardWire,
	TaskWire,
} from "../../../../ipc/orchestratorBoard.js";
import { pendingBefore } from "../../../../ipc/boardReading.js";
import { whenWords } from "./time.js";

export const NO_OPEN_TASKS = "開いているタスクはありません";

/**
 * The header of `task plan` and `orchestrator status`. The one place
 * `run_background`'s limits show: no task's state says it waits for a place.
 */
export function countsWords(board: OrchestratorBoardWire): string {
	const filed = byState(board.tasks);
	return [
		...(board.plan.run === undefined ? [] : [runWords(board.plan.run)]),
		...(filed.length === 0
			? [board.off ?? NO_OPEN_TASKS]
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

const RISK_WORDS: Readonly<Record<PlanRisk, string>> = {
	overdue: "期限超過",
	late: "間に合わない",
	behind: "遅れ気味",
	scope_conflict: "範囲衝突",
};

export function planLines(task: TaskWire, now: number): string[] {
	const plan = task.plan;
	const pending = pendingBefore(task);
	return [
		...(plan.after.length === 0
			? []
			: [
					`after: ${plan.after.map((one) => `${one.words}${one.title !== undefined ? `「${one.title}」` : ""}${one.urls === undefined ? "" : ` ${one.urls.join(" ")}`}${one.by === undefined ? "" : ` (by ${one.by})`}${one.satisfied ? " [satisfied]" : ""}`).join("; ")}`,
				]),
		...(plan.before.length === 0
			? []
			: [`before: ${plan.before.map((one) => one.mark).join(" ")}`]),
		...[
			`plan: ${pending.length > 0 ? `${waitWords({ kind: "gated" })} (${pending.map((one) => one.words).join(", ")})` : "待つものなし"}${plan.priority === undefined ? "" : `, priority ${priorityWords(plan.priority)}`}${plan.estimate === undefined ? "" : `, estimate ${plan.estimate}`}${plan.scope === undefined ? "" : `, scope ${plan.scope.join(" ")}`}`,
		],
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
						`指示 (${WORDS_FROM_SAID[one.from].by}, ${task.instructionHeld === true ? "保留中: 担当がターミナルのエージェントで届かない" : "担当に届け中"}): ${one.text}`,
				)),
		...(task.events ?? []).map((one) => `知らせ (担当に届け中): ${one.text}`),
		...(plan.deadline === undefined
			? []
			: [`deadline: ${whenWords(plan.deadline.at, now)}`]),
		...(plan.latestFinish === undefined ||
		nodeKey(plan.latestFinish.from.ref) === nodeKey(taskRef(task.id))
			? []
			: [
					`latest finish: ${whenWords(plan.latestFinish.at, now)} (${plan.latestFinish.from.mark} の期限から)`,
				]),
		...(plan.risk === undefined
			? []
			: [`risk: ${RISK_WORDS[plan.risk]} (${plan.risk})`]),
	];
}

const overdue = (gate: Pick<GateWire, "stalled">, mark: string): string =>
	gate.stalled === true ? ` ${mark} ${GATE_OVERDUE}` : "";

/** `gate=3 open (#123 が閉じたら) by upstream maintainer → t7`. */
export function gateLine(gate: GateWire): string {
	const check =
		gate.check === undefined
			? ""
			: ` — ${limitLength(gate.check.everyMs)}ごとに確認${gate.check.last === undefined ? "、まだ一度もなし" : `、最後は ${dateTime(gate.check.last.at)}`}`;
	return `${gateMark(gate.number)} ${gate.state} (${gate.conditions.map((one) => one.words).join(" | ")}) by ${gate.by}${gate.before.length === 0 ? "" : ` → ${gate.before.map((one) => one.mark).join(" ")}`}${check}${overdue(gate, "—")}`;
}

/**
 * `task plan`: each tree from its goals (a node with no open successor) down
 * through what it comes after. A node reached twice (a join) is named again
 * with ↑.
 */
export function planText(
	tasks: readonly TaskWire[],
	board: OrchestratorBoardWire,
	nextAt: number | undefined,
	now: number,
): string {
	const taskAt = new Map(
		tasks.map((one) => [nodeKey(taskRef(one.id)), one] as const),
	);
	const gateAt = new Map(
		board.plan.gates.map((one) => [nodeKey(one.ref), one] as const),
	);
	const shown = new Set<NodeKey>();
	const lines: string[] = [];
	const beside = (ref: NodeRef, side: "after" | "before") => {
		const key = nodeKey(ref);
		const nodes = taskAt.get(key)?.plan[side] ?? gateAt.get(key)?.[side] ?? [];
		return nodes.filter((one) => visible(one.ref));
	};
	const visible = (ref: NodeRef) =>
		taskAt.has(nodeKey(ref)) || gateAt.has(nodeKey(ref));
	const nodeLine = ({ ref, mark: name }: MarkedNode): string => {
		const task = taskAt.get(nodeKey(ref));
		if (task !== undefined) {
			const mark = pendingBefore(task).length > 0 ? "⏸" : "▶";
			const deadline =
				task.plan.deadline !== undefined
					? ` ⏰ ${whenWords(task.plan.deadline.at, now)}`
					: task.plan.latestFinish !== undefined
						? ` (遅くとも ${whenWords(task.plan.latestFinish.at, now)})`
						: "";
			const risk =
				task.plan.risk === undefined ? "" : ` ⚠ ${RISK_WORDS[task.plan.risk]}`;
			return `${mark} ${taskMark(task.number)} ${taskStateWords(task.state)} 「${task.title}」${task.plan.priority === undefined ? "" : ` 優先度 ${priorityWords(task.plan.priority)}`}${task.plan.estimate === undefined ? "" : ` [${task.plan.estimate}]`}${deadline}${risk}${task.pinned === true ? " · ピン留め" : ""}`;
		}
		const gate = gateAt.get(nodeKey(ref));
		if (gate === undefined) return `◇ ${name}`;
		const urls = gateUrls(gate);
		return `◇ ${gateMark(gate.number)} ${gate.state} 「${gateTitle(gate)}」${urls.length === 0 ? "" : ` ${urls.join(" ")}`} by ${gate.by}${gate.expectAt === undefined ? "" : ` (予定 ${whenWords(gate.expectAt, now)})`}${gate.check === undefined ? "" : ` (確認 ${gate.check.last === undefined ? "まだ" : whenWords(gate.check.last.at, now)}${gate.check.nextAt === undefined ? "" : ` → 次 ${whenWords(gate.check.nextAt, now)}`})`}${overdue(gate, "⚠")}`;
	};
	const walk = (node: MarkedNode, depth: number) => {
		const indent = "  ".repeat(depth);
		if (shown.has(nodeKey(node.ref))) {
			lines.push(`${indent}↑ ${node.mark} (上に)`);
			return;
		}
		shown.add(nodeKey(node.ref));
		lines.push(`${indent}${nodeLine(node)}`);
		for (const pred of beside(node.ref, "after")) walk(pred, depth + 1);
	};
	const goals = [
		...tasks.map(({ id, number }) => ({
			ref: taskRef(id),
			mark: taskMark(number),
		})),
		...board.plan.gates.map(({ ref, number }) => ({
			ref,
			mark: gateMark(number),
		})),
	].filter(({ ref }) => beside(ref, "before").length === 0);
	// The roots in the plan order, then the gates.
	const rankOf = new Map<NodeKey, number>(
		(board.plan.run?.order ?? []).map((id, at) => [nodeKey(taskRef(id)), at]),
	);
	const rank = ({ ref }: MarkedNode) => rankOf.get(nodeKey(ref)) ?? Infinity;
	for (const goal of goals.sort(
		(a, b) => rank(a) - rank(b) || byCodeUnit(a.mark, b.mark),
	))
		walk(goal, 0);
	const section = (head: string, items: readonly { line: string }[]) =>
		items.length === 0
			? []
			: ["", head, ...items.map((one) => `  ${one.line}`)];
	const inRun = (ids: readonly TaskId[]) =>
		ids.flatMap((id) => taskAt.get(nodeKey(taskRef(id))) ?? []);
	const risky = (risk: PlanRisk) =>
		tasks
			.filter((one) => one.plan.risk === risk)
			.map((one) => ({ line: taskTag(one) }));
	const run = board.plan.run;
	return [
		...(run === undefined
			? []
			: [
					`${countsWords(board)}${
						run.running.length === 0
							? ""
							: ` (実行中 ${inRun(run.running)
									.map((one) => taskMark(one.number))
									.join(", ")})`
					}`,
					`優先度順: ${
						run.order.length === 0
							? "なし"
							: inRun(run.order)
									.map(
										({ number, plan: { priority } }) =>
											`${taskMark(number)}${priority === undefined ? "" : ` (${priorityWords(priority)})`}`,
									)
									.join(" → ")
					}`,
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

/** The answer to a gate made or edited (`did`) whose conditions hold already. */
export function metAtOnce(
	did: string,
	gate: GateWire,
	met: string,
): TellAnswer {
	return {
		message: `${did}: ${gateLine(gate)}\nすぐに満たされました: ${met}。待つものはなく、あとのタスクを進めてかまいません。`,
		data: { ...gate, met },
	};
}
