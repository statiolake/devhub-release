/**
 * The pages' notices said as DevHub's notices (`pageNoticeRelay.ts`), on
 * main's own board: one toast per notice while declared, its page named
 * and shown by its first button, its own buttons and close sent back to
 * the document, resolved when no longer declared, and said quietly when
 * its part declares it again as it withdrew it.
 */

import { describe, expect, it, vi } from "vitest";
import type {
	PageNoticePressWire,
	PageNoticeSaidWire,
} from "../../ipc/contract.js";
import { NoticeBoard } from "./noticeBoard.js";
import {
	PageNoticeRelay,
	SHOW_PAGE_LABEL,
	type PageNoticeDocument,
} from "./pageNoticeRelay.js";

function setUp() {
	const board = new NoticeBoard({
		changed: () => undefined,
		journal: { raised: () => undefined, retracted: () => undefined } as never,
		copy: () => undefined,
	});
	const pressed: PageNoticePressWire[] = [];
	const revealed: string[] = [];
	const document: PageNoticeDocument = {
		id: 7,
		isDestroyed: () => false,
		press: (press) => pressed.push(press),
	};
	const relay = new PageNoticeRelay({
		report: (notice) => board.report(notice),
		resolve: (key) => {
			board.resolve(key);
		},
		name: (_document, page) => `名前(${page})`,
		reveal: (_document, page) => {
			revealed.push(page);
		},
	});
	return { board, relay, document, pressed, revealed };
}

const billing: PageNoticeSaidWire = {
	page: "page:w:agent:a",
	key: "api-billing",
	level: "info",
	summary: "API キーで実行中",
	actions: [],
	closable: false,
};

describe("a page's notices on DevHub's board", () => {
	it("names its page, shows it first, and sends its own buttons back", () => {
		const { board, relay, document, pressed, revealed } = setUp();
		relay.told(document, [{ ...billing, actions: ["待つ"], closable: true }]);
		const [toast] = board.toasts();
		expect(toast?.summary).toBe("名前(page:w:agent:a): API キーで実行中");
		expect(toast?.actions).toEqual([SHOW_PAGE_LABEL, "待つ"]);
		board.act(toast!.id, 0);
		board.act(toast!.id, 1);
		expect(revealed).toEqual(["page:w:agent:a"]);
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
		expect(board.history()[0]?.actions).toEqual([SHOW_PAGE_LABEL]);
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

	it("refuses what is not a page notice", () => {
		const { relay, document } = setUp();
		expect(() => {
			relay.told(document, [{ ...billing, level: "warning" }]);
		}).toThrow(/not one/u);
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
		relay.told(gone, [{ ...billing, actions: ["待つ"] }]);
		const id = board.toasts()[0]!.id;
		board.act(id, 1);
		expect(gone.press).not.toHaveBeenCalled();
		expect(board.history()[0]?.summary).toMatch(/待つを実行できませんでした/u);
	});
});
