import type { PageId, AgentId, WorkspaceId } from "../../model/ids.js";
import type { AgentRoad, AuditLog } from "./audit.js";
import { type AgentControl, NotTheAgentsTurn } from "./control.js";
import {
	usesBrowser,
	type AgentGrant,
	type BrowserGrant,
} from "../../model/grants.js";
import type { PageFile } from "./pageFile.js";
import { PERSON_ANSWERS, type PageDialog } from "./pageDialogs.js";
import { navigationRefusal, NotAllowed } from "./policy.js";
import type {
	BrowserDownload,
	BrowserFileChooser,
	BrowserTab,
	FileInputRequest,
	WorkspaceBrowser,
	OpenTabOptions,
} from "./types.js";
import type { FileApproval, WorkspaceBrowserImpl } from "./workspaceBrowser.js";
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
 * A Workspace's browser as one of its Agents sees it: the one way in for its
 * roads, where its grants are held (`docs/browser.md`, "What an Agent may do").
 * The person's own roads use the browser itself.
 */
export class AgentBrowser implements WorkspaceBrowser {
	readonly control: AgentControl;

	constructor(
		private readonly browser: WorkspaceBrowserImpl,
		private readonly grants: () => readonly AgentGrant[],
		private readonly agent: FileApproval["agent"],
		/** Why it may not act; `needed` undefined: it has no container grant. */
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

	tab(id: PageId): BrowserTab | undefined {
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
	 * `full`, else its own of that name, made when it has none. A name with an
	 * owner (`<owner>:<name>`) must be its own.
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
	 * The container of a new tab. Whether it is kept is known before `container`
	 * makes it, or refuses.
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

	private privateFirst(): BrowserContainer {
		if (!this.has("private")) throw new NotTheAgentsTurn(this.refusal());
		return this.browser.containers.named(this.agent.id, "1");
	}

	activate(id: PageId): void {
		if (this.owns(id)) this.browser.activate(id);
	}

	closeTab(id: PageId): void {
		if (this.owns(id)) this.browser.closeTab(id);
	}

	private owns(id: PageId): boolean {
		return this.tab(id) !== undefined;
	}

	onTabAdded(listener: (tab: BrowserTab) => void): () => void {
		return this.browser.onTabAdded(this.ofVisible(listener));
	}

	onTabClosed(listener: (tab: BrowserTab) => void): () => void {
		return this.browser.onTabClosed(this.ofVisible(listener));
	}

	private ofVisible(listener: (tab: BrowserTab) => void) {
		return (tab: BrowserTab): void => {
			if (this.visible(tab)) listener(tab);
		};
	}

	/** Another Agent's, and the person's own, are none of its business. */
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
		// A dialog of a page the person drives is theirs alone to answer
		// (`docs/browser.md`).
		const open = this.browser.dialogs.of(tab);
		if (open !== undefined && open.agentId !== this.agent.id)
			throw new NotTheAgentsTurn(
				`このダイアログはあなたの操作で開いたものではない (マスターが操作しているページか、ほかのエージェントのページ)。${PERSON_ANSWERS}。`,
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

	private async ofFullSession<T>(run: () => Promise<T>): Promise<T> {
		if (!this.has("full_session"))
			throw new NotTheAgentsTurn(this.refusal("full_session"));
		return run();
	}

	touch(tab: BrowserTab, agentId: AgentId): void {
		this.browser.touch(tab, agentId);
	}
}
