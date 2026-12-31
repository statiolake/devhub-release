/**
 * The Agents, as the browsers know them: what each may do, its view of its
 * Workspace's browser, its CLI driver, its CDP connections, what it asked of
 * the person (`docs/browser.md`, "What an Agent may do").
 */

import type { BrowserHostPorts, BrowserHost } from "./browserHost.js";
import { pageInFront } from "./types.js";
import { resultPart } from "../cli/answerPart.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import {
	browserRefusal,
	narrowed,
	usesBrowser,
	type AgentGrant,
	type BrowserGrant,
	type HeldGrants,
	NO_OWN_BROWSER,
} from "../../model/grants.js";
import { grantToggleName } from "../../model/commands.js";
import { GrantStore } from "../../model/grantStore.js";
import { act, logged } from "./agentAct.js";
import { AgentBrowser } from "./agentBrowser.js";
import type { AuditLog } from "./audit.js";
import { CdpEndpoint } from "./cdpEndpoint.js";
import { NotTheAgentsTurn, type BrowserAsk } from "./control.js";
import { BrowserDriver, type DriverCaller } from "./driver.js";
import { NotAllowed } from "./policy.js";
import {
	type DriverAnswer,
	browserCard,
	type BrowserCommand,
} from "./verbs.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";
import type { PageAddress } from "../../model/browserStates.js";

export interface BrowserAgentsPorts
	extends Pick<
		BrowserHostPorts,
		| "workspaceExists"
		| "workspaceOfAgent"
		| "workspaceFolder"
		| "agentName"
		| "defaultGrants"
		| "grantsChanged"
		| "credentials"
		| "handedOver"
		| "showBeside"
	> {
	/** Made when it has none yet. */
	readonly browser: BrowserHost["browser"];
	existing(workspaceId: WorkspaceId): WorkspaceBrowserImpl | undefined;
	readonly audit: AuditLog;
	showFront(workspaceId: WorkspaceId, focus: boolean): void;
	readonly publish: BrowserHost["publish"];
}

export interface BrowserAsker
	extends Pick<DriverCaller, "local" | "cwd" | "gone"> {
	/**
	 * Keeps a picture (`AgentPictures.write`). `containerGone`: undefined where
	 * the page's container is one that is kept.
	 */
	readonly keepPicture: (
		name: string,
		bytes: Uint8Array,
		containerGone: AbortSignal | undefined,
	) => string;
}

export interface BrowserAskOf
	extends Pick<BrowserAsk, "text" | "since">,
		/** The page in front of its Workspace's browser; "" when none. */
		PageAddress {
	readonly workspaceId: WorkspaceId;
}

export class BrowserAgents {
	private readonly agentGrants = new GrantStore<AgentGrant, AgentId>({
		defaults: () => this.ports.defaultGrants(),
		changed: (agentId, before, after) => {
			this.follow(agentId, before, after, "person");
		},
	});
	/** The settings' grants the Agents were last brought to (`settingsChanged`). */
	private settled: readonly AgentGrant[];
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

	grants(agentId: AgentId): readonly AgentGrant[] {
		return this.agentGrants.grants(agentId);
	}

	held(agentId: AgentId): HeldGrants<AgentGrant> {
		return this.agentGrants.held(agentId);
	}

	resetGrants(agentId: AgentId): void {
		this.agentGrants.reset(agentId);
	}

	setGrant(agentId: AgentId, grant: AgentGrant, on: boolean): void {
		this.agentGrants.set(agentId, grant, on);
	}

	/** `agents`: those there are. */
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
	 * What goes with the grants that went, whoever took them (`by`, which the
	 * closed connections are told).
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

	toggleGrant(agentId: AgentId, grant: AgentGrant): void {
		this.setGrant(agentId, grant, !this.grants(agentId).includes(grant));
	}

	/** `needed`: any container grant when undefined. */
	private refusal(agentId: AgentId, needed?: BrowserGrant): string {
		return browserRefusal(
			this.ports.agentName(agentId),
			needed,
			grantToggleName,
		);
	}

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

	async run(
		agentId: AgentId,
		command: BrowserCommand,
		caller: BrowserAsker,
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
							`${url}\nDevHub のブラウザへの、あなた専用の接続先です。Playwright の connectOverCDP (か Playwright MCP の --cdp-endpoint) でつなぐだけにしてください (${NO_OWN_BROWSER})。動かせるのはこのワークスペースのブラウザだけで、あなたに許可された範囲に限ります。マスターがあなたのコンテナの許可を取り消すと閉じます。`,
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
			keepPicture: (name, bytes, container) =>
				caller.keepPicture(
					name,
					bytes,
					this.ports.browser(workspaceId).containers.gone(container),
				),
			...(caller.gone === undefined ? {} : { gone: caller.gone }),
		});
		const using = driver.currentTab();
		const about = browserCard(command).aboutItself === true;
		if (!about && using !== undefined && !this.shownFor.has(agentId)) {
			this.shownFor.add(agentId);
			this.ports.showBeside(workspaceId, using, agentId);
		}
		return answer;
	}

	/**
	 * What the orchestrator's `browser_handover` reflects (`docs/orchestrator.md`,
	 * "Handing the browser to the person"). Never makes a browser.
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

	/** The person's 「できない」 on a `browser_handover`. */
	declineAsk(agentId: AgentId, since: number, words: string): boolean {
		const workspaceId = this.ports.workspaceOfAgent(agentId);
		if (workspaceId === undefined) return false;
		return (
			this.ports
				.existing(workspaceId)
				?.control.declineAsk(agentId, since, words) ?? false
		);
	}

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

	prune(agentIds: ReadonlySet<AgentId>): void {
		for (const agentId of new Set([
			...this.drivers.keys(),
			...this.views.keys(),
		]))
			if (!agentIds.has(agentId)) this.gone(agentId);
		// What the person set on an Agent goes with it, whatever it used.
		this.agentGrants.keepOnly(agentIds);
	}

	workspaceClosed(workspaceId: WorkspaceId): void {
		for (const [agentId, view] of this.views)
			if (view.workspaceId === workspaceId) this.views.delete(agentId);
	}
}
