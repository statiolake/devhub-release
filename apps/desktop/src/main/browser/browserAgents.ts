/**
 * The Agents, as the browsers know them: what each may do, its view of its
 * Workspace's browser, its CLI driver, its CDP connections, what it asked of
 * the person (`docs/browser.md`, "What an Agent may do").
 *
 * **What an Agent may do.** Its own grants — Full Session, プライベート,
 * ファイルを確かめずに送る (`model/grants.ts`), and the one that is not
 * the browser's (コマンドにシークレットを渡す, SSH を使う), kept with them as one
 * list — the settings' (each table's `agent_access`, none by default) as
 * they are now, and over them what the person gave or took on that Agent
 * alone (`GrantStore`). That is kept for this run, and for the Agent
 * while it is there (a restart keeps it); nowhere on disk. It is about
 * Agents only; the person opens any container whatever they say. A grant
 * that goes, goes the same way whoever took it, the person on the Agent or
 * a change of the settings (`follow`). An Agent
 * left with no container grant stops at once — a command of its in flight
 * is refused at its next step, a held CDP command of its is refused, its
 * CDP connections close, its `ask` is answered — and nothing else changes:
 * every tab, page and session stays as it is, and the person and the other
 * Agents go on. A container grant taken away closes its CDP connections
 * too, since one made before may hold that container's tabs
 * (`AgentBrowser`).
 */

import { pageInFront } from "./types.js";
import { resultPart } from "../cli/answerPart.js";
import type { BrowserTabId } from "../../model/browserTabId.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import {
	browserRefusal,
	narrowed,
	usesBrowser,
	type AgentGrant,
	type BrowserGrant,
	type HeldGrants,
} from "../../model/grants.js";
import { grantToggleName } from "../../model/commands.js";
import { GrantStore } from "../../model/grantStore.js";
import type { Credentials } from "../secrets/credentials.js";
import { act, logged } from "./agentAct.js";
import { AgentBrowser } from "./agentBrowser.js";
import type { AuditLog } from "./audit.js";
import { CdpEndpoint } from "./cdpEndpoint.js";
import { NotTheAgentsTurn, type BrowserAsk } from "./control.js";
import {
	BrowserDriver,
	type DriverAnswer,
	type DriverCaller,
} from "./driver.js";
import { NotAllowed } from "./policy.js";
import { browserCard, type BrowserCommand } from "./verbs.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";

export interface BrowserAgentsPorts {
	/** A Workspace's browser, made when it has none yet. */
	browser(workspaceId: WorkspaceId): WorkspaceBrowserImpl;
	/** A Workspace's browser, when it has one. */
	existing(workspaceId: WorkspaceId): WorkspaceBrowserImpl | undefined;
	readonly audit: AuditLog;
	workspaceExists(workspaceId: WorkspaceId): boolean;
	workspaceOfAgent(agentId: AgentId): WorkspaceId | undefined;
	/** A Workspace's folder on this machine; undefined for one on a host. */
	workspaceFolder(workspaceId: WorkspaceId): string | undefined;
	agentName(agentId: AgentId): string;
	/** What the settings let every Agent do, as they are now (`BrowserHostPorts`). */
	defaultGrants(): readonly AgentGrant[];
	/** An Agent's grants changed, or whose word one is: said where they are drawn (the snapshot). */
	grantsChanged(agentId: AgentId): void;
	/** The logins and secrets an Agent may ask to have filled. */
	credentials(): Credentials;
	/** No Agent operates the Workspace's pages any more. */
	handedOver(workspaceId: WorkspaceId): void;
	/** An Agent started using the browser at `tab`: shown beside its pane. */
	showBeside(
		workspaceId: WorkspaceId,
		tab: BrowserTabId,
		agentId: AgentId,
	): void;
	showFront(workspaceId: WorkspaceId, focus: boolean): void;
	publish(workspaceId: WorkspaceId): void;
}

/** An Agent's `browser ask` waiting on the person (`BrowserAgents.askOf`). */
export interface BrowserAskOf extends Pick<BrowserAsk, "text" | "since"> {
	readonly workspaceId: WorkspaceId;
	/** The page in front of its Workspace's browser; "" when none. */
	readonly url: string;
	readonly title: string;
}

export class BrowserAgents {
	/**
	 * Each Agent's grants (`GrantStore`, the store a terminal's grants are
	 * kept in too).
	 */
	private readonly agentGrants = new GrantStore<AgentGrant, AgentId>({
		defaults: () => this.ports.defaultGrants(),
		changed: (agentId, before, after) => {
			this.follow(agentId, before, after, "person");
		},
	});
	/** The settings' grants the Agents were last brought to (`settingsChanged`). */
	private settled: readonly AgentGrant[];
	/** A Workspace's browser as each of its Agents sees it (`AgentBrowser`), by Agent. */
	private readonly views = new Map<AgentId, AgentBrowser>();
	private readonly drivers = new Map<AgentId, BrowserDriver>();
	/** The Agents whose use of the browser was shown beside their pane once. */
	private readonly shownFor = new Set<AgentId>();
	readonly endpoint: CdpEndpoint;

	constructor(private readonly ports: BrowserAgentsPorts) {
		this.settled = ports.defaultGrants();
		this.endpoint = new CdpEndpoint({
			browserFor: (agentId) => {
				const workspaceId = ports.workspaceOfAgent(agentId);
				return workspaceId === undefined
					? undefined
					: this.agentBrowser(workspaceId, agentId);
			},
			version: {
				product: `Chrome/${process.versions.chrome ?? "0"}`,
				jsVersion: process.versions.v8,
			},
		});
	}

	/**
	 * What Agent `agentId` may do — with its Workspace's browser, and the
	 * grants beside it: the settings' as they are now, with what the person
	 * gave or took on it over them. The person is never held to it: they
	 * open any container, always.
	 */
	grants(agentId: AgentId): readonly AgentGrant[] {
		return this.agentGrants.grants(agentId);
	}

	/** What Agent `agentId` may do, with whose word each grant is. */
	held(agentId: AgentId): HeldGrants<AgentGrant> {
		return this.agentGrants.held(agentId);
	}

	/** Every grant of Agent `agentId` is the settings' again. */
	resetGrants(agentId: AgentId): void {
		this.agentGrants.reset(agentId);
	}

	/** Check or uncheck one of Agent `agentId`'s grants. */
	setGrant(agentId: AgentId, grant: AgentGrant, on: boolean): void {
		this.agentGrants.set(agentId, grant, on);
	}

	/**
	 * The settings changed: each of `agents`, the Agents there are, whose
	 * grants that changes is brought to them.
	 */
	settingsChanged(agents: Iterable<AgentId>): void {
		const before = this.settled;
		this.settled = this.ports.defaultGrants();
		if (before.join() === this.settled.join()) return;
		for (const agentId of agents) {
			const held = this.agentGrants.grants(agentId, before);
			const holds = this.grants(agentId);
			if (held.join() !== holds.join())
				this.follow(agentId, held, holds, "settings");
		}
	}

	/**
	 * What goes with Agent `agentId`'s grants going from `before` to `after`,
	 * whoever changed them (`by`, which its closed connections are told). Left with no container grant, it stops at once (a
	 * command in flight at its next step, a held one refused, its ask
	 * answered, a script stopped); a container grant taken away closes its
	 * CDP connections. Every tab, and the person's and other Agents' use of
	 * them, is untouched.
	 */
	private follow(
		agentId: AgentId,
		before: readonly AgentGrant[],
		after: readonly AgentGrant[],
		by: "person" | "settings",
	): void {
		const workspaceId = this.ports.workspaceOfAgent(agentId);
		const browser =
			workspaceId === undefined ? undefined : this.ports.existing(workspaceId);
		if (usesBrowser(before) && !usesBrowser(after)) {
			browser?.control.switchOff(agentId);
			// Its pages are not operated any more: the person's input goes there.
			if (
				workspaceId !== undefined &&
				browser !== undefined &&
				[...browser.operated().values()].includes(agentId)
			)
				this.ports.handedOver(workspaceId);
		}
		if (narrowed(before, after)) this.endpoint.revoke(agentId, by);
		// Its remembered approvals go with a grant to ask for them: a fill's,
		// a program's, its ssh's.
		if (
			(before.includes("fill_logins") && !after.includes("fill_logins")) ||
			(before.includes("secrets_for_programs") &&
				!after.includes("secrets_for_programs")) ||
			(before.includes("ssh") && !after.includes("ssh"))
		)
			this.ports.credentials().forget(agentId);
		if (workspaceId !== undefined) this.ports.publish(workspaceId);
		this.ports.grantsChanged(agentId);
	}

	/** The command line's: check a grant of Agent `agentId`'s, or uncheck it. */
	toggleGrant(agentId: AgentId, grant: AgentGrant): void {
		this.setGrant(agentId, grant, !this.grants(agentId).includes(grant));
	}

	/**
	 * What Agent `agentId` is told for want of `needed` (any container grant
	 * when undefined): what to ask the person for, by its own name.
	 */
	private refusal(agentId: AgentId, needed?: BrowserGrant): string {
		return browserRefusal(
			this.ports.agentName(agentId),
			needed,
			grantToggleName,
		);
	}

	/** A Workspace's browser as one of its Agents sees it. */
	private agentBrowser(
		workspaceId: WorkspaceId,
		agentId: AgentId,
	): AgentBrowser {
		let view = this.views.get(agentId);
		if (view === undefined) {
			const { ports } = this;
			view = new AgentBrowser(
				this.ports.browser(workspaceId),
				() => this.grants(agentId),
				{
					id: agentId,
					// As it is called now: a rename is the view's too.
					get label() {
						return ports.agentName(agentId);
					},
				},
				(needed) => this.refusal(agentId, needed),
			);
			this.views.set(agentId, view);
		}
		return view;
	}

	/**
	 * One `devhub --tell browser` verb, for an Agent: on its Workspace's
	 * browser, through its own driver.
	 */
	async run(
		agentId: AgentId,
		command: BrowserCommand,
		caller: Pick<DriverCaller, "local" | "cwd" | "gone">,
	): Promise<DriverAnswer> {
		const workspaceId = this.ports.workspaceOfAgent(agentId);
		if (workspaceId === undefined || !this.ports.workspaceExists(workspaceId))
			return logged(
				this.ports.audit,
				{ agentId, road: "cli", action: command.verb },
				() =>
					Promise.reject(
						new NotTheAgentsTurn(
							workspaceId === undefined
								? `エージェント ${agentId} はどのワークスペースにもいないので、DevHub のブラウザを使えません。何もしていません。ブラウザはワークスペースのもので、使えるのはそのワークスペースのエージェントだけです。ワークスペースで始めたエージェントから、もう一度実行してください。`
								: `ワークスペース ${workspaceId} はもう閉じているので、そのブラウザもありません。何もしていません。ブラウザが要るなら、そのワークスペースを開き直して始めたエージェントから実行してください。`,
						),
					),
			);
		const view = this.agentBrowser(workspaceId, agentId);
		if (command.verb === "cdp-endpoint")
			return act(
				view,
				{ agentId, road: "cli", action: command.verb, person: "goes on" },
				async () => {
					if (!caller.local)
						throw new NotAllowed(
							"CDP の接続先は DevHub が動いているマシンの中からしか使えず、あなたはホストで動いています。代わりに devhub --tell browser navigate <url> や devhub --tell browser snapshot など、browser のほかのコマンドを使ってください。どこからでも同じように動きます。",
						);
					const url = await this.endpoint.endpointFor(agentId);
					return {
						message: resultPart(
							`${url}\nDevHub のブラウザへの、あなた専用の接続先です。Playwright の connectOverCDP (か Playwright MCP の --cdp-endpoint) でつなぐだけにし、そのために Playwright を入れたり自分のブラウザを起動したりしないでください。動かせるのはこのワークスペースのブラウザだけで、あなたに許可された範囲に限ります。マスターがあなたのコンテナの許可を取り消すと閉じます。`,
						),
						data: { endpoint: url },
					};
				},
			);
		// The person is asked where they will see it: the tab in front's pane.
		if (command.verb === "ask" && !view.control.isOff())
			this.ports.showFront(workspaceId, false);
		let driver = this.drivers.get(agentId);
		if (driver === undefined) {
			driver = new BrowserDriver(
				view,
				() => this.grants(agentId),
				this.ports.credentials(),
			);
			this.drivers.set(agentId, driver);
		}
		const answer = await driver.run(command, {
			agentId,
			agentName: this.ports.agentName(agentId),
			local: caller.local,
			cwd: caller.cwd,
			folder: this.ports.workspaceFolder(workspaceId),
			...(caller.gone === undefined ? {} : { gone: caller.gone }),
		});
		// The Agent started using the browser: the person sees it beside
		// the Agent's pane, once; closed, it is not opened again.
		const using = driver.currentTab();
		const about = browserCard(command).aboutItself === true;
		if (!about && using !== undefined && !this.shownFor.has(agentId)) {
			this.shownFor.add(agentId);
			this.ports.showBeside(workspaceId, using, agentId);
		}
		return answer;
	}

	/**
	 * Agent `agentId`'s `browser ask` waiting on the person, if any: what it
	 * asked, since when, and the page in front of its Workspace's browser.
	 * The one fact the orchestrator's `browser_handover` reflects
	 * (`docs/orchestrator.md`, "Handing the browser to the person"): it is
	 * gone the moment the person hands back, declines, or switches the
	 * browser off for Agents. Never makes a browser.
	 */
	askOf(agentId: AgentId): BrowserAskOf | undefined {
		const workspaceId = this.ports.workspaceOfAgent(agentId);
		if (workspaceId === undefined) return undefined;
		const browser = this.ports.existing(workspaceId);
		const ask = browser?.control.state().ask;
		if (browser === undefined || ask === undefined || ask.agentId !== agentId)
			return undefined;
		return {
			text: ask.text,
			since: ask.since,
			workspaceId,
			...pageInFront(browser.activeTab()),
		};
	}

	/**
	 * The person's 「できない」 on a `browser_handover`: the ask Agent
	 * `agentId` made at `since` is declined with their words — never a later
	 * one. Answers whether that ask was still waiting.
	 */
	declineAsk(agentId: AgentId, since: number, words: string): boolean {
		const workspaceId = this.ports.workspaceOfAgent(agentId);
		if (workspaceId === undefined) return false;
		return (
			this.ports
				.existing(workspaceId)
				?.control.declineAsk(agentId, since, words) ?? false
		);
	}

	/**
	 * An Agent went: its driver and its CDP token go too, and its containers
	 * with every tab in them.
	 */
	gone(agentId: AgentId): void {
		this.drivers.get(agentId)?.dispose();
		this.drivers.delete(agentId);
		this.endpoint.revoke(agentId, "ended");
		this.shownFor.delete(agentId);
		this.agentGrants.forget(agentId);
		const view = this.views.get(agentId);
		this.views.delete(agentId);
		if (view !== undefined)
			this.ports.existing(view.workspaceId)?.closeOwned(agentId);
	}

	/** The Agents still open are `agents`: each other one went (`gone`). */
	prune(agents: ReadonlySet<AgentId>): void {
		for (const agentId of new Set([
			...this.drivers.keys(),
			...this.views.keys(),
		]))
			if (!agents.has(agentId)) this.gone(agentId);
		// What the person set on an Agent goes with it, whatever it used.
		this.agentGrants.keepOnly(agents);
	}

	/** A Workspace's browser closed: its Agents see it no more. */
	workspaceClosed(workspaceId: WorkspaceId): void {
		for (const [agentId, view] of this.views)
			if (view.workspaceId === workspaceId) this.views.delete(agentId);
	}
}
