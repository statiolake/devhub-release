/**
 * A file a link or an extension names (`linkedFiles.ts`), over real folders:
 * one that is not there is refused, who may take it before the Editor does,
 * and which Workspace it goes to. What `cliOpens.ts` does with it from there
 * is `cliOpens.test.ts`'s.
 */

import { claude } from "../../model/agents.testKit.js";
import { aPageId } from "../../model/ids.testKit.js";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	agentId,
	type WorkspaceId,
	workspaceId as parseWorkspaceId,
} from "../../model/ids.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { errorWire, failureLine } from "../../model/failure.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import type { OpenDestination } from "../cli/route.js";
import type { PaneWhat } from "../pane/ports.js";
import { LinkedFiles, type LinkedFilesPorts } from "./linkedFiles.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400b1");
const LEAD = agentId("550e8400-e29b-41d4-a716-4466554400b2");

let root: string;
let app: string;
let other: string;
let file: string;
beforeEach(() => {
	root = realpathSync(makeScratchDir("linked-files"));
	app = join(root, "app");
	other = join(root, "other");
	mkdirSync(join(app, "src"), { recursive: true });
	mkdirSync(other);
	mkdirSync(join(root, "scratch"));
	file = join(app, "src", "main.ts");
	writeFileSync(file, "one\n");
});
afterEach(() => {
	removeScratchDir(root);
});

function world(ports: Partial<LinkedFilesPorts> = {}) {
	const model = scratchModel(join(root, "scratch"));
	const workspace = localWorkspace(app);
	const beside = localWorkspace(other);
	model.addWorkspace(workspace);
	model.addWorkspace(beside);
	const addAgent = (to: WorkspaceId, id: typeof AGENT) => {
		model.addAgent(to, id, claude);
	};
	addAgent(workspace.id, AGENT);
	const routed: {
		destination: OpenDestination;
		path: string;
		line: number | undefined;
		reason: string | undefined;
	}[] = [];
	const edited: { workspaceId: WorkspaceId; path: string; line?: number }[] =
		[];
	const pushed: { onto: string; what: PaneWhat }[] = [];
	const offered: {
		workspaceId: WorkspaceId;
		path: string;
		line: number | undefined;
	}[] = [];
	const shown: { workspaceId: WorkspaceId; focus: boolean }[] = [];
	const files = new LinkedFiles({
		model: () => model,
		layout: () => ({
			holder: async () => undefined,
			push: async (_workspaceId, onto, what) => {
				pushed.push({ onto, what });
				return aPageId("window");
			},
		}),
		cliOpens: {
			openRouted: async (
				destination,
				target,
				position,
				_wait,
				_from,
				reason,
			) => {
				routed.push({
					destination,
					path: target.path,
					line: position?.line,
					reason,
				});
				return "";
			},
			handToEditor: (one, target, position) => {
				edited.push({
					workspaceId: one.id,
					path: target.path,
					...(position === undefined ? {} : { line: position.line }),
				});
			},
		},
		machineOfAgent: (id) => {
			const one = model.workspaceForAgent(id);
			return one && one.machine;
		},
		isOrchestratorAgent: (id) => id === LEAD,
		orchestrator: () => ({
			orchestratorAgentId: undefined,
			leaderTurns: { isFork: () => false },
		}),
		offerFile: async (workspaceId, path, line) => {
			offered.push({ workspaceId, path, line });
			return false;
		},
		showWorkspacePage: async (workspaceId, _page, { focus }) => {
			shown.push({ workspaceId, focus });
		},
		...ports,
	});
	return {
		model,
		workspace,
		beside,
		addAgent,
		files,
		routed,
		edited,
		pushed,
		offered,
		shown,
	};
}

/** What a refusal says to the person. */
/** What the person is told of it. */
const said = async (asked: Promise<unknown>): Promise<string> =>
	asked.then(
		() => "opened",
		(error: unknown) => failureLine(errorWire(error)),
	);

describe("a file link of a conversation", () => {
	it("opens beside the Agent in its own Workspace, once no extension took it", async () => {
		const { files, workspace, routed, offered } = world();
		await files.openFromConversation(AGENT, file, { line: 3, column: 1 });
		expect(offered).toEqual([
			{ workspaceId: workspace.id, path: file, line: 3 },
		]);
		expect(routed).toEqual([
			{
				destination: {
					kind: "workspace",
					workspace: expect.objectContaining({ id: workspace.id }) as unknown,
					reason: "origin-agent",
					agentId: AGENT,
				},
				path: file,
				line: 3,
				reason: undefined,
			},
		]);
	});

	it("goes nowhere else when an extension took it", async () => {
		const { files, routed } = world({ offerFile: async () => true });
		await files.openFromConversation(AGENT, file, undefined);
		expect(routed).toEqual([]);
	});

	it("opens in the Workspace that holds the file, and offers it to no extension", async () => {
		const { files, beside, routed, offered } = world();
		const there = join(other, "note.md");
		writeFileSync(there, "");
		await files.openFromConversation(AGENT, there, undefined);
		expect(offered).toEqual([]);
		expect(routed).toMatchObject([
			{
				destination: {
					workspace: { id: beside.id },
					reason: "containing",
				},
			},
		]);
	});

	it("is not offered when the Orchestrator's Agent wrote it", async () => {
		const { files, workspace, addAgent, routed, offered } = world();
		addAgent(workspace.id, LEAD);
		await files.openFromConversation(LEAD, file, undefined);
		expect(offered).toEqual([]);
		expect(routed).toHaveLength(1);
	});

	it("glanced at is a window over the Agent's own pane, and an ordinary open without one", async () => {
		const over = world({
			layout: () => ({
				holder: async () => aPageId("pane-1"),
				push: async (_workspaceId, onto, what) => {
					over.pushed.push({ onto, what });
					return aPageId("window");
				},
			}),
		});
		await over.files.openFromConversation(
			AGENT,
			file,
			{ line: 2, column: 4 },
			true,
		);
		expect(over.pushed).toEqual([
			{
				onto: "pane-1",
				what: {
					kind: "new",
					of: "editor",
					editor: { file: { path: file, line: 2, column: 4 } },
				},
			},
		]);
		expect(over.routed).toEqual([]);

		const without = world();
		await without.files.openFromConversation(AGENT, file, undefined, true);
		expect(without.pushed).toEqual([]);
		expect(without.routed).toHaveLength(1);
	});

	it("is refused for a file that has gone, a folder, and an Agent no longer open", async () => {
		const { files, routed } = world();
		const gone = join(app, "src", "gone.ts");
		expect(
			await said(files.openFromConversation(AGENT, gone, undefined)),
		).toContain(`ファイルが見つかりません: ${gone}`);
		expect(
			await said(files.openFromConversation(AGENT, app, undefined)),
		).toContain("フォルダです");
		expect(
			await said(files.openFromConversation(LEAD, file, undefined)),
		).toContain("もう開いていません");
		expect(routed).toEqual([]);
	});
});

describe("a `devhub:file` link", () => {
	it("opens in the Workspace it names, as an explicit move", async () => {
		const { files, workspace, routed } = world();
		await files.openLinkedFile(workspace.id, file, undefined);
		expect(routed).toMatchObject([
			{
				destination: {
					workspace: { id: workspace.id },
					reason: "containing",
				},
				reason: "explicit",
			},
		]);
	});

	it("is offered to an extension only beside one of the Workspace's Agents", async () => {
		const { files, model, workspace, beside, offered } = world();
		model.selectContext({ kind: "workspace", workspaceId: beside.id });
		await files.openLinkedFile(workspace.id, file, undefined);
		expect(offered).toEqual([]);
		model.selectContext({ kind: "agent", agentId: AGENT });
		await files.openLinkedFile(workspace.id, file, undefined);
		expect(offered).toHaveLength(1);
	});

	it("opens no file outside the Workspace it names, and none of a Workspace not open", async () => {
		const { files, beside, routed } = world();
		expect(await said(files.openLinkedFile(beside.id, file, undefined))).toBe(
			`${file} はワークスペースのフォルダ ${beside.root} の中にありません。`,
		);
		expect(
			await said(
				files.openLinkedFile(
					parseWorkspaceId("550e8400-e29b-41d4-a716-4466554400ff"),
					file,
					undefined,
				),
			),
		).toContain("もう開いていません");
		expect(routed).toEqual([]);
	});
});

describe("a file an extension opens", () => {
	it("is given to the Workspace's Editor, whose page comes forward only when asked", async () => {
		const { files, workspace, edited, shown } = world();
		const at = { line: 7, column: 1 };
		await files.openForExtension(workspace.id, file, at, false);
		expect(shown).toEqual([]);
		expect(edited).toEqual([
			{ workspaceId: workspace.id, path: file, line: 7 },
		]);
		await files.openForExtension(workspace.id, file, at, true);
		expect(shown).toEqual([{ workspaceId: workspace.id, focus: true }]);
	});

	it("is refused for a folder, as a link's is, and nothing comes forward", async () => {
		const { files, workspace, edited, shown } = world();
		expect(
			await said(files.openForExtension(workspace.id, app, undefined, true)),
		).toContain("フォルダです");
		expect(edited).toEqual([]);
		expect(shown).toEqual([]);
	});
});

describe("where a relative path of a conversation is looked for", () => {
	it("is its Workspace's folder", () => {
		expect(world().files.conversationFolders(AGENT)).toEqual([app]);
	});

	it("for the Orchestrator's Agent, the folders of the Agents it manages too", () => {
		const { files, model, beside, addAgent } = world({
			orchestrator: () => ({
				orchestratorAgentId: AGENT,
				leaderTurns: { isFork: () => false },
			}),
		});
		addAgent(beside.id, LEAD);
		expect(files.conversationFolders(AGENT)).toEqual([app]);
		model.setAgentManaged(LEAD, true);
		expect(files.conversationFolders(AGENT)).toEqual([app, other]);
	});
});
