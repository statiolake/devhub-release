/**
 * Files between the browsers' pages and this machine, as the person allows
 * (`docs/browser.md`, "Files: downloads and uploads"): where a page's
 * download goes and whether it may, and which files a page is sent.
 */

import { keeps } from "../../model/browserContainer.js";
import { realpath } from "node:fs/promises";
import { basename } from "node:path";
import { DOWNLOAD_PERMISSION } from "../../model/sitePermissions.js";
import { AGENT_DOWNLOADS } from "../../model/browserFiles.js";
import { isWithin } from "../../model/pathWithin.js";
import { grantLabel, type AgentGrant } from "../../model/grants.js";
import { Refusal } from "../../model/refusal.js";
import { electron } from "../electron.js";
import {
	ASK_TIMEOUT_MS,
	type Questions,
	wordOf,
} from "../questions/questions.js";
import { prepareDevhubFolder } from "../shell/devhubFolder.js";
import type { BoardNotice } from "../shell/noticeBoard.js";
import { openWithSystem } from "../shell/systemHandoff.js";
import { NotTheAgentsTurn } from "./control.js";
import { downloadNotice } from "./downloadNotice.js";
import { pageFile, type PageFile } from "./pageFile.js";
import type { PageQuestions } from "./pageQuestions.js";
import { downloadSite, originOf, type DownloadHooks } from "./session.js";
import type { BrowserFileChooser, BrowserTab } from "./types.js";
import type { FileApproval, WorkspaceBrowserImpl } from "./workspaceBrowser.js";

export interface PageFilesPorts {
	readonly questions: Pick<Questions, "put">;
	/** A page's tab, and the browser it is in. */
	tabOf(contents: Electron.WebContents):
		| {
				readonly browser: WorkspaceBrowserImpl;
				readonly tab: BrowserTab;
		  }
		| undefined;
	/** A Workspace's folder on this machine; undefined for one on a host. */
	workspaceFolder(workspaceId: string): string | undefined;
	agentName(agentId: string): string;
	/** What an Agent may do, as the person said (`BrowserAgents.grants`). */
	grants(agentId: string): readonly AgentGrant[];
	readonly askPermission: PageQuestions["askPermission"];
	/** What the person said for good of a site of the kept profile. */
	permission(site: string, permission: string): boolean | undefined;
	/** The window a dialog of DevHub's opens over. */
	window(): Electron.BrowserWindow | undefined;
	showFront(workspaceId: string, focus: boolean): void;
	/** Something in the notification center: a fact, with `key`, until `unsay`. */
	say(notice: BoardNotice): void;
	unsay(key: string): void;
	failed(error: unknown, doing?: string): void;
}

export class PageFiles {
	/**
	 * Whose each download is (`downloads`), until it is followed: the
	 * Agent whose act began it, by id, or nobody (the person's); whether it
	 * goes to that Agent's Workspace's folder; and whether it was saved
	 * without asking, by the Agent's grant 「ファイルを確かめずに受け取る」.
	 */
	private readonly agentDownloads = new WeakMap<
		Electron.DownloadItem,
		{
			readonly agentId: string | undefined;
			readonly inFolder: boolean;
			unasked: boolean;
		}
	>();

	constructor(private readonly ports: PageFilesPorts) {}

	/**
	 * Where every profile's downloads go (`saveDownloads`): one of an
	 * Agent's act (`WorkspaceBrowserImpl.agentOf`) in its Workspace's
	 * folder, `.devhub/downloads` — where the Agent works, and never the
	 * person's own Downloads; anything else, and one of a Workspace on a
	 * host, in the Downloads folder.
	 */
	downloads(): DownloadHooks {
		return {
			folder: (contents, item) => {
				const found = this.ports.tabOf(contents);
				const agentId =
					found === undefined ? undefined : found.browser.agentOf(found.tab);
				const folder =
					found === undefined
						? undefined
						: this.ports.workspaceFolder(found.browser.workspaceId);
				this.agentDownloads.set(item, {
					agentId,
					inFolder: agentId !== undefined && folder !== undefined,
					unasked: false,
				});
				if (agentId === undefined || folder === undefined)
					return electron.app.getPath("downloads");
				return prepareDevhubFolder(folder, AGENT_DOWNLOADS);
			},
			allow: (contents, item) => this.allowDownload(contents, item),
			started: (contents, item, path, failure, waiting) => {
				const whose = this.agentDownloads.get(item);
				this.agentDownloads.delete(item);
				const agentId = whose?.agentId;
				const agent = agentId !== undefined;
				const unasked = whose?.unasked === true;
				const found = this.ports.tabOf(contents);
				if (unasked && agentId !== undefined && found !== undefined)
					found.browser.audit.record({
						by: { kind: "agent", agentId },
						road: "page",
						tab: found.tab.id,
						kept: keeps(found.tab.container),
						url: contents.getURL(),
						action: "download",
						target: basename(path),
						outcome: "ok",
						detail: `${grantLabel("receive_files")}: マスターに聞かずに ${path} に保存`,
					});
				// The person's own that ends is said, once it was allowed:
				// one still asked about may end before the answer. An Agent's
				// saved without asking is said too: the person was not asked,
				// so they are told.
				let allowed = failure === undefined && waiting !== true;
				let ended: "completed" | "interrupted" | undefined;
				const announce = (): void => {
					if ((agent && !unasked) || !allowed || ended === undefined) return;
					this.ports.say(
						downloadNotice(
							{
								path,
								state: ended,
								...(unasked && agentId !== undefined
									? { by: this.ports.agentName(agentId) }
									: {}),
							},
							{
								open: async (file) => {
									try {
										await openWithSystem(file);
									} catch (error) {
										this.ports.failed(error, "ダウンロードしたファイルを開く");
									}
								},
								reveal: (file) => {
									electron.shell.showItemInFolder(file);
								},
							},
						),
					);
				};
				if (failure === undefined)
					item.once("done", (_event, state) => {
						if (state === "completed" || state === "interrupted") ended = state;
						announce();
					});
				const tracked =
					found?.browser.downloads.track(
						item,
						path,
						agentId,
						failure,
						waiting,
					) ?? (() => undefined);
				return (said) => {
					allowed = said === undefined;
					tracked(said);
					announce();
				};
			},
		};
	}

	/**
	 * Whether a page's download may go on (`DownloadHooks.allow`): what
	 * the person said for good for its site in the kept profile, else
	 * asked in the pane of the tab, as a permission is — the person's own
	 * click and an Agent's act alike, and only the person answers.
	 */
	private allowDownload(
		contents: Electron.WebContents,
		item: Electron.DownloadItem,
	): boolean | Promise<boolean> {
		const found = this.ports.tabOf(contents);
		if (found === undefined) {
			// No pane to ask in: not the person's no, and said as what it is.
			const failure = new Refusal(
				`${item.getFilename() || "ファイル"} のダウンロードは、ブラウザのタブではないページから始まったため、許可を聞けず取り消しました。`,
			);
			this.ports.failed(failure, "ダウンロード");
			throw failure;
		}
		const site = downloadSite(contents.getURL(), item.getURL());
		if (site !== undefined && keeps(found.tab.container)) {
			const said = this.ports.permission(site, DOWNLOAD_PERMISSION);
			if (said !== undefined) return said;
		}
		// An Agent's own, into its Workspace's folder, with its grant
		// 「ファイルを確かめずに受け取る」: saved unasked, and said once it
		// ends (`started`). Anywhere else (a Workspace on a host: the
		// person's Downloads) the person is asked as ever.
		const whose = this.agentDownloads.get(item);
		if (
			whose?.agentId !== undefined &&
			whose.inFolder &&
			this.ports.grants(whose.agentId).includes("receive_files")
		) {
			whose.unasked = true;
			return true;
		}
		const { id, allowed } = this.ports.askPermission(
			contents,
			[DOWNLOAD_PERMISSION],
			site ?? "",
			item.getFilename() || "download",
		);
		// An Agent's download may be asked in a pane the person is not
		// looking at: said in the notification center while it waits.
		if (whose?.agentId === undefined) return allowed;
		const workspaceId = found.browser.workspaceId;
		const key = `browser-download-asked:${String(id)}`;
		this.ports.say({
			key,
			level: "info",
			summary: `${site === undefined ? "ページ" : new URL(site).host} からのダウンロードが、あなたの許可を待っています。`,
			detail:
				"エージェントの操作で始まったダウンロードです。ブラウザのペーンに出ている質問に答えてください。",
			actions: [
				{
					label: "ブラウザを表示",
					keeps: true,
					run: () => {
						this.ports.showFront(workspaceId, true);
					},
				},
			],
		});
		const settled = (): void => {
			this.ports.unsay(key);
		};
		void allowed.then(settled, settled);
		return allowed;
	}

	/**
	 * The files Agent `agent` may send to a page of the Workspace's
	 * (`BrowserFilePorts.approve`). Each must be a file on this machine, and is
	 * from here on the file at its real path (`pageFile.ts`), whoever allows
	 * it. With the Agent's grant 「ファイルを確かめずに送る」 each is sent that
	 * is inside the Workspace's folder; without it the person is asked, shown
	 * where each really is (and the name given, when that is another), and
	 * sends them, chooses others, or sends none.
	 */
	async approve(
		workspaceId: string,
		request: FileApproval,
	): Promise<readonly PageFile[]> {
		if (request.paths.length === 0)
			throw new Refusal("name a file to send: --path F.");
		const files = await Promise.all(request.paths.map(pageFile));
		if (!request.multiple && request.paths.length > 1)
			throw new Refusal(
				"the page's file chooser takes one file: give one --path.",
			);
		if (this.ports.grants(request.agent.id).includes("send_files")) {
			const folder = this.ports.workspaceFolder(workspaceId);
			if (folder === undefined)
				throw new NotTheAgentsTurn(
					`the person left sending files to agents (${grantLabel("send_files")}) for files inside the workspace's folder, and this workspace's folder is on a host, not this machine: nothing was sent. Ask the person.`,
				);
			const root = await realpath(folder);
			for (const file of files)
				if (!isWithin(file.path, root))
					throw new NotTheAgentsTurn(
						`${withName(file)} is outside the workspace's folder (${root}): the person left sending files to agents (${grantLabel("send_files")}) for files inside it only, so nothing was sent. Copy the file into the folder, or ask the person.`,
					);
			return files;
		}
		const site = originOf(request.tab.contents.getURL());
		const several = request.paths.length > 1;
		const { answer: answered } = this.ports.questions.put({
			who: request.agent.label,
			workspaceId,
			about: "ブラウザ",
			what: `send ${String(request.paths.length)} file(s) to ${site}`,
			title: "ファイルの送信",
			question: `${request.agent.label} が ${site} に次のファイルを送ろうとしています。\n${files.map(withName).join("\n")}`,
			rows: [
				{
					word: "send",
					label: several ? "これらのファイルを送る" : "このファイルを送る",
					english: several ? "Send These Files" : "Send This File",
				},
				{
					word: "choose",
					label: "別のファイルを選んで送る…",
					english: "Choose Other Files to Send…",
				},
				{
					word: "deny",
					label: "送らない",
					english: "Don't Send",
					refuses: true,
				},
			],
			act: undefined,
			cliRefusal: undefined,
			timeoutMs: ASK_TIMEOUT_MS,
			...(request.gone === undefined ? {} : { gone: request.gone }),
		});
		const answer = await answered;
		const word = wordOf(answer);
		if (word === "send") return files;
		if (word === "choose") {
			const chosen = await this.chooseFiles(workspaceId, request.multiple);
			if (chosen.length === 0)
				throw new NotTheAgentsTurn(
					"the person chose no file: nothing was sent.",
				);
			return Promise.all(chosen.map(pageFile));
		}
		throw new NotTheAgentsTurn(
			answer.kind === "unanswered"
				? "the person did not answer: nothing was sent. Ask them, or try again when they are there."
				: "the person chose not to send the file(s): nothing was sent.",
		);
	}

	/** The person's open dialog over the window, at the Workspace's folder: the files chosen, none when cancelled. */
	private async chooseFiles(
		workspaceId: string,
		multiple: boolean,
	): Promise<readonly string[]> {
		const folder = this.ports.workspaceFolder(workspaceId);
		const options: Electron.OpenDialogOptions = {
			properties: multiple ? ["openFile", "multiSelections"] : ["openFile"],
			...(folder === undefined ? {} : { defaultPath: folder }),
		};
		const window = this.ports.window();
		const result =
			window === undefined || window.isDestroyed()
				? await electron.dialog.showOpenDialog(options)
				: await electron.dialog.showOpenDialog(window, options);
		return result.canceled ? [] : result.filePaths;
	}

	/**
	 * The person's own click opened a page's file chooser while an Agent had
	 * the page: DevHub's open dialog, and the files chosen set in the input.
	 */
	personChooses(
		workspaceId: string,
		tab: BrowserTab,
		chooser: BrowserFileChooser,
	): void {
		void this.chooseFiles(workspaceId, chooser.multiple)
			.then(async (files) => {
				if (files.length === 0) return;
				await tab.mux.devhub(
					"DOM.setFileInputFiles",
					{ files, backendNodeId: chooser.backendNodeId },
					chooser.sessionId,
				);
			})
			.catch((error: unknown) => {
				this.ports.failed(error, "選んだファイルをページに渡す");
			});
	}
}

/** A file as it is written to whoever decides: where it really is, and the name it was asked for by when that is another. */
function withName({ path, named }: PageFile): string {
	return path === named ? path : `${path} (指定された名前: ${named})`;
}
