/**
 * The JavaScript dialogs the pages of one Workspace's browser hold open, at
 * most one a tab (`docs/browser.md`, "A page's dialogs").
 */

import type { PageId, AgentId } from "../../model/ids.js";
import { keeps } from "../../model/browserContainer.js";
import { Listeners } from "../../model/listeners.js";
import type { AuditedAct, AuditLog } from "./audit.js";
import {
	dialogAnswererWords,
	dialogAnswerWords,
	dialogAuditTarget,
	dialogBlocks,
	MAY_LEAVE_MS,
	shownSite,
	pageDialogType,
	type DialogAnswerer,
	type PageDialog,
} from "./pageDialogs.js";
import { LOAD_ABORTED, type BrowserTab } from "./types.js";
import { Refusal } from "../../model/refusal.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";

export interface PageDialogPorts {
	/**
	 * In the pane's question float; `answer` is what the person's answer does.
	 * What this returns withdraws the question.
	 */
	ask(
		tab: BrowserTab,
		dialog: PageDialog,
		answer: (accept: boolean, text: string | undefined) => void,
	): () => void;
}

export interface HeldDialogsPorts extends PageDialogPorts {
	readonly agentOf: WorkspaceBrowserImpl["agentOf"];
	readonly audit: AuditLog;
	/** One came or went. */
	changed(): void;
}

interface OpenDialog {
	readonly dialog: PageDialog;
	readonly settle: (accept: boolean, text: string | undefined) => void;
	/** Take the person's question down. */
	readonly withdraw: () => void;
}

/** What Electron's `-run-dialog` says of a dialog (`lib/browser/api/web-contents.ts`). */
interface RunDialogInfo {
	readonly frame?: { readonly url?: unknown } | null;
	readonly dialogType?: unknown;
	readonly messageText?: unknown;
	readonly defaultPromptText?: unknown;
}

export class HeldDialogs {
	private readonly open = new Map<PageId, OpenDialog>();
	private readonly listeners = new Listeners<
		(tab: BrowserTab, dialog: PageDialog) => void
	>();
	/**
	 * Those whose page asked to stay (`beforeunload`) and was told to go, by the
	 * person or its Agent: its next ask is not heeded, once.
	 */
	private readonly leaving = new WeakSet<BrowserTab>();
	private nextId = 1;

	constructor(private readonly ports: HeldDialogsPorts) {}

	/**
	 * Electron raises each dialog as `-run-dialog`, whose own listener shows a
	 * native box, so the tab's page has DevHub's alone.
	 */
	watch(tab: BrowserTab): void {
		const { contents } = tab;
		contents.on("did-navigate", () => {
			// A page that asked to stay has gone after all.
			this.leaving.delete(tab);
			const open = this.open.get(tab.id);
			if (open !== undefined && !dialogBlocks(open.dialog))
				this.gone(tab, "ページが移動した");
		});
		const events = contents as unknown as NodeJS.EventEmitter;
		events.removeAllListeners("-run-dialog");
		events.on(
			"-run-dialog",
			(info: RunDialogInfo, callback: (ok: boolean, text: string) => void) => {
				this.opened(tab, info, callback);
			},
		);
		// Its page navigated or closed.
		events.on("-cancel-dialogs", () => {
			const open = this.open.get(tab.id);
			if (open !== undefined && dialogBlocks(open.dialog))
				this.gone(tab, "ページが移動したか閉じた");
		});
		contents.on("will-prevent-unload", (event) => {
			this.wantsToStay(tab, event);
		});
	}

	of(tab: BrowserTab): PageDialog | undefined {
		return this.open.get(tab.id)?.dialog;
	}

	onOpened(
		listener: (tab: BrowserTab, dialog: PageDialog) => void,
	): () => void {
		return this.listeners.add(listener);
	}

	/**
	 * Held until it is answered. A page blocked on one cannot open another; one
	 * that does anyway is cancelled.
	 */
	private opened(
		tab: BrowserTab,
		info: RunDialogInfo,
		callback: (ok: boolean, text: string) => void,
	): void {
		const before = this.open.get(tab.id);
		if (before !== undefined) {
			if (dialogBlocks(before.dialog)) {
				// Not answered unsaid.
				callback(false, "");
				const agentId = this.ports.agentOf(tab);
				if (agentId !== undefined)
					this.log(tab, agentId, {
						url: tab.contents.getURL(),
						action: "dialog",
						target: `${pageDialogType(info.dialogType)} ${String(info.messageText ?? "")}`,
						outcome: "refused",
						detail:
							"ページがダイアログを待っている間に開いた別のダイアログは、キャンセルとして答えた",
					});
				return;
			}
			this.gone(tab, "ページが別のダイアログを開いた");
		}
		const type = pageDialogType(info.dialogType);
		let frameUrl: string | undefined;
		try {
			frameUrl =
				typeof info.frame?.url === "string" && info.frame.url !== ""
					? info.frame.url
					: undefined;
		} catch {
			// Its frame went as it asked: the page's address says the site.
		}
		const defaultText =
			type === "prompt" && typeof info.defaultPromptText === "string"
				? info.defaultPromptText
				: undefined;
		this.hold(
			tab,
			{
				type,
				message: typeof info.messageText === "string" ? info.messageText : "",
				...(type === "prompt" ? { defaultText: defaultText ?? "" } : {}),
				site: shownSite(frameUrl ?? tab.contents.getURL()),
			},
			(accept, text) => {
				callback(accept, accept ? (text ?? defaultText ?? "") : "");
			},
		);
	}

	/**
	 * Electron decides at once: the page stays. A yes repeats the leave refused
	 * when DevHub knows where it went: an address loaded, which Electron says as
	 * an aborted load right after.
	 */
	private wantsToStay(tab: BrowserTab, event: Electron.Event): void {
		if (this.leaving.delete(tab)) {
			event.preventDefault();
			return;
		}
		const contents = tab.contents;
		let retry: string | undefined;
		const heard = (
			_event: unknown,
			code: number,
			_description: string,
			url: string,
			isMainFrame: boolean,
		): void => {
			if (isMainFrame && code === LOAD_ABORTED) retry = url;
		};
		contents.on("did-fail-load", heard);
		setImmediate(() => {
			if (!contents.isDestroyed())
				contents.removeListener("did-fail-load", heard);
		});
		if (this.open.has(tab.id))
			this.gone(tab, "ページがもう一度離れるのを止めた");
		this.hold(
			tab,
			{
				type: "beforeunload",
				message: "",
				site: shownSite(contents.getURL()),
			},
			(accept) => {
				if (!accept || contents.isDestroyed()) return;
				this.mayLeave(tab);
				if (retry !== undefined)
					void contents.loadURL(retry).catch(() => undefined);
			},
		);
	}

	/**
	 * The person reloads a page that is the answer to a form: `send` sends the
	 * form again, when they say so. Theirs alone to answer; an Agent's reload of
	 * such a page is refused (`readAgain`).
	 */
	sendAgain(tab: BrowserTab, send: () => void): void {
		// What waits already is answered first.
		if (this.open.has(tab.id)) return;
		this.hold(
			tab,
			{
				type: "resend",
				message: "",
				site: shownSite(tab.contents.getURL()),
			},
			(accept) => {
				if (!accept || tab.contents.isDestroyed()) return;
				// They were told what is typed here is lost: not asked again.
				this.mayLeave(tab);
				send();
			},
		);
	}

	/**
	 * For one leave, and not for long: a later ask, of another moment, is asked
	 * again.
	 */
	mayLeave(tab: BrowserTab): void {
		this.leaving.add(tab);
		setTimeout(() => {
			this.leaving.delete(tab);
		}, MAY_LEAVE_MS).unref?.();
	}

	/** Asked of the person, logged, heard by the Agent's roads. */
	private hold(
		tab: BrowserTab,
		fields: Omit<PageDialog, "id" | "agentId">,
		settle: OpenDialog["settle"],
	): void {
		const agentId =
			fields.type === "resend" ? undefined : this.ports.agentOf(tab);
		const dialog: PageDialog = {
			id: this.nextId,
			...fields,
			...(agentId === undefined ? {} : { agentId }),
		};
		this.nextId += 1;
		let settled = false;
		const withdraw = this.ports.ask(tab, dialog, (accept, text) => {
			if (this.open.get(tab.id)?.dialog.id !== dialog.id) return;
			this.answer(tab, accept, text, { kind: "person" });
		});
		this.open.set(tab.id, {
			dialog,
			settle: (accept, text) => {
				if (settled) return;
				settled = true;
				settle(accept, text);
			},
			withdraw,
		});
		if (agentId !== undefined)
			this.log(tab, agentId, {
				url: tab.contents.getURL(),
				action: "dialog",
				target: dialogAuditTarget(dialog),
				outcome: "held",
				detail: "ページが開いた。答えを待っている",
			});
		this.listeners.tell(tab, dialog);
		this.ports.changed();
	}

	/**
	 * By whoever answers: the person in the pane, or an Agent by a road. Throws
	 * when the page holds none.
	 */
	answer(
		tab: BrowserTab,
		accept: boolean,
		text: string | undefined,
		by: DialogAnswerer,
	): PageDialog {
		const open = this.takeDown(tab);
		if (open === undefined)
			throw new Refusal("このタブのページに開いているダイアログはない。");
		open.settle(accept, text);
		const dialog = open.dialog;
		const agentId =
			dialog.agentId ?? (by.kind === "agent" ? by.agentId : undefined);
		if (agentId !== undefined)
			this.log(tab, agentId, {
				road: by.kind === "agent" ? by.road : "page",
				url: tab.contents.isDestroyed() ? "" : tab.contents.getURL(),
				action: "handle-dialog",
				target: dialogAuditTarget(dialog),
				...(text === undefined ? {} : { textLength: [...text].length }),
				outcome: "ok",
				detail: `${dialogAnswererWords(by)}${dialogAnswerWords(dialog, accept, text)}`,
			});
		this.ports.changed();
		return dialog;
	}

	/** Held no more, and its question taken down. */
	private takeDown(tab: BrowserTab): OpenDialog | undefined {
		const open = this.open.get(tab.id);
		this.open.delete(tab.id);
		open?.withdraw();
		return open;
	}

	/** Unanswered: its page left, or closed. */
	gone(tab: BrowserTab, why: string): void {
		const open = this.takeDown(tab);
		if (open === undefined) return;
		if (open.dialog.agentId !== undefined)
			this.log(tab, open.dialog.agentId, {
				action: "dialog-gone",
				target: dialogAuditTarget(open.dialog),
				outcome: "ok",
				detail: `答えないまま消えた: ${why}`,
			});
		this.ports.changed();
	}

	private log(
		tab: BrowserTab,
		agentId: AgentId,
		what: Omit<AuditedAct, "by" | "road" | "tab" | "kept"> &
			Partial<Pick<AuditedAct, "road">>,
	): void {
		this.ports.audit.record({
			by: { kind: "agent", agentId },
			road: "page",
			tab: tab.number,
			kept: keeps(tab.container),
			...what,
		});
	}
}
