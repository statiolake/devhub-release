/**
 * The Workspaces as an extension has them (`extensionWorkspaces.ts`): which
 * it is told of, and which Agent stands beside its pages.
 */

import { THIS_MACHINE } from "../../model/machineId.js";
import { aWorkspaceId, aPageId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { claude, addRunningAgent } from "../../model/agents.testKit.js";
import { agentId } from "../../model/ids.js";
import type { AppModel } from "../../model/appModel.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import {
	ExtensionWorkspaces,
	type ExtensionWorkspacesPorts,
} from "./extensionWorkspaces.js";
import { fakeOf } from "../../model/fake.testKit.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400b1");
const workspacesOf = (
	model: AppModel,
	given: Partial<ExtensionWorkspacesPorts> = {},
) =>
	new ExtensionWorkspaces({
		model: () => model,
		labels: () => new Map(),
		memberWords: () => ({ extensionRecipient: () => undefined }),
		pagesShown: { openTerminalTab: () => Promise.resolve(aPageId("%1")) },
		...given,
	});

const SCRATCH = aWorkspaceId("0f6b1c52-7a3d-4e18-9c40-5d2e8f7a6b31");
const ORCHESTRATOR = "6e2d9a04-1b5c-4f73-8a26-c3f0e4d7b985";

describe("the Workspaces an extension is told of", () => {
	it("are every open one, Scratch and the Orchestrator's included: a page opened in Scratch can ask about its Workspace", () => {
		const workspace = (id: string, closing = false) => ({
			id,
			machine: THIS_MACHINE,
			location: { kind: "local", path: `/work/${id}` },
			close: { kind: closing ? "running" : "idle" },
		});
		const told = workspacesOf(
			fakeOf<AppModel>("AppModel", {
				scratchWorkspaceId: SCRATCH,
				orchestratorWorkspaceId: ORCHESTRATOR,
				workspaces: [
					workspace(SCRATCH),
					workspace(ORCHESTRATOR),
					workspace("alpha"),
					workspace("leaving", true),
				],
			}),
			{ labels: () => new Map([[SCRATCH, "Scratch"]]) },
		);
		expect(told.open().map((one) => [one.id, one.label])).toEqual([
			[SCRATCH, "Scratch"],
			[ORCHESTRATOR, ORCHESTRATOR],
			["alpha", "alpha"],
		]);
	});

	it("are given their container, by what survives a rebuild", () => {
		const ref = { by: "compose", project: "app", service: "api" } as const;
		const told = workspacesOf(
			fakeOf<AppModel>("AppModel", {
				workspaces: [
					{
						id: "alpha",
						machine: THIS_MACHINE,
						location: { kind: "local", path: "/work/alpha" },
						close: { kind: "idle" },
						container: { ref, startedId: "0123" },
					},
				],
			}),
		);
		expect(told.open()).toEqual([
			{
				id: "alpha",
				label: "alpha",
				folder: "/work/alpha",
				machine: { kind: "local" },
				container: ref,
			},
		]);
	});

	it("are refused their machine once closed", async () => {
		await expect(
			workspacesOf(scratchModel()).places(
				aWorkspaceId("550e8400-e29b-41d4-a716-446655440099"),
			),
		).rejects.toThrow("もう開いていません");
	});
});

describe("the Agent beside a Workspace's pages", () => {
	function world() {
		const model = scratchModel();
		const workspace = localWorkspace("/home/user/app");
		model.addWorkspace(workspace);
		addRunningAgent(model, workspace.id, AGENT, claude);
		return { model, workspace, name: model.agentLabel(AGENT) };
	}

	it("is the one there, by the name it is shown by", () => {
		const { model, workspace, name } = world();
		expect(workspacesOf(model).agentBeside(workspace.id)).toEqual({
			id: AGENT,
			name,
		});
	});

	it("is a task's by its member's name when that one is not open here", () => {
		const { model, workspace } = world();
		const told = workspacesOf(model, {
			memberWords: () =>
				fakeOf<ReturnType<ExtensionWorkspacesPorts["memberWords"]>>(
					"MemberWords",
					{
						extensionRecipient: () => ({ name: "API fix" }),
					},
				),
		});
		expect(told.agentBeside(workspace.id)).toEqual({
			id: AGENT,
			name: "API fix",
		});
	});
});

describe("a program an extension runs in the terminal", () => {
	it("is refused in a container that is no longer attached, never run on the machine", async () => {
		const opened: unknown[] = [];
		const workspaces = workspacesOf(
			fakeOf<AppModel>("AppModel", {
				workspace: () => ({
					id: SCRATCH,
					location: { kind: "local", path: "/work/alpha" },
					container: undefined,
				}),
			}),
			{
				pagesShown: {
					openTerminalTab: (...args: unknown[]) => {
						opened.push(args);
						return Promise.resolve(aPageId("%1"));
					},
				},
			},
		);
		await expect(
			workspaces.runTerminal(SCRATCH, ["marker"], { in: "container" }),
		).rejects.toThrow(/no container any more/u);
		expect(opened).toEqual([]);
	});
});
