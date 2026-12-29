/**
 * `devhub --tell browser …`: Playwright MCP's tools, as DevHub verbs an Agent
 * runs from Bash, on the page's `webContents.debugger` (`docs/browser.md`,
 * "How Agents drive it: the CLI").
 *
 * The verbs are Playwright MCP's, by name and by argument (`browser_click`
 * is `browser click --ref e6 [--element …]`), and so is the snapshot's
 * format, so an Agent that knows one uses the other without learning
 * anything. What DevHub does not do is wait: a verb does exactly what it
 * says when it is called — a click is a click on the element where it is now
 * (`pagePoint.ts`), refused when something else is over it, not one that
 * waits until it has become "actionable", and its answer is the page as it is
 * the moment the click was dispatched. Waiting is a verb the Agent calls
 * (`wait-for`). Where Playwright MCP waits inside a tool, the docs say so.
 *
 * DevHub chooses every CDP command here; an Agent names verbs and refs,
 * never methods (`evaluate` runs the Agent's function inside the page, which
 * is the page's own reach). Each command still goes through the policy and
 * the on/off gate (`debuggerMux.ts`), so the CLI cannot reach further than the
 * CDP endpoint can. Every verb that acts goes through `BrowserControl.act`:
 * refused while the person has the browser or it is switched off for Agents.
 *
 * **Refs are stable**: `e<backendNodeId>`, Chromium's own id for a DOM node,
 * the same in every snapshot for as long as the node is in the page. A ref
 * whose node has gone is refused with 「スナップショットを取り直す」, never resolved
 * to whatever is there now.
 */

import {
	DOWNLOADS_PART,
	MODAL_PART,
	PAGE_URL_LINE,
	TAB_NOT_LOADED,
} from "../../model/browserAnswerWords.js";
import { WAIT_MS } from "../../browserScript/protocol.js";
import { AGENT_DOWNLOADS } from "../../model/browserFiles.js";
import { fencedCode } from "../../model/markdownCode.js";
import { answerPart, resultPart } from "../cli/answerPart.js";
import { fileTime } from "../../model/clockTime.js";
import { later } from "../../model/later.js";
import type { BrowserTabId } from "../../model/browserTabId.js";
import type { AgentId } from "../../model/ids.js";
import { type AgentRoad } from "./audit.js";
import {
	containerWords,
	FULL_SESSION_NAME,
	keeps,
	type BrowserContainer,
	givenContainerName,
} from "../../model/browserContainer.js";
import {
	grantsLine,
	browserReach,
	type AgentGrant,
	grantLabel,
	EACH_FILL,
	SENT_FROM,
} from "../../model/grants.js";
import { WHY_INTERRUPTED } from "./downloadNotice.js";
import { timeLength } from "../../model/amounts.js";
import { act, type Doing } from "./agentAct.js";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	type GivenAnswer,
	typedAnswer,
	NO_WORDS,
} from "../questions/questions.js";
import { writeAgentFile } from "./agentFile.js";
import { type HandoverWord, NotTheAgentsTurn } from "./control.js";
import type { MuxClient } from "./debuggerMux.js";
import { pageGoneWords, type PageAddress } from "../../model/browserStates.js";
import {
	dialogAnswerWords,
	dialogBlocks,
	dialogKindWords,
	dialogModalLine,
	dialogWaitingRefusal,
	MAY_LEAVE_WORDS,
	PAGE_HELD_BY_DIALOG,
	type PageDialog,
} from "./pageDialogs.js";
import { ANSWERS_A_FORM, readAgain } from "./guestCommands.js";
import { MODIFIER_BITS } from "./keys.js";
import {
	fillLogin,
	fillSecret,
	listLogins,
	type FillContext,
} from "./loginFill.js";
import { chooseOptions, fillElement, setChecked } from "./pageFill.js";
import {
	clickElement,
	dragElement,
	hoverElement,
	nodeOf,
	pageSnapshot,
	pageText,
	pressKey,
	typeKeys,
} from "./pageHands.js";
import { capture, evaluate, goTo, reload } from "./pageActs.js";
import { PageLog } from "./pageLog.js";
import { runBrowserScript } from "./script.js";
import { refNode } from "./snapshot.js";
import type { Credentials, AskingAgent } from "../secrets/credentials.js";
import {
	pageOf,
	type BrowserDownload,
	type BrowserTab,
	type WorkspaceBrowser,
	resultShown,
	inAPane,
} from "./types.js";
import {
	auditTarget,
	browserCard,
	describe,
	watches,
	type BrowserCommand,
	type DriverAnswer,
} from "./verbs.js";
import { handedOut } from "../secrets/handedOut.js";
import { verbRefusal } from "./filledPage.js";
import { NotAllowed } from "./policy.js";
import { Refusal } from "../../model/refusal.js";
import { failureText } from "../../model/failure.js";
import { spelledAddress } from "../../model/outsideLinks.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/** Where the asking Agent runs: what it may be handed back as a file. */
export interface DriverCaller
	extends Pick<AskingAgent, "agentId" | "agentName"> {
	/** On this Mac: files are written and read here. On a host, never. */
	readonly local: boolean;
	/** Where relative paths are, on this Mac. */
	readonly cwd: string;
	/** Its Workspace's folder, on this Mac: where its files are written (`agentFile.ts`). */
	readonly folder: string | undefined;
	/**
	 * Aborts when the asking command goes away (interrupted, killed, its
	 * connection closed): its `ask` is withdrawn.
	 */
	readonly gone?: AbortSignal;
}

// --------------------------------------------------------------- the driver

/** What an Agent calls the element it acts on: its own words, or its ref. */
const saidOf = ({
	element,
	ref,
}: {
	readonly element?: string | undefined;
	readonly ref?: string | undefined;
}): string => element ?? ref ?? "";

/** A download as an Agent is told it: where it was saved, or why not. */
function downloadLine(one: BrowserDownload): string {
	switch (one.state) {
		case "completed":
			return `- 保存済み: ${one.path} (${String(one.received)} バイト)`;
		case "progressing":
			if (one.waiting === true)
				return `- 許可待ち: ${one.path} — このサイトからのダウンロードをマスターが許可するまで何も保存されない (ブラウザのペーンで聞いている。あなたは答えられない。聞かずに受け取るには「${grantLabel("receive_files")}」の許可が要る)。答えは 'browser downloads' が伝える`;
			return `- ダウンロード中: ${one.path} (${String(one.received)}${one.total > 0 ? ` / ${String(one.total)}` : ""} バイト) — 終わったら 'browser downloads' が伝える`;
		case "cancelled":
			return `- 失敗: ${one.url} — ${one.failure ?? "取り消された (ブラウザのダウンロード一覧で、マスターが、またはページが)"}。何も保存されていない`;
		case "interrupted":
			return `- 失敗: ${one.url} — 中断した (${WHY_INTERRUPTED})。${one.path} は不完全`;
	}
}

/** A dialog as an answer's data says it. */
function dialogData(dialog: PageDialog): Record<string, unknown> {
	return {
		type: dialog.type,
		message: dialog.message,
		...(dialog.defaultText === undefined
			? {}
			: { defaultText: dialog.defaultText }),
		site: dialog.site,
	};
}

/** Why the tab's page crashed, while it shows nothing; else nothing. */
function crashOf(tab: BrowserTab): string | undefined {
	return tab.problem?.kind === "crashed" ? tab.problem.reason : undefined;
}

/** What an Agent is told of a verb on a tab whose page crashed. */
function crashedRefusal(reason: string): Error {
	return new Refusal(
		`このタブのページは${pageGoneWords(reason)}ため、何も表示していない。'reload' で戻す。`,
	);
}

/** Whether a tab is a popup, and the tab that opened it. */
interface OpenedBy {
	readonly popup?: true;
	readonly opener?: number;
}

/** What holds the page: a dialog, a file chooser. */
const modalPart = (lines: string): string => answerPart(MODAL_PART, lines);

/**
 * One Agent's CLI driver for its Workspace's browser: its current tab (the
 * one it opened or selected last, which the person moving their tab in
 * front does not change), and per tab what the page logged and fetched.
 */
export class BrowserDriver {
	private readonly browser: WorkspaceBrowser;
	private readonly logs = new Map<BrowserTabId, PageLog>();
	private current: BrowserTabId | undefined;
	/** What this Agent may do with the browser (`model/grants.ts`): `status` says it. */
	private readonly grants: () => readonly AgentGrant[];
	private readonly unsubscribe: () => void;
	/** Withdraws this Agent's `ask` waiting on the person; undefined: none. */
	private asking: (() => void) | undefined;
	/** The downloads whose end this Agent was told: each is said once ended. */
	private readonly toldDownloads = new Set<number>();

	/** The logins and secrets it may ask to have filled (`loginFill.ts`). */
	private readonly credentials: Credentials;

	constructor(
		browser: WorkspaceBrowser,
		grants: () => readonly AgentGrant[],
		credentials: Credentials,
	) {
		this.browser = browser;
		this.grants = grants;
		this.credentials = credentials;
		this.unsubscribe = browser.onTabClosed((tab) => {
			this.logs.get(tab.id)?.client.close();
			this.logs.delete(tab.id);
			if (this.current === tab.id) this.current = undefined;
		});
	}

	/** How a fill on `tab` is asked for by this Agent, by `road`. */
	fillContext(
		tab: BrowserTab,
		caller: DriverCaller,
		road: Exclude<AgentRoad, "cdp">,
	): FillContext {
		return {
			tab,
			workspaceId: this.browser.workspaceId,
			agentId: caller.agentId,
			agentName: caller.agentName,
			road,
			credentials: this.credentials,
			grants: this.grants,
			clearSite: (site) => this.browser.clearSite(tab, site),
			...(caller.gone === undefined ? {} : { gone: caller.gone }),
		};
	}

	/** The tab this Agent acts on, when it has one. */
	currentTab(): BrowserTabId | undefined {
		return this.current;
	}

	dispose(): void {
		// The Agent went: what it asked of the person goes with it.
		this.asking?.();
		this.unsubscribe();
		for (const log of this.logs.values()) log.client.close();
		this.logs.clear();
	}

	/** What a tab's page logged, and the client for it: made once, followed when it is had. */
	private async log(tab: BrowserTab): Promise<PageLog> {
		const log =
			this.logs.get(tab.id) ??
			new PageLog(tab, () => this.browser.control.offReason());
		this.logs.set(tab.id, log);
		await log.follow();
		return log;
	}

	/**
	 * A tab made ready to drive — its page's domains on, its console and
	 * requests followed — and made this Agent's current one. For a script
	 * (`script.ts`), which acts on the tabs it names.
	 */
	async prepare(tab: BrowserTab, current: boolean): Promise<void> {
		// A tab not loaded yet is loaded first (the one gate).
		await this.browser.ready(tab);
		await this.log(tab);
		if (current) this.current = tab.id;
	}

	/** The tab a verb acts on: `--tab N` (by its index), or the Agent's own. */
	target(index: number | undefined): BrowserTab {
		const tabs = this.browser.tabs();
		if (index !== undefined) {
			const tab = tabs[index];
			if (tab === undefined)
				throw new Refusal(
					`タブ ${String(index)} はない。'devhub --tell browser tabs' で一覧を見る (番号は 0 から)。`,
				);
			return tab;
		}
		const own = tabs.find((tab) => tab.id === this.current);
		if (own === undefined && this.current !== undefined) {
			// Its page closed (a popup closes itself once it is done), or the
			// person closed it: said, never a command on another tab instead.
			this.current = undefined;
			throw new Refusal(
				"使っていたタブは閉じた (ポップアップは終わると自分で閉じる)。'devhub --tell browser tabs' で開いているタブを見て、--tab N で選ぶ。",
			);
		}
		const tab = own ?? this.browser.activeTab();
		if (tab === undefined)
			throw new Refusal(
				"ワークスペースのブラウザに開いているタブがない。'devhub --tell browser navigate <url>' か 'tabs new' で開く。",
			);
		this.current = tab.id;
		return tab;
	}

	/** Run one verb for an Agent. */
	async run(
		command: BrowserCommand,
		caller: DriverCaller,
	): Promise<DriverAnswer> {
		const answer = await act(
			this.browser,
			{
				agentId: caller.agentId,
				road: "cli",
				action: command.verb,
				...auditTarget(command),
				...(command.verb === "type" ? { textLength: command.text.length } : {}),
				...(command.verb === "fill-form"
					? {
							textLength: command.fields.reduce(
								(sum, one) => sum + one.value.length,
								0,
							),
						}
					: {}),
				label: describe(command),
				person: watches(command) ? "goes on" : "refused",
				free: browserCard(command).aboutItself === true,
			},
			async (doing) => {
				if (command.verb === "ask") return this.ask(command.text, caller.gone);
				if (command.verb === "run")
					return runBrowserScript(
						this,
						this.browser,
						command,
						caller,
						doing.unkept,
					);
				let tab: BrowserTab | undefined;
				const before = new Set(this.browser.tabs().map((one) => one.id));
				const answer = await this.untilDialog(
					this.dispatch(command, caller, {
						...doing,
						on: (acted) => {
							tab = acted;
							doing.on(acted);
						},
					}),
					() => tab,
					caller.agentId,
					command.verb,
				);
				const opened = this.opened(before);
				return opened === undefined
					? answer
					: { ...answer, message: `${answer.message}\n\n${opened}` };
			},
		);
		const words = this.browser.control.takeWords();
		return words === undefined
			? answer
			: {
					...answer,
					message: `${answer.message}\n\n${answerPart("マスターがブラウザを返したときの言葉", words)}`,
					data: { ...answer.data, handBackWords: words },
				};
	}

	/**
	 * `browser ask`, whose request lives exactly as long as the asking
	 * command waits on it: the command going away (`gone`: interrupted,
	 * killed, its connection closed) or this Agent's driver going (the
	 * Agent closed, `dispose`) withdraws it — the pane drops the question,
	 * and an orchestrator's `browser_handover` on it closes.
	 */
	private async ask(
		text: string,
		gone: AbortSignal | undefined,
	): Promise<DriverAnswer> {
		const control = this.browser.control;
		if (gone?.aborted === true)
			throw new NotTheAgentsTurn("頼む前に、頼んだコマンドが終わった。");
		const asked = control.ask(text);
		const withdraw = () => {
			control.withdrawAsk();
		};
		gone?.addEventListener("abort", withdraw, { once: true });
		this.asking = withdraw;
		let answer: GivenAnswer<HandoverWord>;
		try {
			answer = await asked;
		} finally {
			gone?.removeEventListener("abort", withdraw);
			if (this.asking === withdraw) this.asking = undefined;
		}
		if (answer.kind === "unanswered")
			throw new NotTheAgentsTurn(
				answer.why === "gone"
					? "待つのをやめたため、マスターへの頼みは取り下げた。"
					: "待っている間に、マスターがブラウザのペーンを閉じたか、このエージェントのブラウザの許可を (このエージェントか設定で) 外した (またはワークスペースが閉じられた)。",
			);
		if (answer.kind === "dismissed" || answer.word === "declined")
			throw new NotTheAgentsTurn(
				`マスターはできなかった: ${typedAnswer(answer) || NO_WORDS}`,
			);
		const tab = this.browser.activeTab();
		return {
			message: resultPart(
				`マスターがブラウザを返した。${tab === undefined ? "" : `\n\n${pageState(tab)}`}`,
			),
			data: {
				answer: "handed-back",
				...(tab === undefined ? {} : pageOf(tab)),
			},
		};
	}

	private async dispatch(
		command: BrowserCommand,
		caller: DriverCaller,
		doing: Doing,
	): Promise<DriverAnswer> {
		const acting = (tab: BrowserTab): void => {
			doing.on(tab);
		};
		switch (command.verb) {
			case "tabs-list":
				return this.tabsAnswer();
			case "tabs-new":
				return this.newTab(
					command.url,
					command.incognito,
					command.background,
					doing,
					command.container,
				);
			case "tabs-select":
				return this.selectTab(this.target(command.index), acting);
			case "tabs-close":
				return this.closeTab(this.target(command.index), doing);
			case "status":
				return this.status();
			case "log":
				return this.auditLog(caller.agentId);
			case "downloads":
				return this.downloadsAnswer(caller);
			case "cdp-endpoint":
			case "ask":
			case "run":
				throw new Error(`${command.verb} is answered by the browser host`);
			case "navigate":
				if (this.browser.tabs().length === 0 && command.tab === undefined) {
					return this.newTab(command.url, false, false, doing);
				}
				break;
			default:
				break;
		}
		const tab = this.target(command.tab);
		acting(tab);
		// A tab kept from the last run and not loaded yet is loaded first,
		// and the verb acts on its page once it has come (the one gate).
		await this.browser.ready(tab);
		const crashed = crashOf(tab);
		if (crashed !== undefined) {
			// No renderer to send a command to: one would wait for ever.
			// Said, with the one verb that brings it back, by Electron's own
			// hand: a page is followed (`log`) before it takes a command.
			if (command.verb !== "reload") throw crashedRefusal(crashed);
			if (!(await readAgain(tab.contents))) throw new Refusal(ANSWERS_A_FORM);
			return {
				message: resultPart(
					`${pageGoneWords(crashed)}タブのページを読み込み直している。読み込み終えたら ('wait-for') スナップショットを取り直す。`,
				),
				data: { reloaded: true, crashed },
			};
		}
		// A page waiting on its dialog takes nothing else: a command would
		// wait for ever (`pageDialogs.ts`). The dialog is answered first.
		const waiting = this.heldBy(tab);

		if (command.verb === "handle-dialog") {
			const answered = this.browser.answerDialog(
				tab,
				command.accept,
				command.promptText,
				"cli",
			);
			return this.answer(
				tab,
				`${dialogKindWords(answered.type)}${JSON.stringify(answered.message)} に${dialogAnswerWords(answered, command.accept, command.promptText)}。${answered.type === "beforeunload" && command.accept ? MAY_LEAVE_WORDS : ""}`,
				{ dialog: dialogData(answered), accepted: command.accept },
			);
		}
		if (waiting !== undefined && command.verb !== "close")
			throw new Refusal(dialogWaitingRefusal(waiting));
		const held = tab.mux.guard.locked() ? verbRefusal(command.verb) : undefined;
		if (held !== undefined)
			throw new NotAllowed(`${held}${tab.mux.guard.where()}`);
		const log = await this.log(tab);
		const { client, arrived } = log;
		switch (command.verb) {
			case "logins": {
				const { message, data } = await listLogins(
					this.fillContext(tab, caller, "cli"),
				);
				return { message: resultPart(message), data };
			}
			case "fill-login":
				return this.withPage(
					tab,
					await fillLogin(this.fillContext(tab, caller, "cli"), {
						...(command.user === undefined ? {} : { user: command.user }),
						...(command.usernameRef === undefined
							? {}
							: { usernameNode: refNode(command.usernameRef) }),
						...(command.passwordRef === undefined
							? {}
							: { passwordNode: refNode(command.passwordRef) }),
						otp: command.otp,
					}),
				);
			case "fill-secret":
				return this.withPage(
					tab,
					await fillSecret(
						this.fillContext(tab, caller, "cli"),
						refNode(command.ref),
						command.element,
						command.reference,
					),
				);
			case "navigate": {
				arrived.clear();
				const loaderId = await goTo(client, command.url);
				return this.answer(
					tab,
					// Said once the snapshot is taken: of the same moment as the
					// page's state under it.
					() =>
						navigatedWords({
							asked: command.url,
							url: tab.contents.getURL(),
							// None: a move within the document (a #fragment).
							arrived: loaderId === undefined || arrived.has(loaderId),
							loading: tab.contents.isLoading(),
						}),
					{},
				);
			}
			case "navigate-back":
			case "navigate-forward":
			case "reload": {
				const history = tab.contents.navigationHistory;
				if (command.verb === "navigate-back") {
					if (!history.canGoBack()) throw new Refusal("戻る先がない。");
					history.goBack();
				} else if (command.verb === "navigate-forward") {
					if (!history.canGoForward()) throw new Refusal("進む先がない。");
					history.goForward();
				} else await reload(client);
				return this.answer(
					tab,
					command.verb === "reload"
						? "読み込み直した。"
						: command.verb === "navigate-back"
							? "前のページに戻った。"
							: "次のページに進んだ。",
					{},
				);
			}
			case "snapshot":
				return this.answer(tab, undefined, {});
			case "click": {
				await clickElement(
					client,
					await nodeOf(client, command.ref),
					saidOf(command),
					{
						button: command.button,
						count: command.double ? 2 : 1,
						modifiers: command.modifiers.reduce(
							(bits, one) => bits | MODIFIER_BITS[one],
							0,
						),
					},
				);
				return this.answer(
					tab,
					`${saidOf(command)} を${command.double ? "ダブル" : ""}クリックした。`,
					{ ref: command.ref },
				);
			}
			case "hover": {
				await hoverElement(
					client,
					await nodeOf(client, command.ref),
					saidOf(command),
				);
				return this.answer(tab, `${saidOf(command)} にポインタを重ねた。`, {
					ref: command.ref,
				});
			}
			case "drag": {
				await dragElement(
					client,
					{
						node: await nodeOf(client, command.startRef),
						name: command.startElement ?? command.startRef,
					},
					{
						node: await nodeOf(client, command.endRef),
						name: command.endElement ?? command.endRef,
					},
				);
				return this.answer(
					tab,
					`${command.startElement ?? command.startRef} を ${command.endElement ?? command.endRef} へドラッグした。`,
					{},
				);
			}
			case "type": {
				const node = await nodeOf(client, command.ref);
				if (command.slowly) await typeKeys(client, node, command.text);
				else await fillElement(client, node, saidOf(command), command.text);
				if (command.submit) await pressKey(client, "Enter");
				return this.answer(
					tab,
					`${saidOf(command)} に ${String(command.text.length)} 文字を入力した${command.submit ? "あと Enter を押した" : ""}。`,
					{ ref: command.ref, length: command.text.length },
				);
			}
			case "press-key":
				await pressKey(client, command.key);
				return this.answer(tab, `${command.key} を押した。`, {
					key: command.key,
				});
			case "select-option": {
				const node = await nodeOf(client, command.ref);
				await chooseOptions(
					client,
					node,
					saidOf(command),
					command.values.map((value) => ({ value })),
				);
				return this.answer(
					tab,
					`${saidOf(command)} で ${command.values.map((one) => JSON.stringify(one)).join(", ")} を選んだ。`,
					{},
				);
			}
			case "fill-form": {
				for (const field of command.fields) {
					const node = await nodeOf(client, field.ref);
					if (field.type === "textbox" || field.type === "slider") {
						await fillElement(client, node, field.name, field.value);
					} else if (field.type === "combobox") {
						await chooseOptions(client, node, field.name, [
							{ value: field.value },
						]);
					} else
						await setChecked(client, node, field.name, field.value === "true");
				}
				return this.answer(
					tab,
					`${String(command.fields.length)} 個の欄を埋めた: ${command.fields.map((one) => one.name).join(", ")}。`,
					{},
				);
			}
			case "wait-for": {
				if (command.handedBack) {
					await this.browser.control.handedBack();
					return {
						message: resultPart("ブラウザはあなたのもの。"),
						data: { holder: "agent" },
					};
				}
				if (command.time !== undefined) {
					await later(command.time! * 1000);
				}
				const deadline = Date.now() + WAIT_MS;
				for (;;) {
					// A page that crashed while this waited is said as one,
					// not waited on: a command to it would never answer.
					const crashed = crashOf(tab);
					if (crashed !== undefined) throw crashedRefusal(crashed);
					const loaded = !command.load || !tab.contents.isLoading();
					// One that crashes while the page is read is said the same
					// way, not as the read's own refusal (`pageGoneWords`).
					// Asked of what the Agent may read of it, masked: a text that is
					// part of a secret's is not there.
					const body = handedOut.masked(
						(await pageText(client).catch((error: unknown) => {
							const gone = crashOf(tab);
							throw gone === undefined ? error : crashedRefusal(gone);
						})) ?? "",
					);
					const appeared =
						command.text === undefined || body.includes(command.text);
					const gone =
						command.textGone === undefined || !body.includes(command.textGone);
					if (loaded && appeared && gone) break;
					if (Date.now() >= deadline)
						throw new Refusal(
							`${timeLength(WAIT_MS)}待っても${!loaded ? "ページはまだ読み込み中" : command.text !== undefined && !appeared ? ` ${JSON.stringify(command.text)} はページにない` : ` ${JSON.stringify(command.textGone)} はページに残っている`}。`,
						);
					await later(100);
				}
				return this.answer(
					tab,
					command.text !== undefined
						? `${JSON.stringify(command.text)} がページにある。`
						: command.textGone !== undefined
							? `${JSON.stringify(command.textGone)} は消えた。`
							: command.load
								? "ページを読み込み終えた。"
								: `${String(command.time ?? 0)} 秒待った。`,
					{},
				);
			}
			case "take-screenshot":
				return this.screenshot(tab, client, command, caller);
			case "evaluate": {
				const value = await evaluate(
					tab,
					client,
					command.ref === undefined
						? { expression: `(${command.function})()` }
						: { function: command.function, ref: command.ref },
				);
				return {
					message: resultPart(resultShown(value)),
					data: { result: value ?? null },
				};
			}
			case "console-messages":
				return {
					message: resultPart(
						log.console.length === 0
							? "(コンソールの出力なし)"
							: log.console.join("\n"),
					),
					data: { messages: log.console },
				};
			case "network-requests": {
				const requests = [...log.network.values()];
				return {
					message: resultPart(
						requests.length === 0
							? "(リクエストなし)"
							: requests
									.map(
										(one) =>
											`[${one.method}] ${one.url}${one.status === undefined ? "" : ` => [${String(one.status)}]`}`,
									)
									.join("\n"),
					),
					data: { requests },
				};
			}
			case "file-upload": {
				if (!caller.local)
					throw new Refusal(
						"file-upload は DevHub のあるマシンのファイルを送るが、あなたはホストで動いている。先にファイルをこちらへコピーするか、マスターに頼む。",
					);
				// A ref still in the page, else the chooser the page holds.
				const node =
					command.ref === undefined
						? undefined
						: await nodeOf(client, command.ref);
				const files = await this.browser.sendFiles(tab, {
					paths: command.paths.map((one) =>
						isAbsolutePath(one) ? one : resolve(caller.cwd, one),
					),
					...(node === undefined ? {} : { node: { backendNodeId: node } }),
					...(caller.gone === undefined ? {} : { gone: caller.gone }),
				});
				return this.answer(
					tab,
					`${command.ref ?? "ページのファイル選択"} に ${String(files.length)} 個のファイルを送った: ${files.join(", ")}。`,
					{ files },
				);
			}
			case "close":
				return this.closeTab(tab, doing);
		}
		throw new Error("not a browser verb");
	}

	private async selectTab(
		tab: BrowserTab,
		acting: (tab: BrowserTab) => void,
	): Promise<DriverAnswer> {
		this.current = tab.id;
		this.browser.activate(tab.id);
		acting(tab);
		await this.browser.ready(tab);
		return this.tabsAnswer(
			`タブ ${String(this.browser.tabs().indexOf(tab))} を選んだ。`,
		);
	}

	/** Close a tab, and say which it was by the number the list had it under. */
	private closeTab(tab: BrowserTab, doing: Doing): DriverAnswer {
		doing.about(tab);
		const index = this.browser.tabs().indexOf(tab);
		this.browser.closeTab(tab.id);
		return this.tabsAnswer(`タブ ${String(index)} を閉じた。`);
	}

	private async newTab(
		url: string,
		incognito: boolean,
		background: boolean,
		doing: Doing,
		container?: string,
	): Promise<DriverAnswer> {
		const tab = await this.browser.openTab(url, {
			disposition: background ? "background" : "foreground",
			incognito,
			...(container === undefined ? {} : { named: container }),
			unkept: doing.unkept,
		});
		this.current = tab.id;
		doing.on(tab);
		return this.answer(
			tab,
			// Its page has loaded by now, or failed to; said of the same moment
			// as the page's state under it, as `navigate` is.
			() => {
				const at = `${keeps(tab.container) ? "" : `${containerWords(tab.container)} の`}タブ (${String(this.browser.tabs().indexOf(tab))}) を開いた。`;
				return tab.problem?.kind === "failed"
					? `${at}${url} は読み込めなかった: ${tab.problem.error}。`
					: `${at}${navigatedWords({
							asked: url,
							url: tab.contents.getURL(),
							arrived: true,
							loading: tab.contents.isLoading(),
						})}`;
			},
			containerFields(tab.container),
		);
	}

	private tabsAnswer(lead?: string): DriverAnswer {
		const open = this.browser.tabs();
		const tabs = open.map((tab, index) => ({
			index,
			// Listing loads nothing: one not loaded yet as it was kept.
			...pageOf(tab),
			...(tab.unloaded === undefined ? {} : { loaded: false as const }),
			current: tab.id === this.current,
			onScreen: this.browser.isOnScreen(tab),
			...containerFields(tab.container),
			...this.openedBy(tab),
		}));
		return {
			message: resultPart(
				`${lead === undefined ? "" : `${lead}\n`}### Open tabs\n${
					tabs.length === 0
						? "(なし)"
						: tabs
								.map(
									(one) =>
										`- ${String(one.index)}:${one.current ? " (使用中)" : ""}${one.onScreen ? " (画面に表示中)" : ""}${one.loaded === false ? ` (${TAB_NOT_LOADED}: 操作すると読み込む)` : ""}${one.incognito ? ` (${containerWords(open[one.index]!.container)})` : ""}${openedWords(one)} ${pageLink(one)}`,
								)
								.join("\n")
				}`,
			),
			data: { tabs },
		};
	}

	/**
	 * Who opened a page: a popup with features (a window of its own, which
	 * keeps its opener, `pagePolicy.ts` rule f) and the tab of its opener, by
	 * index; a tab a page opened, by its opener's index.
	 */
	private openedBy(tab: BrowserTab): OpenedBy {
		const tabs = this.browser.tabs();
		const opener =
			tab.openerId === undefined
				? -1
				: tabs.findIndex((one) => one.id === tab.openerId);
		return {
			...(inAPane(tab) ? {} : { popup: true as const }),
			...(opener < 0 ? {} : { opener }),
		};
	}

	/** The pages that opened while a verb ran (a popup, a link's new tab), said after its answer. */
	private opened(before: ReadonlySet<BrowserTabId>): string | undefined {
		const tabs = this.browser.tabs();
		const lines = tabs.flatMap((tab, index) =>
			before.has(tab.id) || tab.openerId === undefined
				? []
				: [
						`- ${String(index)}:${openedWords(this.openedBy(tab))} ${pageLink(pageOf(tab))} — --tab ${String(index)} で操作する`,
					],
		);
		return lines.length === 0
			? undefined
			: answerPart("Opened", lines.join("\n"));
	}

	private async status(): Promise<DriverAnswer> {
		const state = this.browser.control.state();
		const shown = this.browser
			.tabs()
			.filter((tab) => this.browser.isOnScreen(tab))
			.map((tab) => pageLink(pageOf(tab)));
		const grants = this.grants();
		const holder = state.off ? "off" : state.holder;
		const held =
			holder === "off"
				? "あなたには許可されていない"
				: holder === "person"
					? state.ask === undefined
						? "マスターが使っている (引き継いだ)"
						: `マスターが使っている。あなたの頼み: ${JSON.stringify(state.ask.text)}`
					: "あなたのもの";
		return {
			message: resultPart(
				`ワークスペースのブラウザ: ${held}。あなたへの許可: ${grantsLine(grants)} (届くもの: ${browserReach(grants)})。ページに送るファイル: ${grants.includes("send_files") ? `確かめずに送られる (${SENT_FROM})` : "マスターが一つずつ確かめるか、別のファイルを選ぶ"}。ページからのダウンロード: ${grants.includes("receive_files") ? `マスターに聞かずにワークスペースの ${AGENT_DOWNLOADS} に保存される` : "サイトごとにマスターが許可してから保存される"}。ログイン情報の入力: ${grants.includes("fill_logins") ? `頼める (browser logins で候補を見て fill-login。${EACH_FILL})` : `許可されていない (頼むには「${grantLabel("fill_logins")}」の許可が要る)`}。タブ ${String(this.browser.tabs().length)} 個${shown.length === 0 ? "" : `、画面に表示中: ${shown.join("、")}`}。CDP 接続 ${String(state.connections)} 本。`,
			),
			data: {
				grants,
				holder,
				...(state.ask === undefined ? {} : { ask: state.ask.text }),
				tabs: this.browser.tabs().length,
				connections: state.connections,
			},
		};
	}

	/**
	 * `browser downloads`: the downloads of agents' acts in this
	 * Workspace's browser (the person's own are not listed), oldest
	 * first — saved where, or why not.
	 */
	private downloadsAnswer(caller: DriverCaller): DriverAnswer {
		const all = this.browser.downloads();
		this.tellEnds(all);
		const where = caller.local
			? ""
			: "\nこれらのファイルはあなたのホストではなく DevHub のあるマシンにある。必要なものはマスターに頼む。";
		return {
			message: resultPart(
				`${
					all.length === 0
						? "このワークスペースのブラウザに、エージェントのダウンロードはない。"
						: all.map(downloadLine).join("\n")
				}${all.length === 0 ? "" : where}`,
			),
			data: {
				downloads: all.map((one) => ({
					path: one.path,
					url: one.url,
					state: one.state,
					received: one.received,
					total: one.total,
					...(one.failure === undefined ? {} : { failure: one.failure }),
					...(one.waiting === true ? { waiting: true } : {}),
				})),
			},
		};
	}

	/**
	 * The downloads this Agent has not been told the end of: each in
	 * progress, and each that ended since it was last told (then told).
	 */
	private downloadNews(): readonly BrowserDownload[] {
		const news = this.browser
			.downloads()
			.filter((one) => !this.toldDownloads.has(one.id));
		this.tellEnds(news);
		return news;
	}

	/** This Agent is told of `downloads` now: those that are over are not news to it again. */
	private tellEnds(downloads: readonly BrowserDownload[]): void {
		for (const one of downloads)
			if (one.state !== "progressing") this.toldDownloads.add(one.id);
	}

	private auditLog(agentId: AgentId): DriverAnswer {
		const lines = this.browser.audit.lines(agentId);
		return {
			message: resultPart(
				lines.length === 0
					? "ブラウザのログはまだ空。"
					: lines
							.map(
								(one) =>
									`${new Date(one.at).toISOString()} ${one.road} ${one.action}${one.count === undefined ? "" : ` ×${String(one.count)}`}${one.target === undefined ? "" : ` ${one.target}`}${one.textLength === undefined ? "" : ` (${String(one.textLength)} characters)`} ${one.outcome}${one.detail === undefined ? "" : `: ${one.detail}`}`,
							)
							.join("\n"),
			),
			data: { log: lines },
		};
	}

	/**
	 * A verb's answer, or — when the page opens a dialog while it runs (a
	 * click on a button that calls `confirm`) — the dialog. The page waits
	 * on it and the verb with it (Chromium answers nothing while a dialog
	 * blocks its page), so the Agent is told now, and answers it with
	 * `handle-dialog`; the verb finishes once the page goes on.
	 */
	private async untilDialog(
		work: Promise<DriverAnswer>,
		acted: () => BrowserTab | undefined,
		agentId: AgentId,
		verb: string,
	): Promise<DriverAnswer> {
		let off: () => void = () => undefined;
		const opened = new Promise<{ tab: BrowserTab; dialog: PageDialog }>(
			(resolve) => {
				off = this.browser.onDialog((tab, dialog) => {
					if (!dialogBlocks(dialog)) return;
					if (tab.id === acted()?.id || dialog.agentId === agentId)
						resolve({ tab, dialog });
				});
			},
		);
		try {
			const first = await Promise.race([
				work.then((answer) => ({ answer }) as const),
				opened.then((open) => ({ open }) as const),
			]);
			if ("answer" in first) return first.answer;
			// What the verb comes to after the answer is no one's to hear.
			work.catch(() => undefined);
			const { tab, dialog } = first.open;
			return {
				message: [
					resultPart(
						`${verb} の途中で、ページがダイアログを開いた。ページはその答えを待って止まっていて、${verb} の結果はまだない。答えたあと、スナップショットで確かめる。`,
					),
					pageState(tab),
					modalPart(dialogModalLine(dialog)),
				].join("\n\n"),
				data: {
					dialog: dialogData(dialog),
					...this.whereabouts(tab),
				},
			};
		} finally {
			off();
		}
	}

	/** A fill's outcome, with the page as every acting verb's answer says it. */
	private withPage(
		tab: BrowserTab,
		{ message, data }: DriverAnswer,
	): Promise<DriverAnswer> {
		return this.answer(tab, message, data);
	}

	/** The dialog a tab's page waits on, taking no command until it is answered. */
	private heldBy(tab: BrowserTab): PageDialog | undefined {
		const dialog = this.browser.dialog(tab);
		return dialog !== undefined && dialogBlocks(dialog) ? dialog : undefined;
	}

	/** The tab an answer is of, as its data has it: its number in the list, and its page. */
	private whereabouts(tab: BrowserTab) {
		return { tab: this.browser.tabs().indexOf(tab), ...pageOf(tab) };
	}

	/** The verb's result, then the page as it is now: Playwright MCP's answer. */
	private async answer(
		tab: BrowserTab,
		result: string | (() => string) | undefined,
		data: Record<string, unknown>,
	): Promise<DriverAnswer> {
		// A page waiting on its dialog draws and answers nothing: no
		// snapshot is asked of it, which would wait for ever.
		const dialog = this.browser.dialog(tab);
		const snapshot =
			this.heldBy(tab) !== undefined
				? `(スナップショットなし: ${PAGE_HELD_BY_DIALOG})`
				: await this.log(tab)
						.then((log) => pageSnapshot(log.client, tab.mux.guard))
						.catch(
							(failure: unknown) =>
								`(スナップショットなし: ${failureText(failure)})`,
						);
		const chooser = this.browser.fileChooser(tab);
		const modal = [
			...(dialog === undefined ? [] : [dialogModalLine(dialog)]),
			...(chooser === undefined
				? []
				: [
						`- [ファイル選択]: ページが${chooser.multiple ? "複数のファイル" : "ファイル"}を求めているが、ダイアログは出ていない — 'devhub --tell browser file-upload --path F' で送る${chooser.multiple ? " (ファイルごとに --path)" : ""}。${this.grants().includes("send_files") ? SENT_FROM : "マスターの承認後に送られる"}`,
					]),
		];
		const news = this.downloadNews();
		return {
			message: [
				...(result === undefined
					? []
					: [resultPart(typeof result === "function" ? result() : result)]),
				pageState(tab, snapshot),
				...(modal.length === 0 ? [] : [modalPart(modal.join("\n"))]),
				...(news.length === 0
					? []
					: [answerPart(DOWNLOADS_PART, news.map(downloadLine).join("\n"))]),
			].join("\n\n"),
			data: {
				...data,
				...(dialog === undefined ? {} : { dialog: dialogData(dialog) }),
				...(chooser === undefined
					? {}
					: { fileChooser: { multiple: chooser.multiple } }),
				...this.whereabouts(tab),
				snapshot,
			},
		};
	}

	private async screenshot(
		tab: BrowserTab,
		client: MuxClient,
		command: Extract<BrowserCommand, { verb: "take-screenshot" }>,
		caller: DriverCaller,
	): Promise<DriverAnswer> {
		const data = await capture(tab, client, command);
		if (!caller.local) {
			return {
				message: resultPart(
					`タブ ${String(this.browser.tabs().indexOf(tab))} のスクリーンショットを撮った。あなたはホストで動いているのでファイルには書いていない。'--json' でバイト列 (base64、"image") を得る。例: devhub --tell --json browser take-screenshot | jq -r .image | base64 -d > shot.png`,
				),
				data: { image: data, type: command.type, url: tab.contents.getURL() },
			};
		}
		const name =
			command.filename ??
			`page-${fileTime(new Date())}.${command.type === "jpeg" ? "jpeg" : "png"}`;
		const path = isAbsolutePath(name)
			? name
			: command.filename === undefined
				? join(tmpdir(), "devhub-browser", name)
				: resolve(caller.cwd, name);
		writeAgentFile(path, Buffer.from(data, "base64"), caller.folder);
		return {
			message: resultPart(
				`${saidOf(command) || (command.fullPage ? "ページ全体" : "表示領域")} のスクリーンショットを ${path} に保存した。見るにはそのファイルを読む。`,
			),
			data: { path, type: command.type, url: tab.contents.getURL() },
		};
	}
}

/**
 * What `navigate` says: the page the tab is on as it answers, and that it is
 * not the one asked for when the site sent it elsewhere (to sign in, say),
 * which is what an Agent has to notice. While the page is on its way that may
 * still change, so it says when to look again.
 */
export function navigatedWords(now: {
	readonly asked: string;
	/** The tab's page now. */
	readonly url: string;
	/** The page asked for (or where the site sent it) is the tab's now. */
	readonly arrived: boolean;
	readonly loading: boolean;
}): string {
	const where = !now.arrived
		? `${now.asked} を開いている途中で、ページはまだ切り替わっていない。`
		: spelledAddress(now.url) === spelledAddress(now.asked)
			? `${now.url} に移動した。`
			: `${now.asked} を開いたら ${now.url} に移った。`;
	return now.arrived && !now.loading
		? where
		: `${where}読み込みの途中なので、このあと別の URL に移ることもある: 'wait-for --load' で待ち (スクリーンショットの前など)、その答えの Page URL をもう一度見る。`;
}

/** Playwright MCP's page section. */
export function pageState(tab: BrowserTab, snapshot?: string): string {
	const { url, title } = pageOf(tab);
	return [
		"### Page state",
		`- ${PAGE_URL_LINE}: ${url}`,
		`- Page Title: ${title}`,
		...(snapshot === undefined
			? []
			: ["- Page Snapshot:", fencedCode(snapshot, "yaml")]),
	].join("\n");
}

/** The container a listed page is in, as its line's data has it. */
function containerFields(container: BrowserContainer): {
	readonly incognito: boolean;
	readonly container: number;
	readonly containerName?: string;
	readonly folder?: string;
} {
	const name = keeps(container)
		? FULL_SESSION_NAME
		: givenContainerName(container);
	return {
		incognito: !keeps(container),
		container: container.number,
		// What `--container` takes for it.
		...(name === undefined ? {} : { containerName: name }),
		...(container.kind === "local" ? { folder: container.folder } : {}),
	};
}

/** A page in a list's line: Playwright MCP's `[title] (url)`. */
const pageLink = ({ url, title }: PageAddress): string => `[${title}] (${url})`;

/** How a listed page was opened, in its line: ` (popup of 0)`, ` (opened by 0)`. */
function openedWords(one: OpenedBy): string {
	if (one.popup === true)
		return one.opener === undefined
			? " (ポップアップ)"
			: ` (${String(one.opener)} のポップアップ)`;
	return one.opener === undefined ? "" : ` (${String(one.opener)} から開いた)`;
}
