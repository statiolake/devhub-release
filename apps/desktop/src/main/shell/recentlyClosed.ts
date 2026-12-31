/**
 * What was closed lately, and bringing it back (`docs/window-and-pages.md`,
 * "What was closed comes back").
 */

import type { CliSession } from "../../model/draft.js";
import { recordTakes } from "../../model/taskPresence.js";
import { oneAtATime } from "../../model/inTurn.js";
import { machineIdOf } from "../../model/machineId.js";
import type { StateBesidesModel } from "./savedState.js";
import { isFollowedKind } from "../../model/agentProfile.js";
import {
	type AgentId,
	type WorkspaceId,
	type SessionId,
} from "../../model/ids.js";
import {
	locationKey,
	workspaceLocation,
	type WorkspaceLocation,
	type RequestedLocation,
	workspaceAt,
} from "../../model/location.js";
import type { Agent, AgentSpot } from "../../model/agent.js";
import type { Workspace } from "../../model/workspace.js";
import {
	requestedLocation,
	type RequestedWorkspaceLocation,
} from "../../model/intents.js";
import { errorWords, NamedFailure, failureText } from "../../model/failure.js";
import { shellWindow } from "./shellWindow.js";
import { retryAction } from "./noticeBoard.js";
import { whileOnMachine } from "../runtime/machineHolds.js";
import { runtimeFor } from "../runtime/registry.js";
import { sessionPresent } from "../agent/conversation/resume.js";
import { sessionWorktree } from "./sessionWorktree.js";
import type { ResumeObstacle } from "../../model/resumeObstacle.js";
import {
	carriedInto,
	agentEntriesOf,
	closedEntryDetail,
	closedEntryLabel,
	closedPlaceLabel,
	rememberAlias,
	rememberClosed,
	restoreEntry,
	closedObstacleSaid,
	closedSession,
	withoutEntry,
	type ClosedAgentRecord,
	type ClosedEntryRecord,
	type ClosedPageRecord,
	type ClosedWorktreeRecord,
	RECENTLY_CLOSED_LABEL,
} from "../../model/recentlyClosed.js";
import type { WorktreeWanted } from "../../model/worktrees.js";
import type { AppModel } from "../../model/appModel.js";
import type { HomeOf } from "./snapshotWire.js";
import { isOwnSession } from "../../model/ownSessions.js";
import { type Notices, noticeAbout } from "./notices.js";
import { Refusal } from "../../model/refusal.js";
import { failureReason } from "../failureReason.js";
import type { AgentProfiles } from "./agentProfiles.js";
import type { AskedAgents } from "./askedAgent.js";
import type { LateServices } from "./lateServices.js";
import type { OpenSessions } from "./openSessions.js";
import { memberContext } from "../orchestrator/sessionContext.js";
import type { PageAddress } from "../../model/browserStates.js";
import type { WorktreeResumePorts } from "./worktreeResume.js";
import { openAgent } from "./openNamed.js";
import type { Operations } from "./operations.js";
import type { Panes } from "./panes.js";

export interface RecentlyClosedPorts {
	readonly model: () => AppModel;
	readonly saved: () => StateBesidesModel;
	/** The list has changed otherwise than by a close. */
	readonly listChanged: () => void;
	readonly notices: Notices;
	readonly homeOf: HomeOf;
	readonly leaving: OpenSessions["leaving"];
	/** What else is written down of an Agent that closes, on the session it was in. */
	readonly closing: (agent: Agent, sessionId: SessionId | undefined) => void;
	/**
	 * `Drafts.conversationGone`, written out: a link that `--tell` follows reads
	 * this class's types, and nothing it reaches may name the keeper of what is
	 * not sent (`drafts/drafts.guard.test.ts`).
	 */
	readonly conversationGone: (session: CliSession) => void;
	readonly dispatch: Operations["dispatch"];
	readonly openFolder: (
		location: RequestedWorkspaceLocation,
		worktree?: WorktreeWanted,
	) => Promise<WorkspaceId>;
	readonly configuredProfile: AgentProfiles["configured"];
	readonly sessionsProfile: WorktreeResumePorts["sessionsProfile"];
	readonly openPage: Panes["openAgain"];
	readonly services: LateServices;
	readonly askForAgent: AskedAgents["ask"];
}

/** Something about to be closed, to be remembered once it is. */
export interface Closing {
	readonly entry: ClosedEntryRecord;
	/** Its Agents whose conversation was not read in time (`Leaving.unread`), by name. */
	readonly unread: readonly string[];
}

/** What can never come back, and why: said, and the entry dropped. */
class ReopenRefused extends Refusal {}

const notStartedAgain = (agent: ClosedAgentRecord, obstacle: ResumeObstacle) =>
	new ReopenRefused(closedObstacleSaid(agent.display_name, obstacle));

function sessionKey({ cli, session }: CliSession): string {
	return `${cli} ${session}`;
}

export interface ClosedPane {
	readonly page: ClosedPageRecord;
	readonly label: string;
	readonly tab?: number;
}

const notReopened = (detail: string) =>
	noticeAbout("closed_not_reopened", detail);

const WORKTREE_WENT = "閉じたときにワークツリーを削除しており";

export class RecentlyClosed {
	readonly #ports: RecentlyClosedPorts;

	constructor(ports: RecentlyClosedPorts) {
		this.#ports = ports;
	}

	/**
	 * Reopens run one at a time, in the order asked: two quick presses bring
	 * back the newest and then the one before it, rather than racing each
	 * other for the same entry.
	 */
	readonly #reopening = oneAtATime();

	/**
	 * What each Agent brought back had with it, by its session, until it is
	 * closed again: its entry is off the stack before it starts, and a start
	 * that failed is tried again.
	 */
	readonly #reopened = new Map<string, readonly string[]>();

	async #closedAgentOf(
		agentId: AgentId,
	): Promise<{ readonly agent: ClosedAgentRecord; readonly unread: boolean }> {
		const agent = openAgent(this.#ports.model(), agentId);
		// What its row says as it is closed: it may be gone after the wait.
		const name = agent.name;
		const {
			sessionId: session,
			carries,
			unread,
		} = await this.#ports.leaving(agentId);
		if (session !== undefined)
			this.#reopened.delete(sessionKey({ cli: agent.profile.kind, session }));
		this.#ports.closing(agent, session);
		return {
			agent: {
				profile_id: agent.profile.id,
				profile_kind: agent.profile.kind,
				display_name: name,
				...(agent.named ? { named: true } : {}),
				...(session === undefined ? {} : { session }),
				agent_id: agentId,
				...(carries.length === 0 ? {} : { carries }),
			},
			unread: unread === true,
		};
	}

	carriedInto(on: CliSession): readonly string[] {
		return (
			this.#reopened.get(sessionKey(on)) ??
			carriedInto(this.#ports.saved().current.recently_closed, on)
		);
	}

	/**
	 * Nothing when it is not open, or is not the person's to reopen
	 * (`isOwnSession`).
	 */
	async closedAgentEntry(agentId: AgentId): Promise<Closing | undefined> {
		const workspace = this.#ports.model().workspaceForAgent(agentId);
		if (workspace === undefined) return undefined;
		const own = isOwnSession(this.#ports.model().agent(agentId)?.meta);
		// As it is closed: others may come and go in the wait.
		const spot = this.#ports.model().agentSpot(agentId);
		const { agent, unread } = await this.#closedAgentOf(agentId);
		// Nothing the person had open closed: one of DevHub's own ends with the
		// call that started it, and its session is among the others.
		if (own) return undefined;
		return {
			entry: {
				kind: "agent",
				closed_at: Date.now(),
				place: workspace.location,
				agent,
				...spot,
			},
			unread: unread ? [agent.display_name] : [],
		};
	}

	async closedWorkspaceEntry(
		workspaceId: WorkspaceId,
		worktree?: ClosedWorktreeRecord,
	): Promise<Closing | undefined> {
		const workspace = this.#ports.model().workspace(workspaceId);
		if (
			workspace === undefined ||
			workspaceId === this.#ports.model().scratchWorkspaceId
		) {
			return undefined;
		}
		const agents = await Promise.all(
			workspace.agents
				.filter(
					(agent) => agent.launch === undefined && !isOwnSession(agent.meta),
				)
				.map((agent) => this.#closedAgentOf(agent.id)),
		);
		return {
			entry: {
				kind: "workspace",
				closed_at: Date.now(),
				place: workspace.location,
				agents: agents.map(({ agent }) => agent),
				...(worktree === undefined ? {} : { worktree }),
			},
			unread: agents
				.filter(({ unread }) => unread)
				.map(({ agent }) => agent.display_name),
		};
	}

	/**
	 * Put one more closed thing on the stack. Not saved here: every close
	 * ends in a persist, which writes the state — this list with it. What may
	 * be missing when it comes back is said now that it has closed.
	 */
	rememberClosedEntry({ entry, unread }: Closing): void {
		if (unread.length > 0)
			this.#ports.notices.report({
				summary: `会話の記録を時間内に読み終えられないまま、${unread.map((name) => `「${name}」`).join("")}を閉じました。`,
				detail: `繰り返しか目標があった場合は、「${RECENTLY_CLOSED_LABEL}」から開き直しても戻らないことがあります。戻らなければ、開き直したあとでもう一度設定してください。`,
			});
		this.#ports
			.saved()
			.change("recently_closed", (was) => rememberClosed(was, entry));
	}

	#setRecentlyClosed(stack: ClosedEntryRecord[]): void {
		this.#ports.saved().changeNow("recently_closed", () => stack);
		this.#ports.listChanged();
	}

	/**
	 * The first of `pages` is the first to come back. Saved here: a page's close
	 * need not end in a persist.
	 */
	rememberPages(workspaceId: WorkspaceId, pages: readonly ClosedPane[]): void {
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace === undefined || pages.length === 0) return;
		const place = workspace.location;
		let stack = this.#ports.saved().current.recently_closed;
		for (const one of [...pages].reverse())
			stack = rememberClosed(stack, {
				kind: "page",
				closed_at: Date.now(),
				place,
				...one,
			});
		this.#setRecentlyClosed(stack);
	}

	webPages(workspaceId: WorkspaceId): readonly PageAddress[] {
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace === undefined) return [];
		const here = locationKey(workspace.location);
		return this.#ports
			.saved()
			.current.recently_closed.flatMap((entry) =>
				entry.kind === "page" &&
				entry.page.kind === "browser" &&
				locationKey(entry.place) === here
					? [{ url: entry.page.url, title: entry.label }]
					: [],
			);
	}

	#called(entry: ClosedEntryRecord): string {
		return closedEntryLabel(entry, this.#homeOf(entry.place));
	}

	#folderOf(place: RequestedLocation): string {
		return closedPlaceLabel(place, this.#homeOf(place));
	}

	#homeOf(place: RequestedLocation): string | undefined {
		return this.#ports.homeOf(workspaceLocation(place));
	}

	reopenClosed(): Promise<void> {
		return this.#queueReopen(
			() => this.#ports.saved().current.recently_closed[0],
		);
	}

	async openRecentlyClosed(): Promise<void> {
		const entries = [...this.#ports.saved().current.recently_closed];
		const now = Date.now();
		const chosen = await shellWindow().modals.choose({
			kind: "recently-closed",
			rows: entries.map((entry) => ({
				label: this.#called(entry),
				detail: closedEntryDetail(entry, now, this.#homeOf(entry.place)),
			})),
		});
		const entry = chosen === undefined ? undefined : entries[chosen];
		if (entry === undefined) return;
		await this.reopenEntry(entry);
	}

	/** By identity: the stack may have moved since the entry was shown. */
	reopenEntry(entry: ClosedEntryRecord): Promise<void> {
		return this.#queueReopen(() =>
			this.#ports.saved().current.recently_closed.includes(entry)
				? entry
				: undefined,
		);
	}

	#queueReopen(which: () => ClosedEntryRecord | undefined): Promise<void> {
		return this.#reopening(async () => {
			const entry = which();
			// Its machine is asked before a Workspace is on it.
			if (entry !== undefined)
				await whileOnMachine(machineIdOf(entry.place), () =>
					this.#reopenEntry(entry),
				);
		});
	}

	/**
	 * Once DevHub has started bringing the entry back, a failure is said and the
	 * entry is gone: what it could bring back is back.
	 */
	async #reopenEntry(entry: ClosedEntryRecord): Promise<void> {
		const index = this.#ports.saved().current.recently_closed.indexOf(entry);
		if (index < 0) return;
		this.#setRecentlyClosed(
			withoutEntry(this.#ports.saved().current.recently_closed, index),
		);
		const progress = { opened: false };
		try {
			const notes =
				entry.kind === "workspace"
					? await this.#reopenWorkspace(entry, progress)
					: entry.kind === "agent"
						? await this.#reopenAgent(entry, progress)
						: await this.#reopenPage(entry, progress);
			if (notes.length > 0) {
				this.#ports.notices.answer(
					notReopened(
						`${this.#called(entry)} を開き直しましたが、一部は戻りませんでした。${notes.join(" ")}`,
					),
				);
			}
		} catch (error: unknown) {
			const label = this.#called(entry);
			if (error instanceof ReopenRefused) {
				this.#ports.notices.answer(
					notReopened(
						`${label} はもう開き直せないため、${RECENTLY_CLOSED_LABEL}から外しました。${error.message}`,
					),
				);
				return;
			}
			if (!progress.opened) {
				this.#setRecentlyClosed(
					restoreEntry(
						this.#ports.saved().current.recently_closed,
						index,
						entry,
					),
				);
			}
			// The cause is the program's: the technical detail. What is left to
			// do is the button, where there is something to try again.
			this.#ports.notices.answer({
				...notReopened(
					progress.opened
						? `${label} は一部だけ開きました。`
						: `${label} は${RECENTLY_CLOSED_LABEL}に残っています。`,
				),
				technical: failureText(error),
				...(progress.opened
					? {}
					: {
							actions: [retryAction(() => this.reopenEntry(entry))],
						}),
			});
		}
	}

	#openWorkspaceAt(place: RequestedLocation): Workspace | undefined {
		return workspaceAt(this.#ports.model().workspaces, {
			machine: machineIdOf(place),
			root: place.path,
		});
	}

	/**
	 * A folder that is no longer there is refused; a machine that does not answer
	 * is a failure that may pass.
	 */
	async #openClosedPlace(
		place: RequestedLocation,
		progress: { opened: boolean },
		worktree?: ClosedWorktreeRecord,
	): Promise<WorkspaceId> {
		let location: WorkspaceLocation;
		try {
			location = workspaceLocation(place);
		} catch {
			throw new ReopenRefused("DevHub はその場所をもう読み取れません。");
		}
		const opening = requestedLocation(place);
		const runtime = runtimeFor(location);
		const kind = await runtime.stat(location.path);
		if (kind === "absent" && worktree !== undefined) {
			const id = await this.#openWorktreeAgain(opening, runtime, worktree);
			progress.opened = true;
			return id;
		}
		if (kind !== "directory") {
			// Which folder: what the entry is called says (`closedEntryLabel`).
			throw new ReopenRefused(
				kind === "absent"
					? "フォルダが削除されたか移動されています。"
					: "その場所はもうフォルダではありません。",
			);
		}
		progress.opened = true;
		return this.#ports.openFolder(opening);
	}

	/**
	 * What can never work — the repository gone, the path taken by something else
	 * — is a refusal; anything else (a host that did not answer) is a failure the
	 * entry survives.
	 */
	async #openWorktreeAgain(
		opening: RequestedWorkspaceLocation,
		runtime: ReturnType<typeof runtimeFor>,
		worktree: ClosedWorktreeRecord,
	): Promise<WorkspaceId> {
		if ((await runtime.stat(worktree.repository)) !== "directory") {
			throw new ReopenRefused(
				`${WORKTREE_WENT}、作り直すための元のリポジトリ（${worktree.repository}）もなくなっています。`,
			);
		}
		try {
			return await this.#ports.openFolder(
				opening,
				sessionWorktree(worktree.repository, {
					path: opening.path,
					branch: worktree.branch,
				}),
			);
		} catch (error: unknown) {
			if (
				error instanceof NamedFailure &&
				error.wire.code === "workspace_unavailable"
			) {
				throw new ReopenRefused(
					`${WORKTREE_WENT}、${worktree.branch} で作り直せませんでした: ${errorWords(error)}`,
				);
			}
			throw error;
		}
	}

	async #reopenWorkspace(
		entry: Extract<ClosedEntryRecord, { kind: "workspace" }>,
		progress: { opened: boolean },
	): Promise<string[]> {
		const open = this.#openWorkspaceAt(entry.place);
		if (open !== undefined) {
			progress.opened = true;
			await this.#ports.dispatch({
				kind: "select_context",
				context: { kind: "workspace", workspaceId: open.id },
			});
			let stack = this.#ports.saved().current.recently_closed;
			for (const agent of agentEntriesOf(entry).reverse()) {
				stack = rememberClosed(stack, agent);
			}
			this.#setRecentlyClosed(stack);
			return [];
		}
		const workspaceId = await this.#openClosedPlace(
			entry.place,
			progress,
			entry.worktree,
		);
		const notes: string[] = [];
		let first: AgentId | undefined;
		for (const agent of entry.agents) {
			try {
				const created = await this.#resumeClosedAgent(
					workspaceId,
					entry.place,
					agent,
				);
				first ??= created;
			} catch (error: unknown) {
				notes.push(
					error instanceof ReopenRefused
						? error.message
						: `「${agent.display_name}」を再び開始できませんでした: ${failureReason(error, `agent ${agent.display_name} was not started again`)}`,
				);
			}
		}
		if (first !== undefined) {
			await this.#ports.dispatch({
				kind: "select_context",
				context: { kind: "agent", agentId: first },
			});
		}
		return notes;
	}

	async #reopenAgent(
		entry: Extract<ClosedEntryRecord, { kind: "agent" }>,
		progress: { opened: boolean },
	): Promise<string[]> {
		// Asked before anything is opened: an Agent that cannot come back
		// does not reopen its folder on the way to saying so.
		const resumable = closedSession(entry.agent);
		if (resumable.kind === "refused")
			throw notStartedAgain(entry.agent, resumable.refusal);
		const open = this.#openWorkspaceAt(entry.place);
		const workspaceId =
			open === undefined
				? await this.#openClosedPlace(entry.place, progress)
				: open.id;
		progress.opened = true;
		await this.#resumeClosedAgent(workspaceId, entry.place, entry.agent, {
			...(entry.row === undefined ? {} : { row: entry.row }),
			...(entry.tab === undefined ? {} : { tab: entry.tab }),
		});
		return [];
	}

	/**
	 * A file that is gone is refused rather than begun anew under its name; a
	 * terminal whose folder is gone starts in the Workspace's.
	 */
	async #reopenPage(
		entry: Extract<ClosedEntryRecord, { kind: "page" }>,
		progress: { opened: boolean },
	): Promise<string[]> {
		const runtime = runtimeFor(workspaceLocation(entry.place));
		let page = entry.page;
		if (page.kind === "editor" && page.path !== undefined) {
			if ((await runtime.stat(page.path)) === "absent")
				throw new ReopenRefused("ファイルが削除されたか移動されています。");
		} else if (page.kind === "terminal" && page.cwd !== undefined) {
			if ((await runtime.stat(page.cwd)) !== "directory")
				page = { kind: "terminal" };
		}
		const workspaceId =
			this.#openWorkspaceAt(entry.place)?.id ??
			(await this.#openClosedPlace(entry.place, progress));
		await this.#ports.dispatch({
			kind: "select_context",
			context: { kind: "workspace", workspaceId },
		});
		await this.#ports.openPage(workspaceId, page, entry.tab);
		return [];
	}

	async #resumeClosedAgent(
		workspaceId: WorkspaceId,
		place: RequestedLocation,
		agent: ClosedAgentRecord,
		at?: AgentSpot,
	): Promise<AgentId> {
		const resumable = closedSession(agent);
		if (resumable.kind === "refused")
			throw notStartedAgain(agent, resumable.refusal);
		if (this.#ports.configuredProfile(agent.profile_id) === undefined) {
			throw notStartedAgain(agent, {
				kind: "profile_gone",
				profile: agent.profile_id,
			});
		}
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace !== undefined && isFollowedKind(agent.profile_kind)) {
			const on = await this.#ports.sessionsProfile(place, agent.profile_id);
			if (
				!(await sessionPresent(on, workspace.root, resumable.value.sessionId))
			) {
				this.#ports.conversationGone({
					cli: agent.profile_kind,
					session: resumable.value.sessionId,
				});
				throw notStartedAgain(agent, {
					kind: "session_gone",
					cli: on.profile.displayName,
					folder: this.#folderOf(place),
				});
			}
		}
		const created = await this.#startAgain(
			workspaceId,
			agent,
			resumable.value.sessionId,
			at,
		);
		if (agent.agent_id !== undefined)
			this.#rememberAgentAlias(agent.agent_id, created);
		return created;
	}

	async #startAgain(
		workspaceId: WorkspaceId,
		agent: ClosedAgentRecord,
		sessionId: SessionId,
		at: AgentSpot | undefined,
	): Promise<AgentId> {
		// A task's member reopened goes on as that task's: its entry takes
		// the new id only once it runs, so its launch is told now.
		const task = this.#ports.services.tasks
			.tasks()
			.find((one) =>
				one.agents.some(
					(entry) =>
						recordTakes(
							entry,
							{ id: agent.agent_id, session: sessionId },
							(id) => this.#ports.model().agent(id) !== undefined,
						) !== undefined,
				),
			);
		this.#reopened.set(
			sessionKey({ cli: agent.profile_kind, session: sessionId }),
			agent.carries ?? [],
		);
		const created = await this.#ports.askForAgent(
			{
				workspaceId,
				profileId: agent.profile_id,
				resume: sessionId,
				...(agent.named === true ? { name: agent.display_name } : {}),
				...(at === undefined ? {} : { at }),
			},
			task === undefined ? undefined : memberContext(task),
		);
		await created.started;
		return created.id;
	}

	/**
	 * Saved now rather than with the next close: the person may follow the link
	 * they reopened it by before anything else is saved.
	 */
	#rememberAgentAlias(from: AgentId, to: AgentId): void {
		this.#ports
			.saved()
			.changeNow("agent_aliases", (was) => rememberAlias(was, from, to));
	}
}
