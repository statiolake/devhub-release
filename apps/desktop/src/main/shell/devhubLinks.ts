/**
 * The `devhub:` links (`model/devhubLink.ts`) in main: copied, for a person
 * to put anywhere, and followed when they come from outside a page: another
 * app (`openFromUrl.ts`), a notification's click, an extension. A page
 * follows its own.
 *
 * A link is followed by the function a chip is
 * (`model/devhubLinkNavigation.ts`), so it is the same explicit move from
 * wherever it was clicked. One that leads nowhere is one notice,
 * `link_unavailable`, saying why.
 *
 * What a page's links ask of main, of any kind, is answered here too
 * (`answerLinkCalls`).
 */

import { raised } from "../../model/raised.js";
import { taskId } from "../../model/orchestrationIds.js";
import { quotedUrl } from "../../model/outsideLinks.js";
import { electron } from "../electron.js";
import { closedLine, closedLink } from "../../model/archive.js";
import {
	notALink,
	formatDevhubLink,
	isDevhubLink,
	linkToTarget,
	markdownDevhubLink,
	parseDevhubLink,
	parseExternalDevhubUrl,
	resolveDevhubLink,
	linkTargetName,
	type DevhubLink,
	type DevhubLinkKind,
	type LinkPlaces,
} from "../../model/devhubLink.js";
import {
	linkPlaces,
	navigateLink,
	type LinkNavigationPorts,
} from "../../model/devhubLinkNavigation.js";
import { agentId as parseAgentId, type AgentId } from "../../model/ids.js";
import {
	errorWireAt,
	NamedFailure,
	withDetail,
	failureText,
} from "../../model/failure.js";
import type { BrowserOpener } from "../../model/fileOpeners.js";
import {
	type ItemKindWire,
	LINK_CALLS,
	type LinkTarget,
} from "../../ipc/links.js";
import { COPIED_SHOWN_MS } from "../../model/noticeWords.js";
import { aliasedAgent, closedAgentLink } from "../../model/recentlyClosed.js";
import { credentialsMissing, readGitHubToken } from "./ghCli.js";
import { readItemKinds } from "./github.js";

import type { AppModel } from "../../model/appModel.js";
import type { UserIntent } from "../../model/intents.js";
import { type AppSnapshotWire, pageIntent } from "../../ipc/appShell.js";
import type { PersistedAppState } from "../../model/stateRecord.js";
import { answerCalls, type PageIpc } from "../pageIpc.js";
import type { BoardWire } from "../orchestrator/boardWire.js";
import type { OrchestratorService } from "../orchestrator/orchestratorService.js";
import type { LinkedFiles } from "./linkedFiles.js";
import type { Notices } from "./notices.js";
import type { OrchestratorHome } from "./orchestratorHome.js";
import type { RecentlyClosed } from "./recentlyClosed.js";

/**
 * Copy Link's notice: a condition, so it is the quiet kind and one
 * slot — copying again replaces it — taken down after `COPIED_SHOWN_MS`.
 */
const LINK_COPIED_CONDITION = "link_copied";

/** Why a link from outside names nothing open, by what it names. */
const LINK_NOT_FOUND: Readonly<Record<DevhubLinkKind, string>> = {
	agent: "このエージェントは開いていません。",
	workspace: "このワークスペースは開いていません。",
	file: "このファイルを含むワークスペースが開いていません。",
	task: "このタスクはありません。",
	escalation: "このエスカレーションはありません。",
	orchestrator: "Orchestrator がありません。",
	session: "このセッションを実行しているエージェントはありません。",
};

/** A link from outside that leads nowhere: one notice, and why. */
function linkUnavailable(detail: string): NamedFailure {
	return new NamedFailure(withDetail(errorWireAt("link_unavailable"), detail));
}

export interface DevhubLinksPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** What the window is drawn from: the places a link can name. */
	readonly snapshot: () => AppSnapshotWire;
	/** The Orchestrator, whose tasks and escalations a link can name. */
	readonly orchestrator: () => Pick<OrchestratorService, "closed"> & {
		readonly board: Pick<BoardWire, "wire">;
	};
	readonly notices: Pick<Notices, "report" | "resolve">;
	/** What is kept over a restart: the ids an Agent had, and what was closed. */
	readonly state: () => Pick<
		Readonly<PersistedAppState>,
		"agent_aliases" | "recently_closed"
	>;
	/** An intent, answered once everything it started has ended. */
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
	readonly openLinkedFile: LinkedFiles["openLinkedFile"];
	/** The session an Agent's CLI is running now. */
	readonly sessionNow: (agentId: AgentId) => Promise<string | undefined>;
	readonly queueReopen: RecentlyClosed["queueReopen"];
	/** Put DevHub in front of whatever the person was looking at. */
	readonly bringToFront: () => void;
}

/** The `devhub:` links a person copies, and one from outside a page followed. */
export class DevhubLinks {
	readonly #ports: DevhubLinksPorts;

	constructor(ports: DevhubLinksPorts) {
		this.#ports = ports;
	}

	/**
	 * Copy Link (`Cmd+Q Y`, the row menu): the `devhub:` link to a
	 * place on this Mac's clipboard — canonical, by id, so it goes on naming
	 * the same place, or as Markdown with the place's name — and a short
	 * notice saying what was copied. The notice is a quiet one (a condition
	 * that takes itself down: `COPIED_SHOWN_MS`), not a failure.
	 */
	async copyDevhubLink(text: string, markdown: boolean): Promise<void> {
		await this.copyText(this.devhubLinkText(text, markdown));
	}

	/** What Copy Link (or Copy Markdown Link) puts on a clipboard for a `devhub:` link: the window's, or a phone's. */
	devhubLinkText(text: string, markdown: boolean): string {
		const parsed = parseDevhubLink(text);
		if (!parsed.ok) throw notALink(text, parsed.problem);
		const found = resolveDevhubLink(parsed.link, this.#devhubLinkPlaces());
		const link = found.found ? linkToTarget(found.target) : parsed.link;
		return markdown
			? markdownDevhubLink(
					found.found ? linkTargetName(found.target) : "",
					link,
				)
			: formatDevhubLink(link);
	}

	/**
	 * `text` on this Mac's clipboard as it is, and Copy Link's notice saying
	 * so: a link's menu's Copy Link or Copy Path on a URL or a file
	 * (`shell/conversation/linkMenu.ts`), and `copyDevhubLink`'s copy.
	 */
	async copyText(text: string): Promise<void> {
		await electron.clipboard.writeText(text);
		clearTimeout(this.#linkCopiedTimer);
		// Copied again: a new toast, not the old one's words changed.
		this.#ports.notices.resolve(LINK_COPIED_CONDITION);
		this.#ports.notices.report({
			key: LINK_COPIED_CONDITION,
			summary: `コピーしました: ${text}`,
			level: "info",
		});
		this.#linkCopiedTimer = setTimeout(() => {
			this.#ports.notices.resolve(LINK_COPIED_CONDITION);
		}, COPIED_SHOWN_MS);
	}

	#linkCopiedTimer: ReturnType<typeof setTimeout> | undefined;

	/** What a link is resolved against in main: the projection and the board. */
	#devhubLinkPlaces(): LinkPlaces {
		return linkPlaces(
			this.#ports.snapshot(),
			this.#ports.orchestrator().board.wire(),
		);
	}

	/** The moves a link makes, through main's own dispatch: the page's, here. */
	#linkNavigationPorts(): LinkNavigationPorts {
		return {
			dispatch: async (intent) => {
				await this.#ports.dispatch(pageIntent(intent, "intent"));
				return undefined;
			},
			openLinkedFile: (workspaceId, path, range) =>
				this.#ports.openLinkedFile(workspaceId, path, range),
			sessionAgent: async (session) =>
				(await this.agentRunningSession(session)) ?? null,
		};
	}

	/**
	 * A `devhub:` link the system handed DevHub — a click in Slack, Notes or
	 * a browser, `open devhub:agent/…` (`main/shell/openFromUrl.ts`).
	 *
	 * The window comes to the front, then the link is followed the way a
	 * chip in DevHub is (`model/devhubLinkNavigation.ts`): the same intents,
	 * as an explicit move, so Back returns to where the window was. A link
	 * to an Agent that has been closed reopens it, resuming its session, when
	 * it can be (`openClosedAgentLink`). Anything else that leads nowhere is
	 * one notice, `link_unavailable`, saying why.
	 */
	async openDevhubUrl(url: string): Promise<void> {
		this.#ports.bringToFront();
		const parsed = parseExternalDevhubUrl(url);
		if (!parsed.ok)
			throw linkUnavailable(
				`${quotedUrl(url)} は DevHub のリンクとして読めません: ${parsed.problem}`,
			);
		const link = parsed.link;
		const places = this.#devhubLinkPlaces();
		const found = resolveDevhubLink(link, places);
		if (found.found) {
			await this.#followLink(link, () =>
				navigateLink(found.target, this.#linkNavigationPorts()),
			);
			return;
		}
		if (link.kind === "agent") {
			await this.#openClosedAgentLink(link, places);
			return;
		}
		// A task or escalation that closed: what it was (the archive).
		const closed =
			link.kind === "task" || link.kind === "escalation"
				? this.#ports.orchestrator().closed(link)
				: undefined;
		throw linkUnavailable(
			closed !== undefined
				? `${formatDevhubLink(link)}: ${closedLine(closed)} — 閉じたものは読むだけです`
				: `${formatDevhubLink(link)}: ${LINK_NOT_FOUND[link.kind]}`,
		);
	}

	/** A move a link makes, its failure said as the link's. */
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
	 * `devhub:agent/<id>` naming no open Agent.
	 *
	 * An Agent reopened since the link was written came back under a new id
	 * (`agent_aliases`): that one is selected. One that is closed and on
	 * Recently Closed is reopened at once, resuming its session — what the
	 * link asks for, and undone by closing it again — through the same
	 * reopen `Cmd+Q Shift+T` makes (`queueReopen`), which says what it could
	 * not bring back; then it is selected. One closed with its Workspace
	 * brings the Workspace back, which is undoing that close. One that cannot
	 * be resumed, or that DevHub no longer remembers, is said to be gone.
	 */
	async #openClosedAgentLink(
		link: Extract<DevhubLink, { kind: "agent" }>,
		places: LinkPlaces,
	): Promise<void> {
		const ports = this.#linkNavigationPorts();
		const selectIfOpen = async (id: string | undefined): Promise<boolean> => {
			if (id === undefined) return false;
			const open = resolveDevhubLink({ kind: "agent", agent: id }, places);
			if (!open.found) return false;
			await this.#followLink(link, () => navigateLink(open.target, ports));
			return true;
		};
		const decided = closedAgentLink(link.agent, {
			aliases: this.#ports.state().agent_aliases,
			stack: this.#ports.state().recently_closed,
			isOpen: (id) => this.#ports.model().agent(parseAgentId(id)) !== undefined,
		});
		if (decided.kind === "successor") {
			await selectIfOpen(decided.agentId);
			return;
		}
		if (decided.kind === "gone")
			throw linkUnavailable(`${formatDevhubLink(link)}: ${decided.reason}`);
		// Its session may be open already, in an Agent resumed by hand.
		if (await selectIfOpen(await this.agentRunningSession(decided.session)))
			return;
		const { entry, agent: closed } = decided;
		await this.#ports.queueReopen(() =>
			this.#ports.state().recently_closed.includes(entry) ? entry : undefined,
		);
		// The reopen said what went wrong, if anything did; what came back is
		// selected, as the link asked.
		const back = aliasedAgent(
			this.#ports.state().agent_aliases,
			closed.agent_id ?? link.agent,
		);
		if (
			back !== undefined &&
			this.#ports.model().agent(parseAgentId(back)) !== undefined
		)
			await this.#ports.dispatch({
				type: "select_context",
				context: { kind: "agent", agentId: parseAgentId(back) },
				reason: "explicit",
			});
	}

	/**
	 * The open Agent whose CLI is running `session` (its id, or a unique
	 * prefix of 4+ characters), if one is: what a `devhub:session` link shows.
	 */
	async agentRunningSession(session: string): Promise<string | undefined> {
		const agents = this.#ports
			.model()
			.workspaces.flatMap((workspace) => workspace.agents);
		const running = await Promise.all(
			agents.map(async (agent) => ({
				id: agent.id,
				session: await this.#ports.sessionNow(agent.id),
			})),
		);
		const exact = running.find((one) => one.session === session);
		if (exact !== undefined) return exact.id;
		if (session.length < 4) return undefined;
		const prefixed = running.filter((one) => one.session?.startsWith(session));
		return prefixed.length === 1 ? prefixed[0]!.id : undefined;
	}
}

/** What a page's links ask of main, each by the part that has it. */
export interface LinkCallParts {
	readonly links: DevhubLinks;
	readonly files: LinkedFiles;
	/** A web page or another scheme's link, opened as one clicked in `target`. */
	readonly openLink: (
		url: string,
		target: LinkTarget | undefined,
		where: BrowserOpener | undefined,
	) => Promise<void>;
	readonly openFileInBrowser: (
		path: string,
		where: BrowserOpener,
		target: LinkTarget,
	) => Promise<void>;
	/** A file the Orchestrator wrote of, by its path. */
	readonly openOrchestratorFile: OrchestratorHome["openFile"];
	readonly orchestrator: () => Pick<OrchestratorService, "closed">;
	readonly launchEnvironment: () => Readonly<Record<string, string>>;
}

/** Answers `LINK_CALLS`. */
export function answerLinkCalls(
	ipc: Pick<PageIpc, "handle" | "on">,
	parts: LinkCallParts,
): void {
	answerCalls(ipc, LINK_CALLS, {
		openLink: async (url, target, where) => {
			// A `devhub:` link is a place inside DevHub, never the system's to
			// open (`model/devhubLink.ts`); the page navigates it itself.
			if (isDevhubLink(url))
				throw new Error(`${url} is not a link to open outside DevHub`);
			await parts.openLink(url, target, where);
		},
		// None: the Orchestrator's files, on this Mac.
		openFileInBrowser: (path, where, target) =>
			parts.openFileInBrowser(path, where, target ?? {}),
		openLinkedFile: (workspaceId, path, range) =>
			parts.files.openLinkedFile(workspaceId, path, range),
		openOrchestratorFile: (path, range) =>
			parts.openOrchestratorFile(path, range),
		devhubSessionAgent: async (session) =>
			(await parts.links.agentRunningSession(session)) ?? null,
		devhubClosed: (kind, id) => {
			const one = parts
				.orchestrator()
				.closed(kind === "task" ? { kind, id: taskId(id) } : raised(kind, id));
			return one === undefined ? null : (closedLink(one) ?? null);
		},
		// Signed out, not known: the Sidebar says why.
		resolveItemKinds: async (items) => {
			const credentials = await readGitHubToken(parts.launchEnvironment());
			if (credentials.kind === "unauthenticated")
				return items.map((): ItemKindWire => "unknown");
			if (credentials.kind !== "token") throw credentialsMissing(credentials);
			return readItemKinds(items, credentials.token);
		},
		copyDevhubLink: (link, markdown) =>
			parts.links.copyDevhubLink(link, markdown),
		copyText: (text) => parts.links.copyText(text),
	});
}
