/**
 * Which workbench an `open` lands in.
 *
 * The rule is `docs/devhub-cli.md`'s, "Which Workspace a path opens in".
 *
 * The machine is half of it and no refinement. A path is a path on one computer:
 * `/srv/app` on this Mac and `/srv/app` on a host are two folders, and a matcher
 * handed both roots answers one of them with the other's Workspace: a window
 * showing somebody's server being sent a file off this disk, and nothing about it
 * looks wrong from either end.
 *
 * Everything here is pure: canonical paths in, a destination out.
 */

import { InvariantViolation } from "../../model/invariant.js";
import { type AgentId, type WorkspaceId } from "../../model/ids.js";
import { type MachineId } from "../../model/machineId.js";
import type { Workspace } from "../../model/workspace.js";
import { workspaceRootFor, type CanonicalPath } from "./resolve.js";
import { parsePaneOrigin } from "../../model/paneOrigin.js";
import { Refusal } from "../../model/refusal.js";

/**
 * Which clause answered. The sentence the CLI prints says it: a misrouted open
 * is only visible if the answer says *why* it went where it went, in the
 * terminal that asked.
 */
export type OpenReason =
	/** The pane's own Workspace, which is open. */
	| "origin"
	/**
	 * As `origin`, from the pane of an Agent that is running: the file goes into
	 * its Workspace's editor **beside that Agent**, because the thing that asked
	 * for it is the thing the person is looking at, and an editor that covers it
	 * has taken away the half of the screen the request came from.
	 */
	| "origin-agent"
	/** From a pane of another Workspace than the one on screen. */
	| "active"
	/** No origin, or a stale one. */
	| "containing"
	/** As `containing`, and no open Workspace on that machine contains the path. */
	| "no-containing-workspace";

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
			/** Running, and in `workspace`. */
			readonly agentId: AgentId;
	  }
	| {
			readonly kind: "scratch";
			readonly reason: "no-containing-workspace";
	  };

/**
 * The Agent whose pane an open was asked from: the command was the Agent's own
 * act, not the person's, and takes nothing of the person's keyboard.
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
		// A pane DevHub owns is typed in by someone looking at DevHub, and what they
		// are looking at is the active Workspace, even when the pane is another
		// Workspace's running in the background.
		const active = workspaces.find(
			(workspace) =>
				workspace.id === activeWorkspaceId && workspace.machine === machine,
		);
		if (active && active.id !== asked.workspaceId) {
			return { kind: "workspace", workspace: active, reason: "active" };
		}
		// A tmux session outlives the window it was made for by design, so a pane can
		// name a Workspace that was closed an hour ago. The person asked to open a
		// file and there is still a right answer to that, so it falls through rather
		// than fails.
		const window = workspaces.find(
			(workspace) =>
				workspace.id === asked.workspaceId &&
				// An origin whose machine disagrees with the Workspace's is not this
				// Workspace's pane, whatever the id says.
				workspace.machine === asked.machine,
		);
		if (window) {
			// An origin is a fact about the moment the session was made, and the Agent
			// in it can be gone; the window is still right then.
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
 * A terminal's `devhub <file>` is a command typed *in* a window, and the window
 * it was typed in is the answer. A link in a conversation is the Agent pointing
 * at a file, and the editor that already has that file's folder open is where
 * the person reads it, so:
 *
 * > A link opens in the Workspace on the Agent's machine whose root contains
 * > the file; if none does, in the Agent's own Workspace.
 *
 * Never Scratch: the Agent's Workspace is always open while its conversation is
 * on screen, and it is where the file was talked about.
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
	if (!workspace) {
		throw new InvariantViolation(
			`no workspace is rooted at ${root} on ${machine}`,
		);
	}
	return workspace;
}
