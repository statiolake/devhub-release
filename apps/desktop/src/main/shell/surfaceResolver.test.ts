/**
 * A terminal of a closing Workspace's layout still has a key, a PTY and a
 * folder, right up until it does not. Refusing it by name keeps a close from
 * being reported as a broken tmux.
 */

import { openPage } from "../../model/workspacePages.js";
import {
	anAgentId,
	aWorkspaceId,
	aNumberedPageId,
	aPageId,
	aPtyId,
} from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { mine, addRunningAgent } from "../../model/agents.testKit.js";
import type { AppModel } from "../../model/appModel.js";
import {
	scratchModel,
	localWorkspace,
} from "../../model/workspaces.testKit.js";
import { type WorkspaceId, type PageId } from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { pageSurfaceKey, TerminalFailure } from "../../ipc/terminal.js";
import { createSurfaceResolver } from "./terminalWiring.js";
import { machineOfHost } from "../../model/machineId.js";

const WS = aWorkspaceId("550e8400-e29b-41d4-a716-446655440000");
const AG = anAgentId("550e8400-e29b-41d4-a716-4466554400a0");
const ROOT = "/projects/widget";
const PAGE = aNumberedPageId(1);
const TERMINAL = pageSurfaceKey(PAGE);

/** `page` is a terminal of the Workspace. */
function layTerminal(
	model: AppModel,
	workspaceId: WorkspaceId,
	pageId: PageId,
): void {
	model.setPages(
		workspaceId,
		openPage(
			model.pages(workspaceId),
			{ id: pageId, content: { kind: "terminal", ptyId: aPtyId("pty1") } },
			{ kind: "tab", focus: true },
		).now,
	);
}

function modelWithWorkspace(): AppModel {
	const model = scratchModel();
	model.addWorkspace(localWorkspace(ROOT, WS));
	addRunningAgent(model, WS, AG, mine);
	layTerminal(model, WS, PAGE);
	return model;
}

function resolverFor(model: AppModel) {
	return createSurfaceResolver(() => model);
}

/** The refusal's code; `undefined`: it did not refuse. */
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
		expect(resolve(TERMINAL)).toMatchObject({
			kind: "page",
			workspaceId: WS,
			page: { id: PAGE },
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
		expect(refusalOf(() => resolverFor(model)(TERMINAL))).toBe(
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
		expect(resolve(TERMINAL)).toBeUndefined();
	});

	it("has no surface for a key that is not an identity", () => {
		const resolve = resolverFor(modelWithWorkspace());
		expect(resolve(pageSurfaceKey(aPageId("not-a-uuid")))).toBeUndefined();
		expect(resolve(pageSurfaceKey(aNumberedPageId(9)))).toBeUndefined();
	});

	it("has no Global terminal, nor a Workspace's one terminal: a terminal is a page of a layout", () => {
		const model = modelWithWorkspace();
		const inScratch = aNumberedPageId(2);
		layTerminal(model, model.scratchWorkspaceId, inScratch);
		expect(resolverFor(model)("global-terminal")).toBeUndefined();
		expect(resolverFor(model)(`workspace-terminal:${WS}`)).toBeUndefined();
		expect(resolverFor(model)(pageSurfaceKey(inScratch))).toMatchObject({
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
		layTerminal(model, WS, PAGE);
		return model;
	}

	it("names that machine on its terminal target", () => {
		// Two hosts' `/srv/api` are two machines.
		expect(resolverFor(remoteModel())(TERMINAL)).toMatchObject({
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
		expect(refusalOf(() => resolverFor(model)(TERMINAL))).toBe(
			"workspace_closing",
		);
	});
});
