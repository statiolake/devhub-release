/**
 * The pages' notices said as DevHub's notices (`pageNoticeRelay.ts`), on
 * main's own board: one toast per notice while declared, its page named
 * and shown by its first button, its own buttons and close sent back to
 * the document, resolved when no longer declared, and said quietly when
 * its part declares it again as it withdrew it.
 */

import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import { aPageNoticeSaidWire } from "../../ipc/pageNotices.testKit.js";
import { describe, expect, it, vi } from "vitest";
import type {
	PageNoticePressWire,
	PageNoticeSaidWire,
	PageAbout,
} from "../../ipc/pageNotices.js";
import { NoticeBoard } from "./noticeBoard.js";
import {
	PageNoticeRelay,
	SHOW_PAGE_LABEL,
	type PageNoticeDocument,
} from "./pageNoticeRelay.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { COPY_DETAIL_LABEL } from "../../model/notice.js";

function setUp() {
	const copied: string[] = [];
	const board = new NoticeBoard({
		changed: () => undefined,
		journal: fakeOf("NoticeJournal", {
			raised: () => undefined,
			retracted: () => undefined,
		}),
		copy: (text) => {
			copied.push(text);
		},
	});
	const pressed: PageNoticePressWire[] = [];
	const revealed: (PageAbout | undefined)[] = [];
	const inView = new Set<string>();
	const document: PageNoticeDocument = {
		id: 7,
		isDestroyed: () => false,
		press: (press) => pressed.push(press),
	};
	const relay = new PageNoticeRelay({
		standing: (source, notices) => {
			board.standing(source, notices);
		},
		inView: (page) => inView.has(page),
		name: ({ page }) => `名前(${page})`,
		reveal: (about) => {
			revealed.push(about);
		},
	});
	return { board, relay, document, pressed, revealed, copied, inView };
}

const billing: PageNoticeSaidWire = aPageNoticeSaidWire({
	page: "page:w:agent:a",
	about: {
		kind: "page",
		workspaceId: aWorkspaceId("w"),
		of: "agent",
		page: anAgentId("a"),
	},
	key: "api-billing",
	level: "info",
	summary: "API キーで実行中",
});

describe("a page's notices on DevHub's board", () => {
	it("offers the way to its page only while the page is not in view", () => {
		const { board, relay, document, pressed, inView } = setUp();
		inView.add(billing.page);
		relay.told(document, [{ ...billing, actions: [{ label: "待つ" }] }]);
		const labels = () =>
			board.toasts().map((one) => one.actions?.map((button) => button.label));
		expect(labels()).toEqual([["待つ"]]);
		board.act(board.toasts()[0]!.id, 0);
		expect(pressed).toEqual([
			{ page: billing.page, key: "api-billing", press: 0 },
		]);
		inView.clear();
		relay.moved();
		expect(labels()).toEqual([[SHOW_PAGE_LABEL, "待つ"]]);
		// Cleared away by the person: a move says nothing of it again.
		board.hide(board.toasts()[0]!.id, "person");
		board.clear();
		inView.add(billing.page);
		relay.moved();
		expect(board.toasts()).toEqual([]);
		expect(board.holds(`page-notice:7:${billing.page}:api-billing`)).toBe(
			false,
		);
	});

	it("names its page, shows it first, and sends its own buttons back", () => {
		const { board, relay, document, pressed, revealed } = setUp();
		relay.told(document, [
			{ ...billing, actions: [{ label: "待つ" }], closable: true },
		]);
		const [toast] = board.toasts();
		expect(toast?.summary).toBe("名前(page:w:agent:a): API キーで実行中");
		expect(toast?.actions).toEqual([
			{ label: SHOW_PAGE_LABEL },
			{ label: "待つ" },
		]);
		board.act(toast!.id, 0);
		board.act(toast!.id, 1);
		expect(revealed).toEqual([billing.about]);
		expect(pressed).toEqual([
			{ page: "page:w:agent:a", key: "api-billing", press: 0 },
		]);
		// Put away by the person: the page's close.
		board.hide(toast!.id, "person");
		expect(pressed.at(-1)).toEqual({
			page: "page:w:agent:a",
			key: "api-billing",
			press: "close",
		});
	});

	it("copies what the program said with the words drawn, before its other buttons", () => {
		const { board, relay, document, copied } = setUp();
		relay.told(document, [
			{
				...billing,
				level: "error",
				detail: "起動できませんでした。",
				technical: "exit code 1",
			},
		]);
		const [toast] = board.toasts();
		expect(toast?.actions).toEqual([
			{ label: COPY_DETAIL_LABEL, copies: true },
			{ label: SHOW_PAGE_LABEL },
		]);
		board.act(toast!.id, 0);
		expect(copied).toEqual([
			"名前(page:w:agent:a): API キーで実行中\n起動できませんでした。\nexit code 1",
		]);
	});

	it("updates in place, resolves what is no longer declared, and says a return quietly", () => {
		const { board, relay, document } = setUp();
		relay.told(document, [billing]);
		const id = board.toasts()[0]?.id;
		relay.told(document, [billing]);
		relay.told(document, [{ ...billing, summary: "API キーで実行中 (2)" }]);
		expect(board.toasts()).toHaveLength(1);
		expect(board.toasts()[0]?.id).toBe(id);
		relay.told(document, []);
		expect(board.toasts()).toEqual([]);
		expect(board.history()[0]?.actions).toEqual([]);
		// Its page shown again, as it was: in the history, not on screen.
		relay.told(document, [
			{ ...billing, summary: "API キーで実行中 (2)", again: true },
		]);
		expect(board.toasts()).toEqual([]);
		expect(board.history()).toHaveLength(1);
		expect(board.history()[0]?.actions).toEqual([{ label: SHOW_PAGE_LABEL }]);
		expect(board.unread()).toBe(0);
		// The same trouble ending and coming again is new.
		relay.told(document, []);
		relay.told(document, [billing]);
		expect(board.toasts()).toHaveLength(1);
	});

	it("takes a document's notices with it when it goes", () => {
		const { board, relay, document } = setUp();
		relay.told(document, [billing]);
		relay.gone(document);
		expect(board.toasts()).toEqual([]);
		expect(board.history()[0]?.actions).toEqual([]);
	});

	it("refuses two of a page under one key", () => {
		const { relay, document } = setUp();
		expect(() => {
			relay.told(document, [billing, billing]);
		}).toThrow(/share a key/u);
	});

	it("runs nothing on a document that is gone, and says so", () => {
		const { board, relay } = setUp();
		const gone: PageNoticeDocument = {
			id: 8,
			isDestroyed: () => true,
			press: vi.fn(),
		};
		relay.told(gone, [{ ...billing, actions: [{ label: "待つ" }] }]);
		const id = board.toasts()[0]!.id;
		board.act(id, 1);
		expect(gone.press).not.toHaveBeenCalled();
		expect(board.history()[0]?.summary).toMatch(/待つを実行できませんでした/u);
	});
});
