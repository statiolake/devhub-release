/**
 * Where a `devhub:` link goes: what it is resolved against, and the move that
 * follows it (`docs/orchestrator.md`, "Links: `devhub:`").
 *
 * One function for every door a link comes in by, a chip clicked or a link the
 * system hands DevHub, so a link means one thing wherever it is clicked.
 */

import { popoverView } from "../model/orchestratorView.js";
import type { FilePlace } from "../model/editorFileAt.js";
import { goTo } from "../model/intents.js";
import type { WorkspaceId, AgentId, SessionId } from "../model/ids.js";
import type { PageIntent, AppOutcomeWire } from "./appShell.js";
import type { OrchestratorBoardWire } from "./orchestratorBoard.js";
import { boardEscalations } from "./boardReading.js";
import type {
	LinkableWorkspace,
	LinkPlaces,
	ResolvedLink,
} from "../model/devhubLink.js";
import { taskRef } from "../model/plan.js";
import { Refusal } from "../model/refusal.js";

/**
 * The places a link can name, from the snapshot and the board: of each row
 * only what a link asks, since the page keeps them until one of these moves
 * (`AgentsDevhubLinks`), and the rest of a row moves with every turn.
 */
export function linkPlaces(
	snapshot: { readonly workspaces: readonly LinkableWorkspace[] } | undefined,
	board: OrchestratorBoardWire,
): LinkPlaces {
	return {
		workspaces: (snapshot?.workspaces ?? []).map(
			({ id, label, root, location, agents }) => ({
				id,
				label,
				root,
				location,
				agents: agents.map(({ id, name, drawn }) => ({
					id,
					name,
					drawn: { status: drawn.status },
				})),
			}),
		),
		tasks: board.tasks,
		escalations: boardEscalations(board),
		orchestrator: true,
	};
}

export interface LinkNavigationPorts {
	readonly dispatch: (
		intent: PageIntent,
	) => Promise<AppOutcomeWire | undefined>;
	readonly openLinkedFile: (
		workspaceId: WorkspaceId,
		path: string,
		range: FilePlace | undefined,
	) => Promise<void>;
	readonly sessionAgent: (sessionId: SessionId) => Promise<AgentId | null>;
}

export async function navigateLink(
	target: ResolvedLink,
	ports: LinkNavigationPorts,
): Promise<void> {
	const select = (
		context: Extract<PageIntent, { kind: "select_context" }>["context"],
	) => ports.dispatch(goTo(context));
	switch (target.kind) {
		case "agent":
			await select({ kind: "agent", agentId: target.agent.id });
			return;
		case "workspace":
			await select({ kind: "workspace", workspaceId: target.workspace.id });
			return;
		case "orchestrator":
			await select({ kind: "orchestrator" });
			return;
		// A task: its node's popover over the diagram (a done one, not drawn,
		// its full page). A question: its task's full page, to answer it.
		case "task":
			await ports.dispatch({
				kind: "show_orchestrator_view",
				view: popoverView(taskRef(target.task.id)),
				reason: "explicit",
			});
			return;
		case "escalation":
			await ports.dispatch({
				kind: "show_orchestrator_view",
				view: { kind: "task", id: target.task.id },
				reason: "explicit",
			});
			return;
		case "file":
			await ports.openLinkedFile(
				target.workspace.id,
				target.path,
				target.line === undefined
					? undefined
					: { line: target.line, column: target.column ?? 1 },
			);
			return;
		case "session": {
			const agentId = await ports.sessionAgent(target.session);
			if (agentId === null)
				throw new Refusal(
					`No open agent is running the session ${target.session}. Resume it from an agent's /resume.`,
					"このセッションを動かしているエージェントは開いていません。エージェントの入力欄の /resume から再開してください。",
				);
			await select({ kind: "agent", agentId });
			return;
		}
	}
}
