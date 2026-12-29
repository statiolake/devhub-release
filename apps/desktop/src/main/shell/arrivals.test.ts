/**
 * When the person is said to have gone to a Workspace, which brings a sign-in
 * standing on its machine back (`MachineReach.wentTo`) and has what its row
 * says read again (`RepositoryStatusWatcher.looked`).
 */

import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { claude, addRunningAgent } from "../../model/agents.testKit.js";
import { agentId, workspaceId } from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import type { NavigationContext } from "../../model/navigationContext.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { Arrivals } from "./arrivals.js";

const SSH = new Workspace(
	workspaceId(randomUUID()),
	workspaceLocation({ kind: "ssh", host: "devbox", path: "/srv/api" }),
);
const LOCAL = localWorkspace("/dev/project");
const ON_SSH = agentId(randomUUID());
const ON_LOCAL = agentId(randomUUID());

/** Arrivals over a model with both Workspaces and an Agent in each: where it said the person went, and the Workspaces looked at. */
function selected() {
	const model = scratchModel();
	for (const [workspace, agent] of [
		[SSH, ON_SSH],
		[LOCAL, ON_LOCAL],
	] as const) {
		const one = new Workspace(workspace.id, workspace.location);
		model.addWorkspace(one);
		addRunningAgent(model, one.id, agent, claude);
	}
	model.selectContext({ kind: "orchestrator" });
	const wentTo = vi.fn();
	const looked = vi.fn(() => Promise.resolve());
	const arrivals = new Arrivals({
		model: () => model,
		machines: () => ({ wentTo }),
		repositories: () => ({ looked }),
	});
	const select = (context: NavigationContext) => {
		model.selectContext(context);
		arrivals.follow();
	};
	return { arrivals, select, wentTo, looked };
}

describe("going to a machine whose sign-in stands", () => {
	it("is going to its Workspace, chosen by the Workspace or by one of its Agents", () => {
		const { select, wentTo, looked } = selected();
		select({ kind: "agent", agentId: ON_SSH });
		expect(wentTo).toHaveBeenLastCalledWith(SSH.location);
		expect(looked).toHaveBeenLastCalledWith(SSH.id);
		select({ kind: "workspace", workspaceId: LOCAL.id });
		expect(wentTo).toHaveBeenLastCalledWith(LOCAL.location);
		expect(looked).toHaveBeenLastCalledWith(LOCAL.id);
		// From a Workspace to one of its own Agents is a move, and a going there.
		select({ kind: "agent", agentId: ON_LOCAL });
		expect(wentTo).toHaveBeenCalledTimes(3);
	});

	it("is a move, not every projection that says the same selection", () => {
		const { select, wentTo, looked } = selected();
		select({ kind: "agent", agentId: ON_SSH });
		select({ kind: "agent", agentId: ON_SSH });
		expect(wentTo).toHaveBeenCalledTimes(1);
		select({ kind: "orchestrator" });
		expect(wentTo).toHaveBeenCalledTimes(1);
		expect(looked).toHaveBeenCalledTimes(1);
	});

	it("is going there again when it is chosen where it already was", () => {
		const { arrivals, select, wentTo, looked } = selected();
		select({ kind: "agent", agentId: ON_SSH });
		arrivals.chosen();
		expect(wentTo).toHaveBeenCalledTimes(2);
		expect(looked).toHaveBeenCalledTimes(2);
	});
});
