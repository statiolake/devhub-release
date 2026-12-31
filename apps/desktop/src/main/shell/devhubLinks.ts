/**
 * The `devhub:` links (`model/devhubLink.ts`) in main: copied, for a person to
 * put anywhere, and followed when they come from outside a page: another app
 * (`openFromUrl.ts`), a notification's click, an extension. A page follows its
 * own.
 *
 * What a page's links ask of main, of any kind, is answered here too
 * (`answerLinkCalls`).
 */

import { putClipboardText } from "./clipboardText.js";
import {
	namedFailureAt,
	NamedFailure,
	failureText,
} from "../../model/failure.js";
import { quotedUrl } from "../../model/outsideLinks.js";
import { closedLine, closedLink } from "../../model/archive.js";
import {
	formatDevhubLink,
	isDevhubLink,
	linkToTarget,
	markdownDevhubLink,
	parseDevhubLink,
	parseExternalDevhubUrl,
	resolveDevhubLink,
	linkTargetName,
	type DevhubLink,
	type LinkPlaces,
	isArchived,
	linkRead,
	NOT_A_LINK,
} from "../../model/devhubLink.js";
import {
	linkPlaces,
	navigateLink,
	type LinkNavigationPorts,
} from "../../ipc/devhubLinkNavigation.js";
import { type AgentId, type SessionId } from "../../model/ids.js";
import { type ItemKindWire, LINK_CALLS } from "../../ipc/links.js";
import { COPIED_LABEL, COPIED_SHOWN_MS } from "../../model/noticeWords.js";
import { onlyNamed } from "../../model/idNames.js";
import { aliasedAgent, closedAgentLink } from "../../model/recentlyClosed.js";
import { tokenOf, readGitHubToken } from "./ghCli.js";
import { readItemKinds } from "./github.js";

import type { AppModel } from "../../model/appModel.js";
import { goTo } from "../../model/intents.js";
import { type AppSnapshotWire, pageIntent } from "../../ipc/appShell.js";
import type { BesidesModel } from "../../model/stateRecord.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import type { BoardWire } from "../orchestrator/boardWire.js";
import type { OrchestratorService } from "../orchestrator/orchestratorService.js";
import type { TaskStore } from "../orchestrator/taskStore.js";
import type { LinkedFiles } from "./linkedFiles.js";
import type { Notices } from "./notices.js";
import type { OrchestratorHome } from "./orchestratorHome.js";
import type { RecentlyClosed } from "./recentlyClosed.js";
import type { Operations } from "./operations.js";
import type { childEnvironment } from "./loginEnvironment.js";
import type { OpenSessions } from "./openSessions.js";
import type { PagesShown } from "./pagesShown.js";

/** Copy Link's notice: a condition, so it is the quiet kind and one slot. */
const LINK_COPIED_CONDITION = "link_copied";

function linkUnavailable(detail: string): NamedFailure {
	return namedFailureAt("link_unavailable", detail);
}

export interface DevhubLinksPorts {
	readonly model: () => AppModel;
	readonly snapshot: () => AppSnapshotWire;
	readonly orchestrator: () => Pick<OrchestratorService, "closedCalled"> & {
		readonly board: Pick<BoardWire, "wire">;
		readonly tasks: Pick<OrchestratorService["tasks"], "agentNow">;
	};
	readonly tasks: () => Pick<TaskStore, "followAgents">;
	readonly notices: Pick<Notices, "report" | "resolve">;
	readonly state: () => Pick<
		Readonly<BesidesModel>,
		"agent_aliases" | "recently_closed"
	>;
	readonly dispatch: Operations["dispatch"];
	readonly openLinkedFile: LinkedFiles["openLinkedFile"];
	readonly sessionNow: OpenSessions["now"];
	readonly reopenEntry: RecentlyClosed["reopenEntry"];
	readonly bringToFront: () => void;
}

export class DevhubLinks {
	readonly #ports: DevhubLinksPorts;

	constructor(ports: DevhubLinksPorts) {
		this.#ports = ports;
	}

	async copyDevhubLink(text: string, markdown: boolean): Promise<void> {
		await this.copyText(this.devhubLinkText(text, markdown));
	}

	/** What Copy Link (or Copy Markdown Link) puts on a clipboard for a `devhub:` link: the window's, or a phone's. */
	devhubLinkText(text: string, markdown: boolean): string {
		const read = linkRead(text, parseDevhubLink(text));
		const found = resolveDevhubLink(read, this.#devhubLinkPlaces());
		const link = found.kind === "ok" ? linkToTarget(found.value) : read;
		return markdown
			? markdownDevhubLink(
					found.kind === "ok" ? linkTargetName(found.value) : "",
					link,
				)
			: formatDevhubLink(link);
	}

	async copyText(text: string): Promise<void> {
		await putClipboardText(text);
		clearTimeout(this.#linkCopiedTimer);
		// Copied again: a new toast, not the old one's words changed.
		this.#ports.notices.resolve(LINK_COPIED_CONDITION);
		this.#ports.notices.report({
			key: LINK_COPIED_CONDITION,
			summary: `${COPIED_LABEL}: ${text}`,
			level: "info",
		});
		this.#linkCopiedTimer = setTimeout(() => {
			this.#ports.notices.resolve(LINK_COPIED_CONDITION);
		}, COPIED_SHOWN_MS);
	}

	#linkCopiedTimer: ReturnType<typeof setTimeout> | undefined;

	#devhubLinkPlaces(): LinkPlaces {
		return linkPlaces(
			this.#ports.snapshot(),
			this.#ports.orchestrator().board.wire(),
		);
	}

	#linkNavigationPorts(): LinkNavigationPorts {
		return {
			dispatch: async (intent) => {
				await this.#ports.dispatch(pageIntent(intent, "intent"));
				return undefined;
			},
			openLinkedFile: (workspaceId, path, range) =>
				this.#ports.openLinkedFile(workspaceId, path, range),
			sessionAgent: async (sessionId) =>
				(await this.agentRunningSession(sessionId)) ?? null,
		};
	}

	async openDevhubUrl(url: string): Promise<void> {
		this.#ports.bringToFront();
		const parsed = parseExternalDevhubUrl(url);
		if (parsed.kind === "refused")
			throw linkUnavailable(
				`${quotedUrl(url)} ${NOT_A_LINK}: ${parsed.refusal}`,
			);
		const link = parsed.value;
		const places = this.#devhubLinkPlaces();
		const found = resolveDevhubLink(link, places);
		if (found.kind === "ok") {
			await this.#followLink(link, () =>
				navigateLink(found.value, this.#linkNavigationPorts()),
			);
			return;
		}
		if (link.kind === "agent") {
			await this.#openClosedAgentLink(link, places);
			return;
		}
		const closed = isArchived(link)
			? this.#ports.orchestrator().closedCalled(link)
			: undefined;
		throw linkUnavailable(
			closed !== undefined
				? `${formatDevhubLink(link)}: ${closedLine(closed)} — 閉じたものは読むだけです`
				: `${formatDevhubLink(link)}: ${found.refusal}`,
		);
	}

	async #followLink(
		link: DevhubLink,
		move: () => Promise<void>,
	): Promise<void> {
		try {
			await move();
		} catch (error: unknown) {
			if (error instanceof NamedFailure) throw error;
			throw linkUnavailable(`${formatDevhubLink(link)}: ${failureText(error)}`);
		}
	}

	/**
	 * `devhub:agent/<id>` naming no open Agent: the one it came back as, or it
	 * reopened (`closedAgentLink`; `docs/orchestrator.md`), which is then
	 * selected.
	 */
	async #openClosedAgentLink(
		link: Extract<DevhubLink, { kind: "agent" }>,
		places: LinkPlaces,
	): Promise<void> {
		const ports = this.#linkNavigationPorts();
		const names = this.#namesSince(link.agent);
		const selectIfOpen = async (id: string | undefined): Promise<boolean> => {
			if (id === undefined) return false;
			const open = resolveDevhubLink({ kind: "agent", agent: id }, places);
			if (open.kind === "refused") return false;
			await this.#followLink(link, () => navigateLink(open.value, ports));
			return true;
		};
		if (await selectIfOpen(names.at(-1))) return;
		const decided = closedAgentLink(names, this.#ports.state().recently_closed);
		if (decided.kind === "gone")
			throw linkUnavailable(`${formatDevhubLink(link)}: ${decided.reason}`);
		// Its session may be open already, in an Agent resumed by hand.
		if (await selectIfOpen(await this.agentRunningSession(decided.session)))
			return;
		const { entry, agent: closed } = decided;
		await this.#ports.reopenEntry(entry);
		// The reopen said what went wrong, if anything did.
		const back = aliasedAgent(
			this.#ports.state().agent_aliases,
			closed.agent_id ?? link.agent,
		);
		if (back !== undefined && this.#ports.model().agent(back) !== undefined)
			await this.#ports.dispatch(goTo({ kind: "agent", agentId: back }));
	}

	/**
	 * What an Agent no open one of the name `name` was called since, oldest
	 * first, from `name` on: its task keeps the ids a resume took from it
	 * (`TaskAgent.ranAs`), `agent_aliases` those a reopen did. It ends at the
	 * first that is open, where one is.
	 */
	#namesSince(name: string): readonly string[] {
		const { tasks } = this.#ports.orchestrator();
		const names = [name];
		for (;;) {
			const last = names.at(-1)!;
			const next =
				tasks.agentNow(last) ??
				aliasedAgent(this.#ports.state().agent_aliases, last);
			if (next === undefined || names.includes(next)) return names;
			names.push(next);
			if (this.#ports.model().agent(next) !== undefined) return names;
		}
	}

	/**
	 * The open Agent that `name`, an id it had before a resume or a reopen or the
	 * first characters of one, names still: asked where `name` names no open one.
	 */
	agentNow(name: string): AgentId | undefined {
		const [, ...since] = this.#namesSince(name);
		const last = since.at(-1);
		return this.#ports.model().agents.find((one) => one.id === last)?.id;
	}

	/** What `agentNow`'s answers hang on, as `followAgents` last asked it. */
	#followed:
		| {
				readonly open: string;
				readonly aliases: BesidesModel["agent_aliases"];
		  }
		| undefined;

	/**
	 * What DevHub keeps of an Agent under an id it no longer has takes the one it
	 * goes by now: the places Back and Forward lead to, and the gates that wait on
	 * it. Asked at every save of the state, and worked out only when an Agent
	 * opened, took up a session or was reopened since: an answer reads every
	 * closed task. Answers whether Back and Forward moved.
	 */
	followAgents(): boolean {
		const model = this.#ports.model();
		const open = model.agents
			.map(({ id, session: sessionId }) => `${id} ${sessionId ?? ""}`)
			.join("\n");
		const { agent_aliases: aliases } = this.#ports.state();
		if (this.#followed?.open === open && this.#followed.aliases === aliases)
			return false;
		this.#followed = { open, aliases };
		const now = (id: AgentId): AgentId | undefined =>
			model.agent(id) === undefined ? this.agentNow(id) : undefined;
		this.#ports.tasks().followAgents(now);
		return model.followAgents(now);
	}

	/**
	 * The open Agent whose CLI is running `session` (named by its id,
	 * `onlyNamed`), if one is: what a `devhub:session` link shows.
	 */
	async agentRunningSession(
		sessionId: SessionId,
	): Promise<AgentId | undefined> {
		const agents = this.#ports.model().agents;
		const running = await Promise.all(
			agents.map(async (agent) => ({
				id: agent.id,
				session: await this.#ports.sessionNow(agent.id),
			})),
		);
		return onlyNamed(running, sessionId, (one) => one.session)?.id;
	}
}

export interface LinkCallParts {
	readonly links: DevhubLinks;
	readonly files: LinkedFiles;
	readonly openLink: PagesShown["openLink"];
	readonly openFileInBrowser: PagesShown["openFileInBrowser"];
	readonly openOrchestratorFile: OrchestratorHome["openFile"];
	readonly orchestrator: () => Pick<OrchestratorService, "closedCalled">;
	readonly launchEnvironment: typeof childEnvironment;
}

export function answerLinkCalls(ipc: PageAnswers, parts: LinkCallParts): void {
	answerCalls(ipc, LINK_CALLS, {
		openLink: async (url, target, where) => {
			if (isDevhubLink(url))
				throw new Error(`${url} is not a link to open outside DevHub`);
			await parts.openLink(url, target, where);
		},
		openFileInBrowser: (path, where, target) =>
			parts.openFileInBrowser(path, where, target ?? {}),
		openLinkedFile: (workspaceId, path, range) =>
			parts.files.openLinkedFile(workspaceId, path, range),
		openOrchestratorFile: (path, range) =>
			parts.openOrchestratorFile(path, range),
		devhubSessionAgent: async (sessionId) =>
			(await parts.links.agentRunningSession(sessionId)) ?? null,
		devhubAgentNow: (agentId) => parts.links.agentNow(agentId) ?? null,
		devhubClosed: (ref) => {
			const one = parts.orchestrator().closedCalled(ref);
			return one === undefined ? null : (closedLink(one) ?? null);
		},
		// Signed out, not known: the Sidebar says why.
		resolveItemKinds: async (items) => {
			const credentials = await readGitHubToken(parts.launchEnvironment());
			if (credentials.kind === "unauthenticated")
				return items.map((): ItemKindWire => "unknown");
			return readItemKinds(items, tokenOf(credentials));
		},
		copyDevhubLink: (link, markdown) =>
			parts.links.copyDevhubLink(link, markdown),
		copyText: (text) => parts.links.copyText(text),
	});
}
