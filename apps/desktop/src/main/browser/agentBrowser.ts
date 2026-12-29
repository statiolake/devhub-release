/** A Workspace's browser as one of its Agents sees it: the one way in for its roads. */

import type { BrowserTabId } from "../../model/browserTabId.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { type AgentRoad } from "./audit.js";
import type { AuditLog } from "./audit.js";
import { type AgentControl, NotTheAgentsTurn } from "./control.js";
import {
	usesBrowser,
	type AgentGrant,
	type BrowserGrant,
} from "../../model/grants.js";
import type { PageFile } from "./pageFile.js";
import type { PageDialog } from "./pageDialogs.js";
import { navigationRefusal, NotAllowed } from "./policy.js";
import type {
	BrowserDownload,
	BrowserFileChooser,
	BrowserTab,
	FileInputRequest,
	WorkspaceBrowser,
	OpenTabOptions,
} from "./types.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";
import {
	CONTAINER_NAME_RULE,
	FULL_SESSION,
	FULL_SESSION_NAME,
	inReach,
	isContainerName,
	keeps,
	takesNewTabs,
	type BrowserContainer,
} from "../../model/browserContainer.js";
import { Refusal } from "../../model/refusal.js";

const notYours = () => new NotAllowed("そのタブはあなたのものではない。");

/**
 * A Workspace's browser as one of its Agents sees it: its own containers'
 * tabs, and no other Agent's nor the person's secret ones. An Agent makes,
 * lists and drives containers in its own namespace only (`<agent>:<name>`:
 * several, for signing in as several accounts); a tab it opens goes in one
 * of them. A folder's local files' container is the Workspace's Agents' as
 * the folder is. Each container is in reach as the Agent's grants say
 * (`model/grants.ts`): the full-session container (the kept
 * profile, the person's real sign-ins) with Full Session, its own secret
 * containers with プライベート, a folder's local files with either. A
 * container out of reach: its tabs are not listed, in front, opened or
 * closed, and (the full session's) its cookies are neither read nor written:
 * what names one is refused, with the grant to ask for.
 * The person's own roads (the pane, the keys) use the browser itself and
 * are never held back.
 */
export class AgentBrowser implements WorkspaceBrowser {
	readonly control: AgentControl;

	constructor(
		private readonly browser: WorkspaceBrowserImpl,
		private readonly grants: () => readonly AgentGrant[],
		/** The Agent: its id, and how the Sidebar names it. */
		private readonly agent: { readonly id: AgentId; readonly label: string },
		/** Why it may not act, for want of `needed` (any container grant when undefined). */
		private readonly refusal: (needed?: BrowserGrant) => string = (needed) =>
			`not granted: ${needed ?? "full_session or private"}`,
	) {
		this.control = browser.control.forAgent(agent.id, () =>
			usesBrowser(this.grants()) ? undefined : this.refusal(),
		);
	}

	get workspaceId(): WorkspaceId {
		return this.browser.workspaceId;
	}

	private has(grant: BrowserGrant): boolean {
		return this.grants().includes(grant);
	}
	get audit(): AuditLog {
		return this.browser.audit;
	}

	private visible(tab: BrowserTab): boolean {
		// Its first page still loading: the person's, no Agent's yet.
		return this.browser.handedOut(tab) && this.inReach(tab);
	}

	private inReach(tab: BrowserTab): boolean {
		return inReach(tab.container, this.agent.id, this.grants());
	}

	tabs(): readonly BrowserTab[] {
		return this.browser.tabs().filter((tab) => this.visible(tab));
	}

	tab(id: BrowserTabId): BrowserTab | undefined {
		return this.tabs().find((one) => one.id === id);
	}

	activeTab(): BrowserTab | undefined {
		const front = this.browser.activeTab();
		return front !== undefined && this.visible(front) ? front : undefined;
	}

	isOnScreen(tab: BrowserTab): boolean {
		return this.browser.isOnScreen(tab);
	}

	ready(tab: BrowserTab): Promise<void> {
		// Loading already (shown, or reached by another road) is no reason
		// to refuse: it waits for that load.
		if (!this.inReach(tab)) return Promise.reject(notYours());
		return this.browser.ready(tab);
	}

	/**
	 * The container a name of the Agent's says: `full` the full session
	 * (Full Session only), else its own of that name (プライベート only),
	 * made when it has none. A name with an owner (`<owner>:<name>`) must be
	 * its own.
	 */
	private containerOf(named: string): BrowserContainer {
		if (named === FULL_SESSION_NAME) {
			if (!this.has("full_session"))
				throw new NotTheAgentsTurn(this.refusal("full_session"));
			return FULL_SESSION;
		}
		if (!this.has("private"))
			throw new NotTheAgentsTurn(this.refusal("private"));
		const at = named.lastIndexOf(":");
		if (at >= 0 && named.slice(0, at) !== this.agent.label)
			throw new NotAllowed(
				`${named} はあなたのコンテナではない。使えるのは自分のコンテナだけ (${this.agent.label}:<name>、または名前だけ)。`,
			);
		const name = named.slice(at + 1);
		if (!isContainerName(name)) throw new Refusal(CONTAINER_NAME_RULE);
		return this.browser.containers.named(this.agent.id, name);
	}

	/** Open a tab for the Agent, at an address it may go to (`navigationRefusal`). */
	async openTab(
		url: string,
		options: OpenTabOptions = {},
	): Promise<BrowserTab> {
		const place = this.placeFor(options);
		// Without プライベート there is no such tab, and a refusal is kept.
		if (this.has("private") && !place.kept) options.unkept?.();
		const refused = navigationRefusal(url);
		if (refused !== undefined) throw new NotAllowed(refused);
		if (options.incognito === true && !this.has("private"))
			throw new NotTheAgentsTurn(this.refusal("private"));
		return this.browser.openTab(url, {
			...(options.disposition === undefined
				? {}
				: { disposition: options.disposition }),
			container: place.container(),
		});
	}

	/**
	 * The container a new tab of the Agent's goes in: the one named; a fresh
	 * one of its own for `incognito`; else where its tab in front is; else the
	 * full session with Full Session, and its own first container without.
	 * Whether it is one that is kept is known before it is made, or refused,
	 * by `container`.
	 */
	private placeFor({
		named,
		incognito,
	}: Pick<OpenTabOptions, "incognito" | "named">): {
		readonly kept: boolean;
		readonly container: () => BrowserContainer;
	} {
		const own = (container: () => BrowserContainer) => ({
			kept: false,
			container,
		});
		const at = (container: BrowserContainer) => ({
			kept: keeps(container),
			container: () => container,
		});
		if (named === FULL_SESSION_NAME)
			return { kept: true, container: () => this.containerOf(named) };
		if (named !== undefined) return own(() => this.containerOf(named));
		if (incognito === true)
			return own(() => this.browser.containers.freshOf(this.agent.id));
		const front = this.activeTab()?.container;
		if (front !== undefined && takesNewTabs(front)) return at(front);
		return this.has("full_session")
			? at(FULL_SESSION)
			: own(() => this.privateFirst());
	}

	/** Its own first container, with プライベート; refused without it. */
	private privateFirst(): BrowserContainer {
		if (!this.has("private")) throw new NotTheAgentsTurn(this.refusal());
		return this.browser.containers.named(this.agent.id, "1");
	}

	activate(id: BrowserTabId): void {
		if (this.owns(id)) this.browser.activate(id);
	}

	closeTab(id: BrowserTabId): void {
		if (this.owns(id)) this.browser.closeTab(id);
	}

	private owns(id: BrowserTabId): boolean {
		return this.tab(id) !== undefined;
	}

	onTabAdded(listener: (tab: BrowserTab) => void): () => void {
		return this.browser.onTabAdded((tab) => {
			if (this.visible(tab)) listener(tab);
		});
	}

	onTabClosed(listener: (tab: BrowserTab) => void): () => void {
		return this.browser.onTabClosed((tab) => {
			if (this.visible(tab)) listener(tab);
		});
	}

	/** The downloads of this Agent's acts: another's, and the person's own, are none of its business. */
	downloads(): readonly BrowserDownload[] {
		return this.browser.downloads
			.all()
			.filter((one) => one.agentId === this.agent.id);
	}

	fileChooser(tab: BrowserTab): BrowserFileChooser | undefined {
		return this.visible(tab) ? this.browser.fileChooser(tab) : undefined;
	}

	dialog(tab: BrowserTab): PageDialog | undefined {
		return this.visible(tab) ? this.browser.dialogs.of(tab) : undefined;
	}

	answerDialog(
		tab: BrowserTab,
		accept: boolean,
		text: string | undefined,
		road: AgentRoad,
	): PageDialog {
		if (!this.visible(tab)) throw notYours();
		// A dialog of a page the person drives is theirs alone to answer:
		// an Agent with the full session sees it, and waits.
		const open = this.browser.dialogs.of(tab);
		if (open !== undefined && open.agentId !== this.agent.id)
			throw new NotTheAgentsTurn(
				"このダイアログはあなたの操作で開いたものではない (マスターが操作しているページか、ほかのエージェントのページ)。答えるのはマスターだけ: ペーンでの答えを待つ。",
			);
		return this.browser.dialogs.answer(tab, accept, text, {
			kind: "agent",
			agentId: this.agent.id,
			road,
		});
	}

	onDialog(
		listener: (tab: BrowserTab, dialog: PageDialog) => void,
	): () => void {
		return this.browser.dialogs.onOpened((tab, dialog) => {
			if (this.visible(tab)) listener(tab, dialog);
		});
	}

	sendFiles(
		tab: BrowserTab,
		request: FileInputRequest,
	): Promise<readonly string[]> {
		if (!this.visible(tab)) return Promise.reject(notYours());
		return this.browser.sendFilesAs(this.agent, tab, request);
	}

	allowFiles(
		tab: BrowserTab,
		paths: readonly string[],
	): Promise<readonly PageFile[]> {
		if (!this.visible(tab)) return Promise.reject(notYours());
		return this.browser.allowFilesAs(this.agent, tab, { paths });
	}

	cookies(): Promise<readonly Electron.Cookie[]> {
		return this.ofFullSession(() => this.browser.cookies());
	}

	clearSite(tab: BrowserTab, site: string): Promise<void> {
		return this.browser.clearSite(tab, site);
	}

	setCookies(cookies: readonly Electron.CookiesSetDetails[]): Promise<void> {
		return this.ofFullSession(() => this.browser.setCookies(cookies));
	}

	clearCookies(): Promise<void> {
		return this.ofFullSession(() => this.browser.clearCookies());
	}

	/** What is the full session's own: refused without Full Session. */
	private async ofFullSession<T>(run: () => Promise<T>): Promise<T> {
		if (!this.has("full_session"))
			throw new NotTheAgentsTurn(this.refusal("full_session"));
		return run();
	}

	/** This Agent acts on `tab`: it operates the page until its turn ends. */
	touch(tab: BrowserTab, agentId: AgentId): void {
		this.browser.touch(tab, agentId);
	}
}
