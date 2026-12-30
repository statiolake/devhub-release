/**
 * DevHub's notices and the window's document: what the document tells of its
 * pages, put on the board by the relay (`pageNoticeRelay.ts`); and the notices
 * the document draws, with what the person does to them.
 */

import { shellDocument } from "./shellWindow.js";
import { allPanes } from "../../model/layoutShape.js";
import { isPageOf, PAGE_KIND } from "../../model/page.js";
import { PageNoticeRelay } from "./pageNoticeRelay.js";
import { Refusal } from "../../model/refusal.js";
import type { Notices } from "./notices.js";
import type { AppModel } from "../../model/appModel.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import type { TreeLayout } from "../pane/treeLayout.js";
import { type WorkspaceId } from "../../model/ids.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import type { NoticeBoard } from "./noticeBoard.js";
import { type NoticeSettingsWire, NOTICE_CALLS } from "../../ipc/notices.js";
import {
	PAGE_NOTICE_CALLS,
	type PageAbout,
	type PageNoticeSaidWire,
} from "../../ipc/pageNotices.js";
import type { PagesShown } from "./pagesShown.js";

export interface PageNoticesPorts {
	readonly model: () => AppModel;
	/** The Workspaces by the names they have in the window. */
	readonly snapshot: () => Pick<AppSnapshotWire, "workspaces">;
	readonly notices: Pick<Notices, "report" | "resolve" | "standing" | "board">;
	readonly inView: (page: string) => boolean;
	readonly layout: () => Pick<TreeLayout, "pages" | "focus">;
	readonly bringToFront: () => void;
	readonly keysTo: PagesShown["keysTo"];
}

export class PageNotices {
	readonly #ports: PageNoticesPorts;

	constructor(ports: PageNoticesPorts) {
		this.#ports = ports;
	}

	/** The documents heard: each one's end is followed once. */
	readonly #pageNoticeDocuments = new Set<number>();

	readonly #pageNotices = new PageNoticeRelay({
		standing: (source, notices) => {
			this.#ports.notices.standing(source, notices);
		},
		name: (notice) => this.#pageNoticeName(notice),
		inView: (page) => this.#ports.inView(page),
		reveal: (about) => this.#revealNoticePage(about),
	});

	/** One about no page is a defect, and throws. */
	#pageNoticeName({ page, about }: PageNoticeSaidWire): string {
		const workspaces = this.#ports.snapshot().workspaces;
		const labelOf = (id: WorkspaceId): string =>
			workspaces.find((one) => one.id === id)?.label ?? id;
		if (about?.kind === "page") {
			const workspace = labelOf(about.workspaceId);
			const page = this.#ports.model().pages(about.workspaceId).pages[
				about.pageId
			];
			if (page === undefined) return `${workspace} のページ`;
			const name = isPageOf(page, "agent")
				? this.#ports.model().agentLabelIfOpen(page.content.agentId)
				: undefined;
			return name === undefined
				? `${workspace} の${PAGE_KIND[page.content.kind].word}`
				: `${name}（${workspace}）`;
		}
		if (about !== undefined)
			return `${labelOf(about.workspaceId)} の ${about.repository}`;
		throw new Error(`a page notice is about ${page}, which is no page`);
	}

	/**
	 * Its pane, its tab and its Workspace in front, with the keys. A browser's
	 * region is its view's pane, any other its page's.
	 */
	async #revealNoticePage(region: PageAbout | undefined): Promise<void> {
		this.#ports.bringToFront();
		// An extension's status card is in front with the window: it is open
		// while it declares anything.
		if (region?.kind !== "page") return;
		const workspaceId = region.workspaceId;
		const { layout } = this.#ports.layout().pages(workspaceId);
		const pane = allPanes(layout).find((one) =>
			region.paneId === undefined
				? one.pageId === region.pageId
				: one.id === region.paneId,
		);
		if (pane === undefined)
			throw new Refusal(
				"このお知らせのページは、もうこのワークスペースのペーンにありません。",
			);
		await this.#ports.layout().focus(workspaceId, pane.id);
		await this.#ports.keysTo(workspaceId);
	}

	moved(): void {
		this.#pageNotices.moved();
	}

	readonly #reloaded = new Set<string>();

	/**
	 * A DevHub page whose renderer died or hung was loaded again
	 * (`pageRecovery.ts`): said once per page per run.
	 */
	reloaded(page: string, what: string): void {
		if (this.#reloaded.has(page)) {
			console.error(`[devhub] page '${page}' again: ${what}`);
			return;
		}
		this.#reloaded.add(page);
		this.#ports.notices.report({
			summary: "DevHub の画面が止まったため、読み込み直しました。",
			level: "info",
			technical: `${page}: ${what}`,
		});
	}

	answer(ipc: PageAnswers): void {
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

export function answerNoticeCalls(
	ipc: PageAnswers,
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
			onNotices: () => board.toasts(),
			onNoticeSettings: () => settings(),
		},
		shellDocument,
	);
}
