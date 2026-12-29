/**
 * `board` and `status`: everything as it is now, or one thing of it.
 */

import { NO_OPEN_TASKS } from "../words/plan.js";
import { workspaceHolding } from "../../../../model/workspaceHolding.js";
import { parseIssueName } from "../../../../model/github.js";
import { isWebUrl } from "../../../../model/outsideLinks.js";
import { parseMarkedTaskId } from "../../../../model/orchestrationIds.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import { tellReview } from "../words/workspace.js";
import type { VerbTable, TellCall } from "../call.js";
import type { TaskWire } from "../../../../ipc/orchestratorBoard.js";
import { byState, TASK_STATE_WORDS } from "../../../../model/taskState.js";
import { taskLine, taskDetailLines, raisedLines } from "../words/task.js";
import {
	needsActionLines,
	subjectText,
	subjectJson,
	githubPollingLine,
	modeJson,
} from "../words/orchestrator.js";
import { Refusal } from "../../../../model/refusal.js";
import { nameAndId } from "../../../../model/idNames.js";

type Ports = Pick<TellPorts, "orchestrator" | "orchestratorRow" | "workspaces">;

export function boardVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<"board" | "status"> {
	return {
		board: () => board(ports, clock),
		status: (command, call) => subjectStatus(ports, clock, call, command.ref),
	};
}

function board(ports: Ports, clock: TellClock): TellAnswer {
	const board = ports.orchestrator.board.wire();
	const now = clock.now();
	const section = (title: string, tasks: readonly TaskWire[]) => [
		`${title} (${String(tasks.length)}):`,
		...tasks.flatMap((task) => [
			`  ${taskLine(task)}`,
			...raisedLines(task, now).map((line) => `    ${line}`),
			...taskDetailLines(task, now).map((line) => `    ${line}`),
		]),
	];
	const filed = byState(board.tasks);
	const lines = [
		`orchestrator: ${board.orchestratorAgentId ?? "none"}  (mode ${board.mode})`,
		...(filed.length === 0 ? [`${NO_OPEN_TASKS}。`] : []),
		...filed.flatMap(({ state, tasks }) =>
			section(
				`${TASK_STATE_WORDS[state]} ${state}${state === "answer" ? " — マスターの答え待ち" : ""}`,
				tasks,
			),
		),
		...needsActionLines(board, now),
	];
	return {
		message: lines.join("\n"),
		data: {
			orchestratorAgentId: board.orchestratorAgentId ?? null,
			...modeJson(board.mode),
			tasks: board.tasks,
			needsAction: board.needsAction,
			planReview: {
				lastAt: ports.orchestrator.reviews.lastReviewAt,
				nextAt: ports.orchestrator.reviews.nextReviewAt,
			},
		},
	};
}

/**
 * `status <task|item|agent>`: one subject's whole state now, as one call —
 * a task's status, links (as DevHub read them), agents and
 * questions; an item's state, assignment, lanes and pull request and the
 * tasks linking it; an agent's task, and its Workspace's facts as the
 * Sidebar's tooltip has them.
 */
function subjectStatus(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	ref: string,
): TellAnswer {
	const now = clock.now();
	const typed = ref.trim();
	const task = parseMarkedTaskId(typed);
	if (task !== undefined) {
		const found = ports.orchestrator.board.status({
			task,
		});
		if (found === undefined) call.task(task);
		return {
			message: subjectText(found!, undefined, now),
			data: subjectJson(found!, undefined),
		};
	}
	const isItem = isWebUrl(typed) || parseIssueName(typed) !== undefined;
	if (isItem) {
		const found = ports.orchestrator.board.status({ item: ref });
		if (found === undefined) {
			// Say why here, with what GitHub polling says now: "see another
			// command" left the person guessing whether the item is off the
			// Projects or the Projects were never read.
			const github = ports.orchestratorRow.github();
			const why =
				github.assigned === undefined
					? "登録した Projects をまだ読んでいません"
					: `${github.notGiven === undefined ? "" : "読めた範囲では、"}登録した Projects の開いている項目ではなく、開いているタスクもリンクしていません (そこで自分に割り当てられているもの ${String(github.assigned)} 件)`;
			throw new Refusal(
				`DevHub は ${ref} を読んでいません: ${why}。読むのは、リーダーが動いている間の [orchestrator.github] の Projects にある Issue と PR、および開いているタスクがリンクしているものだけです。${githubPollingLine(github, ports.orchestrator.orchestratorAgentId, now)}`,
			);
		}
		return {
			message: subjectText(found, undefined, now),
			data: subjectJson(found, undefined),
		};
	}
	const agent = call.agent(ref);
	const found = ports.orchestrator.board.status({ agentId: agent.id });
	if (found === undefined)
		throw new Refusal(
			`${nameAndId(agent.name, agent.id)} は Orchestrator の不変条件で読んでいません (リーダー自身は読まず、DevHub の起動前は何も読みません)。`,
		);
	const workspace = workspaceHolding(ports.workspaces(), agent.id);
	const review = workspace && tellReview(workspace);
	return {
		message: subjectText(found, review, now),
		data: subjectJson(found, review ?? null),
	};
}
