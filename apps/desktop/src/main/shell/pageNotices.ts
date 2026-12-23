/**
 * DevHub's notices and the window's document: what the document tells of its
 * pages, put on the board by the relay (`pageNoticeRelay.ts`), the page each
 * is about by its name and 「そのページを表示」, which brings that page in
 * front; and the notices the document draws, with what the person does to
 * them (`answerNoticeCalls`).
 */

import {
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
} from "../../model/ids.js";
import { shellDocument } from "./shellWindow.js";
import { pageRegionOfKey } from "../../model/windowLayout.js";
import { allPanes } from "../../model/layoutShape.js";
import { pageHeld, pageKindWords } from "../../model/pageKinds.js";
import { PageNoticeRelay, type PageNoticeDocument } from "./pageNoticeRelay.js";
import { Refusal } from "../../model/refusal.js";
import type { Notices } from "./notices.js";
import type { AppModel } from "../../model/appModel.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import type { TreeLayout } from "../pane/treeLayout.js";
import type { UserIntent } from "../../model/intents.js";
import { type PageIpc, answerCalls } from "../pageIpc.js";
import type { NoticeBoard } from "./noticeBoard.js";
import { type NoticeSettingsWire, NOTICE_CALLS } from "../../ipc/notices.js";
import { PAGE_NOTICE_CALLS } from "../../ipc/pageNotices.js";

export interface PageNoticesPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** What the window is drawn from: the Workspaces by the names they have there. */
	readonly snapshot: () => Pick<AppSnapshotWire, "workspaces">;
	readonly notices: Pick<Notices, "report" | "resolve" | "standing" | "board">;
	/** Whether the region of this key is on screen in the window now. */
	readonly inView: (page: string) => boolean;
	/** Every Workspace's tree of panes. */
	readonly layout: () => Pick<TreeLayout, "current" | "focus">;
	/** An intent, answered once everything it started has ended. */
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
	/** Put DevHub in front of whatever the person was looking at. */
	readonly bringToFront: () => void;
	/** The keyboard on what is on screen. */
	readonly placeKeyboardOnSurface: () => void;
}

/** What the window's pages say of themselves, as DevHub's notices. */
export class PageNotices {
	readonly #ports: PageNoticesPorts;

	constructor(ports: PageNoticesPorts) {
		this.#ports = ports;
	}

	/** The documents whose page notices are heard: each one's end is followed once. */
	readonly #pageNoticeDocuments = new Set<number>();

	/** The pages' notices, said on the board (`pageNoticeRelay.ts`). */
	readonly #pageNotices = new PageNoticeRelay<PageNoticeDocument>({
		standing: (source, notices) => {
			this.#ports.notices.standing(source, notices);
		},
		name: (_document, page) => this.#pageNoticeName(page),
		inView: (page) => this.#ports.inView(page),
		reveal: (_document, page) => this.#revealNoticePage(page),
	});

	/**
	 * A page's name as a notice about it says it (`pageNoticeRelay.ts`),
	 * from its key (`StatusPage`, `regionKey`): one DevHub has no page of is
	 * a defect, and throws.
	 */
	#pageNoticeName(page: string): string {
		const workspaces = this.#ports.snapshot().workspaces;
		const labelOf = (id: string): string =>
			workspaces.find((one) => one.id === id)?.label ?? id;
		const region = pageRegionOfKey(page);
		if (region !== undefined) {
			const workspace = labelOf(region.workspaceId);
			if (region.of === "agent") {
				const name = this.#ports
					.model()
					.agentLabelIfOpen(parseAgentId(region.page));
				if (name !== undefined) return `${name}（${workspace}）`;
			}
			return `${workspace} の${pageKindWords(region.of)}`;
		}
		const status = /^status:([^:]+):(.+)$/u.exec(page);
		if (status !== null)
			return `${labelOf(status[1] ?? "")} の ${status[2] ?? ""}`;
		throw new Error(`a page notice is about ${page}, which is no page`);
	}

	/**
	 * 「そのページを表示」: the page in front, with the keys — the pane of
	 * its Workspace's tree that holds it (a browser's region is its view's
	 * pane, any other its page's), its tab and its Workspace in front.
	 */
	async #revealNoticePage(page: string): Promise<void> {
		this.#ports.bringToFront();
		const region = pageRegionOfKey(page);
		// An extension's status card is in front with the window: it is open
		// while it declares anything.
		if (region === undefined) return;
		const workspaceId = parseWorkspaceId(region.workspaceId);
		const layout = this.#ports.layout().current(workspaceId);
		const pane = (layout === undefined ? [] : allPanes(layout)).find((one) =>
			region.of === "browser"
				? one.id === region.page
				: one.of === region.of && pageHeld(one) === region.page,
		);
		if (pane === undefined)
			throw new Refusal(
				`${pageKindWords(region.of)}はもうこのワークスペースのペーンにありません。`,
			);
		await this.#ports.layout().focus(workspaceId, pane.id);
		if (this.#ports.model().selectedWorkspaceId() !== workspaceId)
			await this.#ports.dispatch({
				type: "select_context",
				context: { kind: "workspace", workspaceId },
				reason: "explicit",
			});
		this.#ports.placeKeyboardOnSurface();
	}

	/** What is on screen may have moved (`PageNoticeRelay.moved`). */
	moved(): void {
		this.#pageNotices.moved();
	}

	readonly #reloaded = new Set<string>();

	/**
	 * A DevHub page whose renderer died or hung, reloaded (`pageRecovery.ts`):
	 * a DevHub bug, said once per page per run.
	 */
	reloaded(page: string, what: string): void {
		if (this.#reloaded.has(page)) {
			console.error(`[devhub] page '${page}' again: ${what}`);
			return;
		}
		this.#reloaded.add(page);
		// A result, and nothing to do: which page and why are the program's.
		this.#ports.notices.report({
			summary: "DevHub の画面が止まったため、読み込み直しました。",
			level: "info",
			technical: `${page}: ${what}`,
		});
	}

	/**
	 * Answers `PAGE_NOTICE_CALLS`: the document's page notices, whole
	 * (`pageNoticeRelay.ts`), DevHub's notices for as long as it declares
	 * them, gone with the document.
	 */
	answer(ipc: Pick<PageIpc, "handle" | "on">): void {
		answerCalls(
			ipc,
			PAGE_NOTICE_CALLS,
			{
				tellPageNotices: (notices) => {
					const contents = shellDocument();
					if (contents === undefined) return;
					if (!this.#pageNoticeDocuments.has(contents.id)) {
						this.#pageNoticeDocuments.add(contents.id);
						contents.once("destroyed", () => {
							this.#pageNoticeDocuments.delete(contents.id);
							this.#pageNotices.gone(contents);
						});
					}
					this.#pageNotices.told(
						{
							id: contents.id,
							isDestroyed: () => contents.isDestroyed(),
							press: (press) => {
								contents.send(
									PAGE_NOTICE_CALLS.onPageNoticePress.channel,
									press,
								);
							},
						},
						notices,
					);
				},
			},
			shellDocument,
		);
	}
}

/**
 * Answers `NOTICE_CALLS`: the notices' gestures, by the id of the entry they
 * are on (`noticeBoard.ts`): a button pressed on a toast, the toast put away
 * or its time up, the toast reached by the pointer or the keyboard; and what
 * is on screen, for how long.
 */
export function answerNoticeCalls(
	ipc: Pick<PageIpc, "handle" | "on">,
	board: Pick<NoticeBoard, "act" | "hide" | "seen" | "toasts">,
	settings: () => NoticeSettingsWire,
): void {
	answerCalls(
		ipc,
		NOTICE_CALLS,
		{
			act: (id, index, typed) => {
				board.act(id, index, typed);
			},
			hide: (id, reason) => {
				board.hide(id, reason);
			},
			seen: (id) => {
				board.seen(id);
			},
			// One raised before there was a page is among them.
			onNotices: () => board.toasts(),
			onNoticeSettings: () => settings(),
		},
		shellDocument,
	);
}
