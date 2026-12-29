/**
 * `workspace`: the open ones, how one stands, and one opened, closed or handed to
 * the Orchestrator.
 */

import { UNSAVED } from "../../../../model/editorSession.js";
import { isOwnRow } from "../../../../model/workspaceNames.js";
import { standing } from "../../../standing.js";
import { nowManaged } from "../words/agent.js";
import { conversationsText } from "../../../../model/github.js";
import { mustName } from "../words/start.js";
import { unnamed } from "../../../../model/startRules.js";
import { worktreeOf } from "../../../../model/worktrees.js";
import { dateTime } from "../../../../model/clockTime.js";
import type { TellPorts, TellAnswer } from "../ports.js";
import {
	pullState,
	tellReview,
	reviewFacts,
	workspaceRow,
	worktreeNameProblems,
} from "../words/workspace.js";
import type { VerbTable, TellCall } from "../call.js";
import { flagTyped } from "../../../../model/verbCards.js";
import { Refusal } from "../../../../model/refusal.js";
import type { TellCommand } from "../command.js";
import {
	openQuestionWords,
	type OpenCloseQuestion,
} from "../../../shell/answeredCloses.js";
import { permitOver } from "../othersAgents.js";
import { refuseMissing } from "../missing.js";
import { namesOfMachine } from "../../../../model/machineId.js";
import { machineWhere } from "../../../../model/machineName.js";
import { nameAndId } from "../../../../model/idNames.js";

type Ports = Pick<
	TellPorts,
	| "workspaces"
	| "openWorkspace"
	| "closeWorkspace"
	| "panes"
	| "manageWorkspace"
	| "lookAtWorkspace"
>;

/** The flag that answers each question of a close. */
const CLOSE_FLAG: Readonly<Record<OpenCloseQuestion["of"], string>> = {
	folder: "worktree",
	agents: "agents",
	terminalProcesses: "terminals",
	unsavedEditors: "discard-unsaved",
};

export function workspaceVerbs(
	ports: Ports,
): VerbTable<
	| "workspace-list"
	| "workspace-open"
	| "workspace-close"
	| "workspace-show"
	| "workspace-manage"
> {
	return {
		"workspace-list": () => listWorkspaces(ports),
		"workspace-open": (command, call) => openWorkspace(ports, call, command),
		"workspace-close": (command, call) => closeWorkspace(ports, call, command),
		"workspace-show": (command, call) =>
			workspaceStatus(ports, call, command.workspace),
		"workspace-manage": (command, call) =>
			manageWorkspace(ports, call, command.workspace),
	};
}

function listWorkspaces(ports: Ports): TellAnswer {
	const workspaces = ports.workspaces();
	const lines = workspaces.map((workspace) => {
		const branch = workspace.repository?.branch;
		const clone = worktreeOf(workspace.repository);
		const facts = [
			machineWhere(namesOfMachine(workspace.machine)).trim() || undefined,
			branch === undefined ? undefined : `branch ${branch}`,
			clone === undefined ? undefined : `worktree of ${clone}`,
			...reviewFacts(workspace),
			// The Orchestrator row's own folder is a row of its own: its
			// helpers may have marked it, and it is not under itself.
			workspace.managed === true && workspace.orchestrator !== true
				? "managed"
				: undefined,
			`${String(workspace.agents.length)} agent${workspace.agents.length === 1 ? "" : "s"}`,
		].filter((fact) => fact !== undefined);
		return `${workspace.selected ? "*" : " "} ${workspace.id}  ${workspace.name}  ${workspace.root}  (${facts.join(", ")})`;
	});
	return {
		message:
			lines.length === 0
				? "開いているワークスペースはありません。"
				: lines.join("\n"),
		data: { workspaces: workspaces.map(workspaceRow) },
	};
}

/**
 * `workspace manage`: the same flag as `agent manage`, said of a folder.
 * Never Scratch or the Orchestrator row's own: they are rows of their
 * own.
 */
async function manageWorkspace(
	ports: Ports,
	call: TellCall,
	name: string,
): Promise<TellAnswer> {
	const workspace = call.workspace(name);
	if (isOwnRow(workspace))
		throw new Refusal(
			`${workspace.scratch ? workspace.name : "リーダー自身のワークスペース"} は独立した行で、Orchestrator の管理下には入りません。`,
		);
	await ports.manageWorkspace(workspace.id);
	return {
		message: nowManaged(workspace),
		data: { workspaceId: workspace.id, managed: true },
	};
}

/**
 * `workspace show W`: one Workspace, its branch's GitHub facts in full, as they
 * are now: what is old of them is read first.
 */
async function workspaceStatus(
	ports: Ports,
	call: TellCall,
	name: string,
): Promise<TellAnswer> {
	await ports.lookAtWorkspace(call.workspace(name).id);
	const workspace = call.workspace(name);
	const review = tellReview(workspace);
	const clone = worktreeOf(workspace.repository);
	const lines = [
		`${nameAndId(workspace.name, workspace.id)}  ${workspace.root}${machineWhere(namesOfMachine(workspace.machine))}${workspace.selected ? "  [selected]" : ""}`,
		`branch: ${workspace.repository?.branch ?? "なし (リポジトリではないか、まだ読んでいません)"}`,
		...(clone === undefined ? [] : [`worktree of: ${clone}`]),
		review.issue !== null
			? `Issue #${String(review.issue.number)} (${review.issue.state}): ${review.issue.title}  ${review.issue.url}${review.issue.projects.length === 0 ? "" : `\nlane: ${review.issue.projects.map((one) => `${one.lane ?? "none"} (${one.project})`).join(", ")}`}`
			: review.pendingIssue !== null
				? `Issue #${String(review.pendingIssue)}: GitHub からまだ返事がありません`
				: "Issue: none",
		review.pullRequest === null
			? review.pullRequestUnknown
				? "pull request: GitHub からまだ返事がありません"
				: "pull request: none"
			: `pull request #${String(review.pullRequest.number)} (${pullState(review.pullRequest)}): ${review.pullRequest.title}  ${review.pullRequest.url}\nreview decision: ${review.pullRequest.review}`,
		...(review.conversations === null
			? []
			: [`review: ${conversationsText(review.conversations)}`]),
		...(review.pullRequest === null
			? []
			: [
					review.checks === null
						? "CI: head のコミットに報告はまだありません"
						: `CI: ${review.checks.state} - ${String(review.checks.total)} 件中 失敗 ${String(review.checks.failing)}、待ち ${String(review.checks.pending)}、成功・スキップ ${String(review.checks.passedOrSkipped)}`,
				]),
		...(review.unavailable === null ? [] : [`unknown: ${review.unavailable}`]),
		`as of: ${review.fetchedAt === null ? "DevHub はまだ読み終えていません" : dateTime(Date.parse(review.fetchedAt))}${review.stale === null ? "" : ` (前回の読み込みは途中まで: ${review.stale})`}`,
	];
	return { message: lines.join("\n"), data: workspaceRow(workspace) };
}

/**
 * `workspace close W`: Close Workspace, with every question the window
 * would ask answered by a flag (`shell/answeredCloses.ts`).
 */
async function closeWorkspace(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "workspace-close" }>,
): Promise<TellAnswer> {
	const workspace = call.workspace(command.workspace);
	const closed = await ports.closeWorkspace(workspace.id, {
		folder: command.worktree,
		ends: {
			agents: command.agents === "stop",
			terminalProcesses: command.terminals === "close",
			unsavedEditors: command.discardUnsaved,
		},
		by: {
			caller: call.caller,
			permitted: async () => {
				const { agents } = call.workspace(workspace.id);
				// The yes is to ending these: one started there while the person
				// was asked is nobody's to end by it.
				const these = standing(() => {
					const more = ports
						.workspaces()
						.find((each) => each.id === workspace.id)
						?.agents.find((one) => !agents.some(({ id }) => id === one.id));
					if (more !== undefined)
						throw new Refusal(
							`確認を待つあいだに、ワークスペース「${workspace.name}」でエージェント「${more.name}」(${more.id}) が始まりました。それを終わらせてよいかは聞いていないので、何も閉じていません。それも終わらせてよければ、同じコマンドをもう一度実行してください。`,
						);
				});
				these.after(
					await permitOver(
						ports,
						call,
						agents,
						(names) =>
							`ワークスペース「${workspace.name}」を閉じる (エージェント${names}が終わる)`,
						"ends",
					),
				);
			},
		},
	});
	if (closed.kind === "questions")
		throw new Refusal(
			[
				`${nameAndId(workspace.name, workspace.id)} は閉じていません。ウインドウなら次を聞くので、答えをフラグで渡してください:`,
				...closed.questions.map(
					(question) =>
						`  ${flagTyped("workspace-close", CLOSE_FLAG[question.of])}  - ${openQuestionWords(question)}`,
				),
			].join("\n"),
		);
	const after = ports.workspaces();
	const next = after.find((each) => each.selected);
	const agents = workspace.agents.map((agent) => agent.id);
	const facts = [
		agents.length === 0
			? undefined
			: `エージェント ${String(agents.length)} 体を止めました (${workspace.agents.map((agent) => agent.name).join(", ")})`,
		closed.busyTerminalProcesses === 0
			? undefined
			: `ターミナルの実行中のプロセス ${String(closed.busyTerminalProcesses)} 個を終えました`,
		closed.discarded.length === 0
			? undefined
			: `${closed.discarded.join(", ")} の${UNSAVED}を捨てました`,
		closed.worktree === "removed"
			? `worktree ${workspace.root} を消しました`
			: closed.worktree === "kept"
				? `worktree ${workspace.root} はディスクに残しました`
				: undefined,
	].filter((fact) => fact !== undefined);
	const selection = workspace.selected
		? `選択中だったので、手で閉じたときと同じく次の行を選びました: ${next === undefined ? "なし" : nameAndId(next.name, next.id)}。`
		: "";
	return {
		message: `${nameAndId(workspace.name, workspace.id)} を閉じました${facts.length === 0 ? "" : `: ${facts.join("、")}`}。${selection}`,
		data: {
			workspaceId: workspace.id,
			closed: true,
			worktree: closed.worktree,
			stoppedAgents: agents,
			busyTerminalProcesses: closed.busyTerminalProcesses,
			discarded: closed.discarded,
			wasSelected: workspace.selected,
			selected: workspace.selected && next !== undefined ? next.id : null,
		},
	};
}

async function openWorkspace(
	ports: Ports,
	call: TellCall,
	{
		path,
		typed,
		worktree,
		worktreeName,
	}: Extract<TellCommand, { verb: "workspace-open" }>,
): Promise<TellAnswer> {
	const missing: string[] = [];
	for (const one of unnamed(
		call.startSide(),
		{ worktree: worktree !== undefined },
		{ worktree: worktreeName },
	))
		missing.push(mustName(one));
	worktreeNameProblems(worktreeName, missing);
	refuseMissing(missing);
	// An open Workspace's id is that Workspace's folder on its own machine
	// — an SSH Workspace's on its host, where its worktree's git runs —
	// never a folder of that name where `devhub` was typed. Anything else
	// is a path on the machine the asking `devhub` runs on.
	const named =
		typed === undefined
			? undefined
			: ports.workspaces().find((each) => each.id === typed);
	const root = named?.root ?? path;
	const machine = named?.machine ?? call.callerMachine();
	const id = await ports.openWorkspace(
		root,
		machine,
		worktree,
		call.callerIsOrchestratorSide() ? "orchestrator" : "person",
		worktreeName,
	);
	const workspace = ports.workspaces().find((each) => each.id === id);
	return {
		message: `ワークスペース ${id} を ${workspace?.root ?? root} で開きました。`,
		data: { workspaceId: id, root: workspace?.root ?? root },
	};
}
