/**
 * What a surface key resolves to, and when it resolves to a refusal.
 *
 * The interesting case is a Workspace that is closing. A terminal of its
 * layout still has a key, still has a PTY and still has a folder — right up
 * until it does not — so "does this surface exist" is the wrong question to
 * answer with. The resolver refuses it by name instead, which is what stops a close
 * from being reported as a broken tmux.
 */

import { describe, expect, it } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import type { AppModel } from "../../model/appModel.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { pageSurfaceKey, TerminalFailure } from "../../ipc/terminal.js";
import { createSurfaceResolver } from "./terminalWiring.js";
import { machineOfHost } from "../../model/machineId.js";

const WS = workspaceId("550e8400-e29b-41d4-a716-446655440000");
const AG = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const ROOT = "/projects/widget";
const PANE = "rpane0001";
/** A terminal of `workspace`'s layout, by its surface key. */
const terminalOf = (workspace: string) => pageSurfaceKey(workspace, PANE);

const mine = AgentProfile.create(
	agentProfileId("mine"),
	"Mine",
	"custom",
	"my-agent",
);

function modelWithWorkspace(): AppModel {
	const model = scratchModel();
	model.addWorkspace(
		new Workspace(WS, workspaceLocation({ kind: "local", path: ROOT })),
	);
	addRunningAgent(model, WS, AG, mine);
	return model;
}

function resolverFor(model: AppModel) {
	return createSurfaceResolver(() => model);
}

/** The refusal code a call produced, or nothing if it did not refuse. */
function refusalOf(run: () => unknown): string | undefined {
	try {
		run();
	} catch (error) {
		return error instanceof TerminalFailure ? error.code : "not-a-refusal";
	}
	return undefined;
}

describe("an open workspace", () => {
	it("resolves its terminal", () => {
		const resolve = resolverFor(modelWithWorkspace());
		expect(resolve(terminalOf(WS))).toMatchObject({
			kind: "page",
			workspaceId: WS,
			pageId: PANE,
		});
	});

	it("resolves its agent", () => {
		const resolve = resolverFor(modelWithWorkspace());
		expect(resolve(`agent:${AG}`)).toMatchObject({
			kind: "agent",
			agentId: AG,
		});
	});
});

describe("a workspace that is closing", () => {
	it("refuses its terminal by name, rather than reporting no such surface", () => {
		const model = modelWithWorkspace();
		model.beginWorkspaceClose(WS);
		expect(refusalOf(() => resolverFor(model)(terminalOf(WS)))).toBe(
			"workspace_closing",
		);
	});

	it("refuses the agents that are closing with it", () => {
		const model = modelWithWorkspace();
		model.beginWorkspaceClose(WS);
		expect(refusalOf(() => resolverFor(model)(`agent:${AG}`))).toBe(
			"workspace_closing",
		);
	});
});

describe("keys that name nothing", () => {
	it("has no surface for a workspace that is gone", () => {
		const resolve = resolverFor(scratchModel());
		expect(resolve(terminalOf(WS))).toBeUndefined();
	});

	it("has no surface for a key that is not an identity", () => {
		const resolve = resolverFor(modelWithWorkspace());
		expect(resolve(terminalOf("not-a-uuid"))).toBeUndefined();
		expect(resolve(pageSurfaceKey(WS, "not-a-page"))).toBeUndefined();
	});

	it("has no Global terminal, nor a Workspace's one terminal: a terminal is a page of a layout", () => {
		// Scratch is today's daily-folder Workspace, so its terminals are
		// pages of its layout like any other's; the old folderless key and
		// the one-terminal-per-Workspace key name nothing.
		const model = modelWithWorkspace();
		expect(resolverFor(model)("global-terminal")).toBeUndefined();
		expect(resolverFor(model)(`workspace-terminal:${WS}`)).toBeUndefined();
		expect(
			resolverFor(model)(terminalOf(model.scratchWorkspaceId)),
		).toMatchObject({
			kind: "page",
			workspaceId: model.scratchWorkspaceId,
		});
	});
});

describe("a workspace whose folder is on another machine", () => {
	function remoteModel(): AppModel {
		const model = scratchModel();
		model.addWorkspace(
			new Workspace(
				WS,
				workspaceLocation({
					kind: "ssh",
					host: "build.example.com",
					path: "/srv/api",
				}),
			),
		);
		addRunningAgent(model, WS, AG, mine);
		return model;
	}

	it("names that machine on its terminal target", () => {
		// The whole of what "the terminal runs where the folder is" now means:
		// the target says which machine, and the adapter that answers it is
		// that machine's PTY server. Two hosts' `/srv/api` are two machines,
		// and a target without the machine could not tell them apart.
		expect(resolverFor(remoteModel())(terminalOf(WS))).toMatchObject({
			kind: "page",
			machine: machineOfHost("build.example.com"),
			root: "/srv/api",
		});
	});

	it("names it on the Agent's target too", () => {
		expect(resolverFor(remoteModel())(`agent:${AG}`)).toMatchObject({
			kind: "agent",
			machine: machineOfHost("build.example.com"),
			agentId: AG,
		});
	});

	it("still refuses one that is closing, in the same words as a local one", () => {
		const model = remoteModel();
		model.beginWorkspaceClose(WS);
		expect(refusalOf(() => resolverFor(model)(terminalOf(WS)))).toBe(
			"workspace_closing",
		);
	});
});
