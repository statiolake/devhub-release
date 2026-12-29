/**
 * Which workbench an `open` lands in. One rule, and this is the only place it
 * is written.
 *
 * DevHub deliberately does not do what `code` does. `code <file>` opens the
 * file in the *last focused window*, so the same command lands somewhere
 * different depending on where you happened to click a minute ago. DevHub
 * answers from facts the request carries:
 *
 * > An open from a pane DevHub owns lands in the Workspace on screen (the
 * > active one; its own pane's rules apply when that is the pane's Workspace).
 * > An open from outside DevHub, or whose origin is stale, lands as follows:
 * > An open lands in the workbench the request came from. If the request did
 * > not say, it lands in the Workspace **on the machine the path is on** whose
 * > root contains it; if none does, in Scratch.
 *
 * An origin says which *pane* as well as which window, and when that pane is
 * an Agent's the first clause says one thing more: the file is shown **beside
 * that Agent**, in the split the person would have made by hand. That is not a
 * second rule about where an open lands — it lands in the same window either
 * way — it is the arrangement the window is put into, and it is here because
 * the fact it is read from is the origin and nothing else knows it.
 *
 * The first clause is not "the last window you clicked" coming back. It is the
 * thing `code` from an integrated terminal actually does: the window is
 * *carried* by the terminal, because the window is what made the terminal.
 * DevHub carries it on the tmux session (`DEVHUB_ORIGIN`, see
 * `../terminal/tmux.ts`), so a `devhub` run from a pane says which workbench
 * is asking and a `devhub` run from a login shell says nothing — which is the
 * honest unknown, and the second clause is what answers for it.
 *
 * The machine is half the second clause and not a refinement of it. A path is a path on
 * one computer: `/srv/app` on this Mac and `/srv/app` on a host are two
 * folders, and a matcher handed both roots answers one of them with the
 * other's Workspace. That is not a near miss — it is a window showing
 * somebody's server being sent a file off this disk, and nothing about it
 * looks wrong from either end.
 *
 * It is here rather than inside `AppController` because a rule that decides
 * where every open goes has to be something a test can ask, and a rule buried
 * in five thousand lines of window and coordinator wiring is a rule that is
 * only ever exercised by running the app. Everything here is pure: canonical
 * paths in, a destination out.
 */

import { InvariantViolation } from "../../model/invariant.js";
import { type AgentId, type WorkspaceId } from "../../model/ids.js";
import { type MachineId } from "../../model/machineId.js";
import type { Workspace } from "../../model/workspace.js";
import { workspaceRootFor, type CanonicalPath } from "./resolve.js";
import { parsePaneOrigin } from "../../model/paneOrigin.js";
import { Refusal } from "../../model/refusal.js";

/**
 * Which of the three clauses answered.
 *
 * Carried out of the rule rather than reconstructed by the caller, because the
 * sentence the CLI prints has to say which one happened: a misrouted open is
 * only visible if the answer says *why* it went where it went, in the terminal
 * that asked.
 */
export type OpenReason =
	/** The request said which workbench it came from, and that window is open. */
	| "origin"
	/**
	 * The request came from an Agent's own pane, and that Agent is running.
	 *
	 * The same window as `origin` — an Agent belongs to a Workspace — with one
	 * thing more said about how it is shown: the file goes into that
	 * Workspace's editor **beside that Agent**, because the thing that asked
	 * for it is the thing the person is looking at, and an editor that covers
	 * it has taken away the half of the screen the request came from.
	 */
	| "origin-agent"
	/**
	 * The request came from a pane DevHub owns, in a Workspace other than the
	 * one on screen: the open lands in the Workspace the person is looking at.
	 */
	| "active"
	/** No origin, or a stale one; this Workspace's root contains the path. */
	| "containing"
	/** No origin, and no open Workspace on that machine contains the path. */
	| "no-containing-workspace";

/** Where an open goes, and — for the sentence the CLI prints — why. */
export type OpenDestination =
	| {
			readonly kind: "workspace";
			readonly workspace: Workspace;
			readonly reason: Exclude<
				OpenReason,
				"origin-agent" | "no-containing-workspace"
			>;
	  }
	| {
			readonly kind: "workspace";
			readonly workspace: Workspace;
			readonly reason: "origin-agent";
			/** The Agent the editor is put beside. Running, and in `workspace`. */
			readonly agentId: AgentId;
	  }
	| {
			readonly kind: "scratch";
			readonly reason: "no-containing-workspace";
	  };

/**
 * The Agent whose pane an open was asked from (`origin`'s Agent field), if
 * any: the command was the Agent's own act, not the person's, and takes
 * nothing of the person's keyboard.
 */
export function askingAgent(origin: string | undefined): AgentId | undefined {
	return parsePaneOrigin(origin)?.agentId;
}

export function routeOpen(
	path: CanonicalPath,
	machine: MachineId,
	workspaces: readonly Workspace[],
	origin?: string,
	activeWorkspaceId?: WorkspaceId,
): OpenDestination {
	const asked = parsePaneOrigin(origin);
	if (asked) {
		// A pane DevHub owns is typed in by someone looking at DevHub, and
		// what they are looking at is the active Workspace: an open from any
		// of its panes lands there, even from a pane of another Workspace
		// running in the background. When the active one is the pane's own,
		// the rules below answer as before (including beside the Agent). The
		// machine still has to match, because a path is a path on one
		// computer.
		const active = workspaces.find(
			(workspace) =>
				workspace.id === activeWorkspaceId && workspace.machine === machine,
		);
		if (active && active.id !== asked.workspaceId) {
			return { kind: "workspace", workspace: active, reason: "active" };
		}
		// "Still open" is the whole of why this is a lookup and not a trust.
		// A tmux session outlives the window it was made for by design, so a
		// pane can name a Workspace that was closed an hour ago — and a
		// Workspace that is not open is not a window. The answer then has to
		// fall through to the rule below rather than fail, because the person
		// asked to open a file and there is still a right answer to that.
		const window = workspaces.find(
			(workspace) =>
				workspace.id === asked.workspaceId &&
				// The machine is checked too. An origin whose machine disagrees
				// with the Workspace's is not this Workspace's pane, whatever
				// the id says, and routing by half a match is how one fact
				// quietly becomes two.
				workspace.machine === asked.machine,
		);
		if (window) {
			// An Agent's pane asks for one thing more than its Workspace's
			// terminal does, and it asks for it by being an Agent's pane: the
			// file beside the Agent rather than over it. Checked against the
			// Agents that are running for the same reason the window is — an
			// origin is a fact about the moment the session was made, and the
			// Agent in it can be gone. A stale Agent leaves an open that is
			// still right about the window, so it falls through to `origin`
			// rather than to the containing rule.
			if (
				asked.agentId !== undefined &&
				window.agents.some((agent) => agent.id === asked.agentId)
			) {
				return {
					kind: "workspace",
					workspace: window,
					reason: "origin-agent",
					agentId: asked.agentId,
				};
			}
			return { kind: "workspace", workspace: window, reason: "origin" };
		}
	}

	const workspace = containingWorkspace(path, machine, workspaces);
	return workspace === undefined
		? { kind: "scratch", reason: "no-containing-workspace" }
		: { kind: "workspace", workspace, reason: "containing" };
}

/**
 * Where a file link in a GUI Agent's conversation opens.
 *
 * The same two facts as `routeOpen`, weighed the other way round, because
 * the question is a different one. A terminal's `devhub <file>` is a command
 * typed *in* a window, and the window it was typed in is the answer. A link
 * in a conversation is the Agent pointing at a file, and the editor that
 * already has that file's folder open is where the person reads it — so:
 *
 * > A link opens in the Workspace on the Agent's machine whose root contains
 * > the file; if none does, in the Agent's own Workspace.
 *
 * Never Scratch: the Agent's Workspace is always open while its conversation
 * is on screen, and it is where the file was talked about. When the answer is
 * the Agent's own Workspace the editor is shown beside the Agent
 * (`origin-agent`), because the conversation is what the person is looking
 * at; another Workspace is shown as a plain open is.
 */
export function routeAgentOpen(
	path: CanonicalPath,
	machine: MachineId,
	workspaces: readonly Workspace[],
	agent: { readonly workspaceId: WorkspaceId; readonly agentId: AgentId },
): OpenDestination {
	const containing = containingWorkspace(path, machine, workspaces);
	const workspace =
		containing ?? workspaces.find((each) => each.id === agent.workspaceId);
	if (!workspace) {
		throw new Refusal(
			`the Agent ${agent.agentId}'s Workspace ${agent.workspaceId} is not open`,
			"このエージェントのワークスペースは閉じているため、ファイルを開いていません。ワークスペースを開き直してから、もう一度開いてください。",
		);
	}
	return workspace.id === agent.workspaceId &&
		workspace.agents.some((one) => one.id === agent.agentId)
		? {
				kind: "workspace",
				workspace,
				reason: "origin-agent",
				agentId: agent.agentId,
			}
		: { kind: "workspace", workspace, reason: "containing" };
}

/** The open Workspace on `machine` whose root is `path`'s nearest ancestor. */
function containingWorkspace(
	path: CanonicalPath,
	machine: MachineId,
	workspaces: readonly Workspace[],
): Workspace | undefined {
	const onMachine = workspaces.filter(
		(workspace) => workspace.machine === machine,
	);
	const root = workspaceRootFor(
		path,
		onMachine.map((workspace) => workspace.root),
	);
	if (root === undefined) return undefined;
	const workspace = onMachine.find((candidate) => candidate.root === root);
	// `workspaceRootFor` answers with one of the roots it was given, so the
	// find cannot miss. If it ever did, the list it was given and the list it
	// answered from would have to be different lists — and continuing from
	// there would be routing an open by a rule nobody wrote.
	if (!workspace) {
		throw new InvariantViolation(
			`no workspace is rooted at ${root} on ${machine}`,
		);
	}
	return workspace;
}
