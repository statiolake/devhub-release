/** What a declared notice becomes is `pageNoticeRelay.test.ts`'s. */

import { paneHolding } from "../../model/layoutShape.js";
import { pageOfAgent } from "../../model/workspacePages.js";
import { hushed } from "../../model/console.testKit.js";
import { aPageNoticeSaidWire } from "../../ipc/pageNotices.testKit.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { NOTICE_CALLS } from "../../ipc/notices.js";
import {
	PAGE_NOTICE_CALLS,
	type PageNoticeSaidWire,
} from "../../ipc/pageNotices.js";
import { claude, addRunningAgent } from "../../model/agents.testKit.js";
import { type WorkspaceId, type PageId } from "../../model/ids.js";
import {
	localWorkspace,
	scratchModel,
	wireOf,
} from "../../model/workspaces.testKit.js";
import { SHOW_PAGE_LABEL } from "./pageNoticeRelay.js";
import type { PageNoticesPorts } from "./pageNotices.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto, quietNotices } from "./notices.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { heardIpc } from "../pageIpc.testKit.js";

class Contents extends EventEmitter {
	readonly id = 7;
	readonly sent: unknown[][] = [];
	readonly isDestroyed = () => false;
	readonly send = (...given: unknown[]) => this.sent.push(given);
}
let contents = new Contents();
vi.mock("./shellWindow.js", () => ({ shellDocument: () => contents }));

const { answerNoticeCalls, PageNotices } = await import("./pageNotices.js");

const AGENT = anAgentId("3f2a9c1e-7b4d-4e2a-9c1e-7b4d4e2a9c1e");
function world(notices = quietNotices()) {
	contents = new Contents();
	const model = scratchModel();
	const workspace = localWorkspace("/home/user/app");
	model.addWorkspace(workspace);
	addRunningAgent(model, workspace.id, AGENT, claude);
	const shown = pageOfAgent(model.pages(workspace.id), AGENT)!;
	const pane = paneHolding(model.layout(workspace.id), shown.id)!;
	const focused: string[] = [];
	const dispatched: unknown[] = [];
	const pages = new PageNotices({
		model: () => model,
		snapshot: () => wireOf(model),
		notices,
		inView: () => false,
		layout: () =>
			fakeOf<ReturnType<PageNoticesPorts["layout"]>>("TreeLayout", {
				pages: (workspaceId) => model.pages(workspaceId),
				focus: async (_workspace: string, pane: string) => {
					focused.push(pane);
				},
			}),
		keysTo: async (id) => void dispatched.push(id),
		bringToFront: () => undefined,
	});
	const heard = heardIpc();
	pages.answer(heard.ipc);
	answerNoticeCalls(heard.ipc, notices.board, () => ({ hideAfterSeconds: 8 }));
	const tell = (
		said: readonly PageNoticeSaidWire[],
		from: unknown = contents,
	) => heard.tell(from, PAGE_NOTICE_CALLS.tellPageNotices, said);
	return {
		said: said(workspace.id, shown.id),
		pane,
		pages,
		notices,
		focused,
		dispatched,
		heard,
		tell,
	};
}

/** Said by its page in `workspaceId`. */
const said = (workspaceId: WorkspaceId, pageId: PageId): PageNoticeSaidWire =>
	aPageNoticeSaidWire({
		page: `page:${pageId}`,
		about: { kind: "page", workspaceId, pageId },
		level: "info",
	});

describe("a page's notice", () => {
	it("names an Agent by its name and its Workspace, and shows it where it stands", async () => {
		const { said: one, pane, notices, focused, tell } = world();
		tell([one]);
		const [toast] = notices.board.toasts();
		expect(JSON.stringify(toast)).toContain("（app）");
		notices.board.act(
			toast!.id,
			toast!.actions!.findIndex((one) => one.label === SHOW_PAGE_LABEL),
		);
		await vi.waitFor(() => {
			expect(focused).toEqual([pane.id]);
		});
	});

	it("goes with its document", () => {
		const { said: one, notices, tell } = world();
		tell([one]);
		contents.emit("destroyed");
		expect(notices.board.toasts()).toEqual([]);
	});

	it("is heard from the window's document alone", () => {
		hushed("warn");
		const { said: one, notices, tell } = world();
		tell([one], new Contents());
		expect(notices.board.toasts()).toEqual([]);
	});
});

describe("the notices the document draws", () => {
	it("are put away by the entry they are on, and stand as they are when it begins to listen", () => {
		const { notices, heard } = world();
		notices.report({ level: "info", summary: "ひとつ" });
		const [toast] = notices.board.toasts();
		heard.tell(contents, NOTICE_CALLS.onNotices);
		expect(contents.sent).toEqual([[NOTICE_CALLS.onNotices.channel, [toast]]]);
		heard.tell(contents, NOTICE_CALLS.hide, toast!.id, "person");
		expect(notices.board.toasts()).toEqual([]);
	});
});

describe("a DevHub page reloaded because its renderer died or hung", () => {
	it("is said once per page per run", () => {
		hushed("error");
		const published: BoardNotice[] = [];
		const { pages } = world(noticesInto(published));
		pages.reloaded("sidebar", "its renderer went (crashed, 11); reloaded");
		pages.reloaded("sidebar", "its renderer went (crashed, 11); reloaded");
		pages.reloaded("agents", "it did not respond for 30s; reloaded");
		expect(published.map((one) => one.level)).toEqual(["info", "info"]);
		expect(published.map((one) => one.technical)).toEqual([
			"sidebar: its renderer went (crashed, 11); reloaded",
			"agents: it did not respond for 30s; reloaded",
		]);
		vi.restoreAllMocks();
	});
});
