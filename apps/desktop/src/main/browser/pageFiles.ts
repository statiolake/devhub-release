/**
 * Files between the browsers' pages and this machine, as the person allows
 * (`docs/browser.md`, "Files: downloads and uploads").
 */

import { siteHost } from "../../model/browserAddress.js";
import type { BrowserHostPorts } from "./browserHost.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { DownloadEnd } from "../../model/browserStates.js";
import { keeps } from "../../model/browserContainer.js";
import { realpath } from "node:fs/promises";
import { basename } from "node:path";
import { DOWNLOAD_PERMISSION } from "../../model/sitePermissions.js";
import { AGENT_DOWNLOADS } from "../../model/browserFiles.js";
import { isWithin } from "../../model/pathWithin.js";
import { grantLabel, FILES_OF_THE_FOLDER } from "../../model/grants.js";
import { Refusal } from "../../model/refusal.js";
import { electron } from "../electron.js";
import {
	ASK_TIMEOUT_MS,
	type Questions,
	wordOf,
	ASKED_FOR,
} from "../questions/questions.js";
import { prepareDevhubFolder } from "../shell/devhubFolder.js";
import { openWithSystem } from "../shell/systemHandoff.js";
import { NotTheAgentsTurn } from "./control.js";
import { downloadNotice } from "./downloadNotice.js";
import { pageFile, type PageFile, SENT_NOTHING } from "./pageFile.js";
import type { PageQuestions, PageQuestionsPorts } from "./pageQuestions.js";
import { downloadSite, type DownloadHooks, downloadName } from "./session.js";
import type { BrowserFileChooser, BrowserTab } from "./types.js";
import type { FileApproval } from "./workspaceBrowser.js";
import { chosenInDialog } from "../openDialog.js";
import { shownSite } from "./pageDialogs.js";
import type { BrowserAgents } from "./browserAgents.js";
import type { BrowserFile } from "./browserFile.js";

export interface PageFilesPorts
	extends Pick<
			BrowserHostPorts,
			"workspaceFolder" | "agentName" | "say" | "unsay" | "failed"
		>,
		Pick<PageQuestionsPorts, "tabOf" | "showFront"> {
	readonly questions: Pick<Questions, "put">;
	readonly grants: BrowserAgents["grants"];
	readonly askPermission: PageQuestions["askPermission"];
	/** Of the kept profile. */
	readonly permission: BrowserFile["permission"];
	/** For a dialog of DevHub's to open over. */
	window(): Electron.BrowserWindow | undefined;
}

export class PageFiles {
	/**
	 * Until the download is followed. `agentId`: whose act began it, none for the
	 * person's; `inFolder`: it goes to that Agent's Workspace's folder; `unasked`:
	 * saved by the Agent's grant 「ファイルを確かめずに受け取る」.
	 */
	private readonly agentDownloads = new WeakMap<
		Electron.DownloadItem,
		{
			readonly agentId: AgentId | undefined;
			readonly inFolder: boolean;
			unasked: boolean;
		}
	>();

	constructor(private readonly ports: PageFilesPorts) {}

	/** For every profile (`saveDownloads`). */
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
				const unaskedBy = unasked ? agentId : undefined;
				const found = this.ports.tabOf(contents);
				if (unaskedBy !== undefined && found !== undefined)
					found.browser.audit.record({
						by: { kind: "agent", agentId: unaskedBy },
						road: "page",
						tab: found.tab.number,
						kept: keeps(found.tab.container),
						url: contents.getURL(),
						action: "download",
						target: basename(path),
						outcome: "ok",
						detail: `${grantLabel("receive_files")}: マスターに聞かずに ${path} に保存`,
					});
				// The person's own that ends is said once it was allowed: one still asked
				// about may end before the answer. An Agent's saved without asking is said
				// too, since the person was not asked.
				let allowed = failure === undefined && waiting !== true;
				let ended: DownloadEnd | undefined;
				const announce = (): void => {
					if ((agent && !unasked) || !allowed || ended === undefined) return;
					this.ports.say(
						downloadNotice(
							{
								path,
								state: ended,
								...(unaskedBy === undefined
									? {}
									: { by: this.ports.agentName(unaskedBy) }),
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
	 * As the person said for good of its site in the kept profile, else as they
	 * answer in the pane of the tab.
	 */
	private allowDownload(
		contents: Electron.WebContents,
		item: Electron.DownloadItem,
	): boolean | Promise<boolean> {
		const found = this.ports.tabOf(contents);
		if (found === undefined) {
			// No pane to ask in: not the person's no, and said as what it is.
			const failure = new Refusal(
				`${downloadName(item)} のダウンロードは、ブラウザのタブではないページから始まったため、許可を聞けず取り消しました。`,
			);
			this.ports.failed(failure, "ダウンロード");
			throw failure;
		}
		const site = downloadSite(contents.getURL(), item.getURL());
		if (site !== undefined && keeps(found.tab.container)) {
			const said = this.ports.permission(site, DOWNLOAD_PERMISSION);
			if (said !== undefined) return said;
		}
		// An Agent's own, into its Workspace's folder, with its grant: saved unasked,
		// and said once it ends (`started`). Anywhere else (a Workspace on a host:
		// the person's Downloads) the person is asked as ever.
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
			downloadName(item),
		);
		// An Agent's download may be asked in a pane the person is not
		// looking at: said in the notification center while it waits.
		if (whose?.agentId === undefined) return allowed;
		const workspaceId = found.browser.workspaceId;
		const key = `browser-download-asked:${String(id)}`;
		this.ports.say({
			key,
			kind: "browser-download-asked",
			level: "info",
			summary: `${site === undefined ? "ページ" : siteHost(site)} からのダウンロードが、あなたの許可を待っています。`,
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
	 * `BrowserFilePorts.approve`. Each is from here on the file at its real path
	 * (`pageFile.ts`), whoever allows it: what is held to the Workspace's folder,
	 * and what the person is shown.
	 */
	async approve(
		workspaceId: WorkspaceId,
		request: FileApproval,
	): Promise<readonly PageFile[]> {
		if (request.paths.length === 0)
			throw new Refusal("送るファイルを --path F で渡す。");
		const files = await Promise.all(request.paths.map(pageFile));
		if (!request.multiple && request.paths.length > 1)
			throw new Refusal(
				"このページのファイル選択が受け取るのは 1 個だけ。--path を 1 つにする。",
			);
		if (this.ports.grants(request.agent.id).includes("send_files")) {
			const folder = this.ports.workspaceFolder(workspaceId);
			if (folder === undefined)
				throw new NotTheAgentsTurn(
					`「${grantLabel("send_files")}」で送れるのは${FILES_OF_THE_FOLDER}で、このワークスペースのフォルダはこのマシンではなくホストにある。${SENT_NOTHING}マスターに頼む。`,
				);
			const root = await realpath(folder);
			for (const file of files)
				if (!isWithin(file.path, root))
					throw new NotTheAgentsTurn(
						`${withName(file)} はワークスペースのフォルダ (${root}) の外にある。「${grantLabel("send_files")}」で送れるのはその中のファイルだけなので、${SENT_NOTHING}ファイルをフォルダの中にコピーするか、マスターに頼む。`,
					);
			return files;
		}
		const site = shownSite(request.tab.contents.getURL());
		const several = request.paths.length > 1;
		const { answer: answered } = this.ports.questions.put({
			who: { kind: "named", name: request.agent.label },
			workspaceId,
			about: { kind: "part", part: ASKED_FOR.browser },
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
					`マスターはファイルを選ばなかった。${SENT_NOTHING}`,
				);
			return Promise.all(chosen.map(pageFile));
		}
		throw new NotTheAgentsTurn(
			answer.kind === "unanswered"
				? `マスターの答えがなかった。${SENT_NOTHING}マスターに声をかけるか、いるときにもう一度送る。`
				: `マスターは送らないことを選んだ。${SENT_NOTHING}`,
		);
	}

	/** At the Workspace's folder; none when cancelled. */
	private async chooseFiles(
		workspaceId: WorkspaceId,
		multiple: boolean,
	): Promise<readonly string[]> {
		const folder = this.ports.workspaceFolder(workspaceId);
		return chosenInDialog(this.ports.window(), {
			properties: multiple ? ["openFile", "multiSelections"] : ["openFile"],
			...(folder === undefined ? {} : { defaultPath: folder }),
		});
	}

	/** `BrowserFilePorts.personChooses`. */
	personChooses(
		workspaceId: WorkspaceId,
		tab: BrowserTab,
		chooser: BrowserFileChooser,
	): void {
		void this.chooseFiles(workspaceId, chooser.multiple)
			.then(async (files) => {
				if (files.length === 0) return;
				await tab.mux.devhub(
					"DOM.setFileInputFiles",
					{ files, backendNodeId: chooser.backendNodeId },
					chooser.cdpSession,
				);
			})
			.catch((error: unknown) => {
				this.ports.failed(error, "選んだファイルをページに渡す");
			});
	}
}

/**
 * For whoever decides: where it really is, and the name it was asked for by
 * when that is another.
 */
function withName({ path, named }: PageFile): string {
	return path === named ? path : `${path} (指定された名前: ${named})`;
}
