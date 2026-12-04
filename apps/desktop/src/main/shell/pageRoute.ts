/**
 * Where a Workspace's page is shown (`AppController.showWorkspacePage`):
 * the right area's tabs — ターミナル, ブラウザ, エディタ, レビュー and an
 * extension's pages — are the Workspace's pages, the same pages beside one
 * of its Agents or filling its own view (the Workspace selected full). So
 * showing one never needs an Agent: this answers what the view selects so
 * the Workspace's pages are on screen. Pure, over the model's answers, so
 * the rule is tested without a window; every way a page is shown — a file
 * opened, a link, a chord, a review, an extension — asks it.
 */

import type { AppModel } from "../../model/appModel.js";
import type { AgentId, WorkspaceId } from "../../model/domain.js";

/** The model's answers a page's route is read from. */
export type PageRouteModel = Pick<
	AppModel,
	"agent" | "orchestratorAgentId" | "pairedAgentIn" | "sideWorkspaceId"
>;

/** What the view selects (full) so the Workspace's pages are on screen. */
export type PageSelect =
	| { readonly kind: "agent"; readonly agentId: AgentId }
	| { readonly kind: "workspace"; readonly workspaceId: WorkspaceId };

/**
 * Where `workspaceId`'s pages are shown: nothing to select when they are on
 * screen already (beside its full Agent, or in its own view); else beside
 * `asker` — the Agent whose open or link it is — when that is the
 * Workspace's; else beside the Workspace's paired Agent (`pairedAgentIn`);
 * else in the Workspace's own view. The orchestrator is never beside: its
 * row has no right area.
 */
export function routePage(
	model: PageRouteModel,
	workspaceId: WorkspaceId,
	asker?: AgentId,
): PageSelect | undefined {
	if (model.sideWorkspaceId() === workspaceId) return undefined;
	const besides = (id: AgentId | undefined): id is AgentId =>
		id !== undefined &&
		id !== model.orchestratorAgentId &&
		model.agent(id)?.workspaceId === workspaceId;
	if (besides(asker)) return { kind: "agent", agentId: asker };
	const paired = model.pairedAgentIn(workspaceId);
	if (besides(paired)) return { kind: "agent", agentId: paired };
	return { kind: "workspace", workspaceId };
}
