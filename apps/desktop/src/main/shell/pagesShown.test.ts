/**
 * What is shown in a Workspace (`pagesShown.ts`): a page a chord, a link or an
 * extension's key asked for that did not open is said, and 「再試行」 shows it
 * again; a page asked for with the keys has them, the Workspace in view.
 */

import { aPageId } from "../../model/ids.testKit.js";
import type { PageId } from "../../model/pageId.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserIntent } from "../../model/intents.js";
import type { LayoutTab, WorkspaceLayout } from "../../model/layoutShape.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import type { TreeLayout } from "../pane/treeLayout.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { PagesShown, type PagesShownPorts } from "./pagesShown.js";
import { fakeOf } from "../../model/fake.testKit.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function world() {
	const model = scratchModel();
	const workspace = localWorkspace("/dev/widget");
	model.addWorkspace(workspace);
	const noted: BoardNotice[] = [];
	const cameForward = vi.fn<() => void>();
	const dispatched: UserIntent[] = [];
	const show = vi.fn(() => Promise.resolve());
	const placed = vi.fn();
	const ports: Partial<PagesShownPorts> = {
		model: () => model,
		notices: noticesInto(noted, cameForward),
		keyboard: fakeOf<KeyboardPlace>("KeyboardPlace", {
			inSidebar: false,
			placeOnSurface: placed,
		}),
		extensions: fakeOf<EnabledExtensions>("EnabledExtensions", {
			pointToSettings: () => false,
			withPage: [],
		}),
		layout: () => fakeOf<TreeLayout>("TreeLayout", { show }),
		dispatch: (intent) => {
			dispatched.push(intent);
			return Promise.resolve({ kind: "updated", snapshot: model.snapshot() });
		},
	};
	const pages = new PagesShown(ports as PagesShownPorts);
	return {
		...{ pages, model, workspace, noted, cameForward },
		...{ dispatched, show, placed },
	};
}

/** The one 「再試行」 on `notice`, run. */
function retried(notice: BoardNotice | undefined): unknown {
	const actions = (notice?.actions ?? []).filter(
		(action) => action.label === "再試行",
	);
	expect(actions).toHaveLength(1);
	return actions[0]?.run();
}

beforeEach(() => {
	vi.restoreAllMocks();
});

describe("a page shown", () => {
	it("with the keys: the Workspace comes into view, and the keyboard goes there", async () => {
		const { pages, workspace, dispatched, show, placed } = world();
		await pages.pageInPane(workspace.id, "browser", "3", true);
		expect(show).toHaveBeenCalledWith(workspace.id, "browser", "3", {
			focus: true,
		});
		expect(dispatched).toEqual([
			{
				type: "select_context",
				context: { kind: "workspace", workspaceId: workspace.id },
				reason: "explicit",
			},
		]);
		expect(placed).toHaveBeenCalledTimes(1);
	});

	it("without them: nothing is selected and no keyboard moves", async () => {
		const { pages, workspace, dispatched, placed } = world();
		await pages.pageInPane(workspace.id, "browser", "3", false);
		expect(dispatched).toEqual([]);
		expect(placed).not.toHaveBeenCalled();
	});
});

describe("a page shown for now", () => {
	const pane = (id: PageId, of: "agent" | "group"): LayoutTab => ({
		root: { kind: "pane", id, of },
		focused: id,
	});
	const was: WorkspaceLayout = {
		tabs: [pane(aPageId("a"), "agent")],
		active: 0,
	};
	const shown: WorkspaceLayout = {
		tabs: [pane(aPageId("a"), "agent"), pane(aPageId("g"), "group")],
		active: 1,
	};

	function forNow(inSidebar: boolean) {
		const world_ = world();
		let layout = was;
		const putBack = vi.fn(() => Promise.resolve());
		const inTheSidebar = vi.fn();
		const pages = new PagesShown({
			model: () => world_.model,
			keyboard: fakeOf<KeyboardPlace>("KeyboardPlace", {
				inSidebar,
				placeOnSurface: world_.placed,
				placeInSidebar: inTheSidebar,
			}),
			layout: () =>
				fakeOf<TreeLayout>("TreeLayout", {
					settled: () => Promise.resolve(),
					current: () => layout,
					putBack,
				}),
			dispatch: (intent) => {
				world_.dispatched.push(intent);
				return Promise.resolve({
					kind: "updated",
					snapshot: world_.model.snapshot(),
				});
			},
		} as Partial<PagesShownPorts> as PagesShownPorts);
		vi.spyOn(pages, "showWorkspacePage").mockImplementation(() => {
			layout = shown;
			world_.model.selectContext({
				kind: "workspace",
				workspaceId: world_.workspace.id,
			});
			return Promise.resolve();
		});
		return {
			...world_,
			pages,
			putBack,
			inTheSidebar,
			setLayout: (next: WorkspaceLayout) => {
				layout = next;
			},
		};
	}

	it("is put back: the tree, the place and the keyboard where they were", async () => {
		const { pages, model, workspace, dispatched, placed, putBack } =
			forNow(false);
		const from = model.selection.context;
		const back = await pages.showWorkspacePageForNow(workspace.id, "group");
		await back();
		expect(putBack).toHaveBeenCalledWith(workspace.id, shown, was);
		expect(dispatched).toEqual([{ type: "select_context", context: from }]);
		expect(placed).toHaveBeenCalledOnce();
	});

	it("gives the keys back to the Sidebar when they were there", async () => {
		const { pages, workspace, placed, inTheSidebar } = forNow(true);
		const back = await pages.showWorkspacePageForNow(workspace.id, "group");
		await back();
		expect(inTheSidebar).toHaveBeenCalledOnce();
		expect(placed).not.toHaveBeenCalled();
	});

	it("leaves the person where they have gone since", async () => {
		const { pages, workspace, dispatched, placed, putBack, setLayout } =
			forNow(false);
		const back = await pages.showWorkspacePageForNow(workspace.id, "group");
		setLayout({ ...shown, active: 0 });
		await back();
		expect(putBack).toHaveBeenCalledOnce();
		expect(dispatched).toEqual([]);
		expect(placed).not.toHaveBeenCalled();
	});
});

describe("a page that did not open", () => {
	it("asked for by a chord is said in front of them, and shown again by 「再試行」", async () => {
		const { pages, workspace, noted, cameForward } = world();
		const shown = vi
			.spyOn(pages, "showWorkspacePage")
			.mockRejectedValueOnce(new Error("no such page"))
			.mockResolvedValue(undefined);
		pages.commandActs["show-workspace-page"]({
			kind: "show-workspace-page",
			workspaceId: workspace.id,
			page: "browser",
		});
		await settle();
		expect(cameForward).toHaveBeenCalledTimes(1);
		retried(noted[0]);
		await settle();
		expect(shown.mock.calls).toEqual([
			[workspace.id, "browser", { focus: true }],
			[workspace.id, "browser", { focus: true }],
		]);
		expect(noted).toHaveLength(1);
	});

	it("is the group chat on the Orchestrator's row: refused with where one is opened, and not to be tried again", async () => {
		const { pages, model, workspace, noted } = world();
		const row = localWorkspace("/dev/orchestrator");
		model.addWorkspace(row);
		vi.spyOn(model, "orchestratorWorkspaceId", "get").mockReturnValue(row.id);
		const inPane = vi.spyOn(pages, "pageInPane").mockResolvedValue();
		pages.commandActs["show-workspace-page"]({
			kind: "show-workspace-page",
			workspaceId: row.id,
			page: "group",
		});
		await settle();
		expect(inPane).not.toHaveBeenCalled();
		expect(noted).toEqual([
			expect.objectContaining({
				level: "info",
				summary: "ページの表示はできません。",
				detail: expect.stringMatching(
					/はグループに入れません。.*ワークスペースの行を右クリックして「グループを開く」/u,
				) as unknown,
				actions: [],
			}),
		]);
		pages.commandActs["show-workspace-page"]({
			kind: "show-workspace-page",
			workspaceId: workspace.id,
			page: "group",
		});
		await settle();
		expect(inPane).toHaveBeenCalledTimes(1);
		expect(noted).toHaveLength(1);
	});

	it("is an extension's: shown again by 「再試行」", async () => {
		const { pages, workspace, noted } = world();
		const shown = vi
			.spyOn(pages, "pageShown")
			.mockRejectedValueOnce(new Error("its frame did not load"))
			.mockResolvedValue(undefined);
		pages.showPage(workspace.id, "acme/charts");
		await settle();
		retried(noted[0]);
		await settle();
		expect(shown.mock.calls).toEqual([
			[workspace.id, "acme/charts"],
			[workspace.id, "acme/charts"],
		]);
		expect(noted).toHaveLength(1);
	});

	it("is a link the document let go of: opened again by 「再試行」", async () => {
		const { pages, noted } = world();
		const opened = vi
			.spyOn(pages, "openLink")
			.mockRejectedValueOnce(new Error("no browser"))
			.mockResolvedValue(undefined);
		await pages.linkLetGo("https://example.com/");
		await retried(noted[0]);
		expect(opened.mock.calls).toEqual([
			["https://example.com/", undefined],
			["https://example.com/", undefined],
		]);
		expect(noted).toHaveLength(1);
		expect(noted[0]).toMatchObject({
			summary: "https://example.com/ を開く処理に失敗しました。",
		});
	});

	it("is a link that is refused: by its address, and why, not to be tried again", async () => {
		const { pages, noted } = world();
		const url = `data:text/plain,${"a".repeat(5000)}`;
		await pages.linkLetGo(url);
		expect(noted).toEqual([
			expect.objectContaining({
				level: "info",
				summary: `${url.slice(0, 199)}… を開く処理はできません。`,
				detail: "data: の URL は開きません。",
				actions: [],
			}),
		]);
	});
});
