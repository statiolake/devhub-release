/**
 * The pages' notices and the window's document (`pageNotices.ts`): the name
 * a page has in its notice, where 「そのページを表示」 leads, and whose calls
 * are heard. What a declared notice becomes is `pageNoticeRelay.test.ts`'s.
 */

import { aPageId } from "../../model/ids.testKit.js";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { NOTICE_CALLS } from "../../ipc/notices.js";
import {
	PAGE_NOTICE_CALLS,
	type PageNoticeSaidWire,
} from "../../ipc/pageNotices.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId } from "../../model/ids.js";
import type { WorkspaceLayout } from "../../model/layoutShape.js";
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

class Contents extends EventEmitter {
	readonly id = 7;
	readonly sent: unknown[][] = [];
	readonly isDestroyed = () => false;
	readonly send = (...given: unknown[]) => this.sent.push(given);
}
let contents = new Contents();
vi.mock("./shellWindow.js", () => ({ shellDocument: () => contents }));

const { answerNoticeCalls, PageNotices } = await import("./pageNotices.js");

const AGENT = agentId("3f2a9c1e-7b4d-4e2a-9c1e-7b4d4e2a9c1e");
const claude = AgentProfile.create(
	agentProfileId("claude"),
	"Claude",
	"claude",
	"claude",
	[],
	new Map(),
);

function world(notices = quietNotices()) {
	contents = new Contents();
	const model = scratchModel();
	const workspace = localWorkspace("/home/user/app");
	model.addWorkspace(workspace);
	addRunningAgent(model, workspace.id, AGENT, claude);
	const layout: WorkspaceLayout = {
		active: 0,
		tabs: [
			{
				root: { kind: "pane", id: aPageId("p1"), of: "agent", page: AGENT },
				focused: aPageId("p1"),
			},
		],
	};
	const focused: string[] = [];
	const dispatched: unknown[] = [];
	const pages = new PageNotices({
		model: () => model,
		snapshot: () => wireOf(model),
		notices,
		inView: () => false,
		layout: () =>
			fakeOf<ReturnType<PageNoticesPorts["layout"]>>("TreeLayout", {
				current: () => layout,
				focus: async (_workspace: string, pane: string) => {
					focused.push(pane);
				},
			}),
		dispatch: async (intent) => dispatched.push(intent),
		bringToFront: () => undefined,
		placeKeyboardOnSurface: () => undefined,
	});
	const heard = new Map<string, (...given: unknown[]) => unknown>();
	const hear = (channel: string, answer: (...given: never[]) => unknown) => {
		heard.set(channel, answer as (...given: unknown[]) => unknown);
	};
	const ipc = fakeOf<Parameters<typeof answerNoticeCalls>[0]>("PageIpc", {
		handle: hear,
		on: hear,
	});
	pages.answer(ipc);
	answerNoticeCalls(ipc, notices.board, () => ({ hideAfterSeconds: 8 }));
	const tell = (
		said: readonly PageNoticeSaidWire[],
		from: unknown = contents,
	) =>
		heard.get(PAGE_NOTICE_CALLS.tellPageNotices.channel)!(
			{ sender: from },
			said,
		);
	return { pages, workspace, notices, focused, dispatched, heard, tell };
}

const said = (page: string): PageNoticeSaidWire => ({
	page,
	key: "trouble",
	level: "info",
	summary: "何かあります",
	actions: [],
	closable: false,
});

describe("a page's notice", () => {
	it("names an Agent by its name and its Workspace, and shows it where it stands", async () => {
		const { workspace, notices, focused, tell } = world();
		tell([said(`page:${workspace.id}:agent:${AGENT}`)]);
		const [toast] = notices.board.toasts();
		expect(JSON.stringify(toast)).toContain("（app）");
		notices.board.act(
			toast!.id,
			toast!.actions!.findIndex((one) => one.label === SHOW_PAGE_LABEL),
		);
		await vi.waitFor(() => {
			expect(focused).toEqual(["p1"]);
		});
	});

	it("goes with its document", () => {
		const { workspace, notices, tell } = world();
		tell([said(`page:${workspace.id}:agent:${AGENT}`)]);
		contents.emit("destroyed");
		expect(notices.board.toasts()).toEqual([]);
	});

	it("is heard from the window's document alone", () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const { workspace, notices, tell } = world();
		tell([said(`page:${workspace.id}:agent:${AGENT}`)], new Contents());
		expect(notices.board.toasts()).toEqual([]);
	});
});

describe("the notices the document draws", () => {
	it("are put away by the entry they are on, and stand as they are when it begins to listen", () => {
		const { notices, heard } = world();
		notices.report({ level: "info", summary: "ひとつ" });
		const [toast] = notices.board.toasts();
		heard.get(NOTICE_CALLS.onNotices.channel)!({ sender: contents });
		expect(contents.sent).toEqual([[NOTICE_CALLS.onNotices.channel, [toast]]]);
		heard.get(NOTICE_CALLS.hide.channel)!(
			{ sender: contents },
			toast!.id,
			"person",
		);
		expect(notices.board.toasts()).toEqual([]);
	});
});

describe("a DevHub page reloaded because its renderer died or hung", () => {
	it("is said once per page per run", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const published: BoardNotice[] = [];
		const { pages } = world(noticesInto(published));
		pages.reloaded("sidebar", "its renderer went (crashed, 11); reloaded");
		pages.reloaded("sidebar", "its renderer went (crashed, 11); reloaded");
		pages.reloaded("agents", "it did not respond for 30s; reloaded");
		// A result, one line; which page and why are journaled.
		expect(published.map((one) => one.level)).toEqual(["info", "info"]);
		expect(published.map((one) => one.technical)).toEqual([
			"sidebar: its renderer went (crashed, 11); reloaded",
			"agents: it did not respond for 30s; reloaded",
		]);
		vi.restoreAllMocks();
	});
});
