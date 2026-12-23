/**
 * What a CLI's session is known by in DevHub once the Agent that ran it is
 * gone: the name a person gave that Agent and its metadata, listed with the
 * session and given back to the Agent that goes on with it.
 *
 * The names' rules are `model/sessionNames.ts`'s and their list is
 * `state.json`'s; the metadata is `sessionMetaKeeper.ts`'s. Here the names
 * are kept in step with the Agents on every save, and both are given back.
 */

import type { StateBesidesModel } from "./savedState.js";
import {
	agentId as parseAgentId,
	type AgentId,
	type SessionId,
} from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import {
	type AgentProfileKind,
	isFollowedKind,
	type SessionNameKind,
} from "../../model/agentProfile.js";
import type { UserIntent } from "../../model/intents.js";
import { failureText } from "../../model/failure.js";
import type { Runtime } from "../runtime/runtime.js";
import { resumedSession } from "../agent/conversation/sessionArgs.js";
import type { ListingContext } from "../agent/conversation/resume.js";
import type { RepositoryWorktrees } from "../agent/conversation/sessionReading.js";
import { repositoryWorktrees } from "./sessionWorktree.js";
import { removedWorktreesOf } from "../../model/removedWorktrees.js";
import {
	rememberSessionName,
	sessionNameOf,
	type SessionNameRecord,
} from "../../model/sessionNames.js";
import type { GitCommand } from "./git.js";
import type { AppModel } from "../../model/appModel.js";
import type { Notices } from "./notices.js";
import type { KnownSession, SessionMetaKeeper } from "./sessionMetaKeeper.js";

/** The names kept, with `session`'s being `name` from now on. */
const namedNow =
	(kind: SessionNameKind, session: SessionId, name: string) =>
	(was: SessionNameRecord[]): SessionNameRecord[] =>
		rememberSessionName(was, { kind, session, name, at: Date.now() });

export interface SessionNamesPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** Where `session_names` is kept, beside the Agents and the worktrees removed. */
	readonly saved: () => StateBesidesModel;
	readonly notices: Notices;
	/** The metadata of the same sessions. */
	readonly sessionMeta: () => SessionMetaKeeper;
	/** An intent, answered once everything it started has ended. */
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
	readonly gitCommand: (runtime: Runtime) => Promise<GitCommand>;
	/** An Agent as the person knows it, to say which one a failure is of. */
	readonly agentCalled: (agentId: AgentId) => string;
}

/** What people named the sessions of their Agents' CLIs. */
export class SessionNames {
	readonly #ports: SessionNamesPorts;

	constructor(ports: SessionNamesPorts) {
		this.#ports = ports;
	}

	/**
	 * What a listing of `root`'s earlier sessions knows beyond the CLI's own
	 * store: the repository's worktrees, so another branch's sessions are
	 * listed with it, and what the Agents that ran them were named, or that
	 * run them now are called.
	 * A folder git says is in no repository lists its own; a git that cannot
	 * be asked (none on the machine, a refusal, a timeout) refuses the
	 * listing with its reason, in every list that reads through here, rather
	 * than leaving the other worktrees' sessions out without a word.
	 */
	async listingContext(
		runtime: Runtime,
		root: string,
		kind: AgentProfileKind,
	): Promise<ListingContext> {
		let repository: RepositoryWorktrees | undefined;
		try {
			repository = await repositoryWorktrees(
				await this.#ports.gitCommand(runtime),
				await runtime.realpath(root),
				(clone) =>
					removedWorktreesOf(
						this.#ports.saved().current.removed_worktrees,
						runtime.id,
						clone,
					),
			);
		} catch (error: unknown) {
			console.warn(`[sessions] ${failureText(error)}`);
			throw error;
		}
		const names = isFollowedKind(kind)
			? this.#sessionNames(kind)
			: new Map<string, string>();
		const known = isFollowedKind(kind)
			? this.#ports.sessionMeta().known(kind)
			: new Map<string, KnownSession>();
		return {
			...(repository === undefined ? {} : { repository }),
			// One an open Agent is on is that Agent's: it goes by what the
			// Agent is called everywhere, named by a person or not.
			nameOf: (session) => {
				const live = known.get(session)?.liveAgentId;
				const agent =
					live === undefined ? undefined : this.#ports.model().agent(live);
				return agent?.name ?? names.get(session);
			},
			metaOf: (session) => known.get(session),
		};
	}

	/**
	 * Every session of `kind`'s CLI a person-given name is known for: those
	 * written down (`state.session_names`), and the sessions the named Agents
	 * running now were started on, which win.
	 */
	#sessionNames(kind: SessionNameKind): Map<string, string> {
		const names = new Map<string, string>();
		for (const record of this.#ports
			.saved()
			.current.session_names.toReversed()) {
			if (record.kind === kind) names.set(record.session, record.name);
		}
		for (const workspace of this.#ports.model().workspaces) {
			for (const agent of workspace.agents) {
				if (!agent.named || agent.profile.kind !== kind) continue;
				const session = resumedSession(kind, agent.profile.args);
				if (session !== undefined) names.set(session, agent.name);
			}
		}
		return names;
	}

	/**
	 * The name to give back to an Agent started on `session`: the one
	 * `session_names` has, else a person-given one the meta index kept.
	 */
	#givenSessionName(
		kind: SessionNameKind,
		session: SessionId,
	): string | undefined {
		const indexed = this.#ports.sessionMeta().index.of(kind, session);
		return (
			sessionNameOf(this.#ports.saved().current.session_names, kind, session) ??
			(indexed?.named === true ? indexed.name : undefined)
		);
	}

	/**
	 * Set `meta`'s pairs and the managed flag on an Agent, after this save
	 * (each is an intent).
	 */
	restoreSessionMeta(
		agentId: AgentId,
		meta: Readonly<Record<string, string>>,
		managed: boolean,
	): void {
		queueMicrotask(() => {
			void (async () => {
				if (managed)
					// Its own failure: the metadata is given back all the same.
					await this.#ports
						.dispatch({
							type: "set_agent_managed",
							agentId,
							managed: true,
						})
						.catch(
							this.#ports.notices.sayFailure(
								`${this.#ports.agentCalled(agentId)} をオーケストレーターの管理下に戻す処理`,
							),
						);
				for (const [key, value] of Object.entries(meta)) {
					await this.#ports.dispatch({
						type: "set_agent_meta",
						agentId,
						key,
						value,
					});
				}
			})().catch(
				this.#ports.notices.sayFailure(
					`${this.#ports.agentCalled(agentId)} にセッションのメタデータを戻す処理`,
				),
			);
		});
	}

	/** Write down that `session` was the named Agent `name`'s. Saved with the next save. */
	rememberSessionName(
		kind: AgentProfileKind,
		session: SessionId,
		name: string,
	): void {
		if (isFollowedKind(kind))
			this.#ports
				.saved()
				.change("session_names", namedNow(kind, session, name));
	}

	/** The Agents the name sweep has seen, and the name it wrote down for each. */
	#sweptAgents: Map<AgentId, string | undefined> | undefined;

	/**
	 * The Agents of the state file DevHub started with, counted as seen before
	 * the first sweep. Told before every save; only the first is heard.
	 */
	seedSessionNames(): void {
		this.#sweptAgents ??= new Map(
			this.#ports
				.saved()
				.current.workspaces.flatMap((workspace) =>
					workspace.agents.map(
						(agent) => [parseAgentId(agent.agent_id), undefined] as const,
					),
				),
		);
	}

	/**
	 * Keep `session_names` in step with the Agents, on every save.
	 *
	 * Two things, both about Agents the sweep has not seen as they are now:
	 *
	 * - **A named Agent** has its session written down under its name: the
	 *   one its CLI named (`sessionNamed`), else the one its record resumed
	 *   (`resumedSession`). One whose CLI has named none yet is not asked:
	 *   `sessionNamed` writes it down when its CLI names one. Its close
	 *   writes it down again (`closed`), which catches the rest.
	 *   Nothing here asks an Agent's conversation anything.
	 * - **An Agent started on a session that had a name** — from New Agent's
	 *   earlier sessions, `/resume` in another worktree, `devhub` — is given
	 *   that name back, as Reopen Closed gives it back. Only an Agent started
	 *   since DevHub did: one that was already running when it started has
	 *   been seen by whoever renamed it or reset its name (`seedSessionNames`
	 *   counts the Agents of the state file as seen before the first sweep).
	 */
	sweepSessionNames(): void {
		const agents = this.#ports
			.model()
			.workspaces.flatMap((workspace) => workspace.agents);
		const swept = (this.#sweptAgents ??= new Map());
		for (const agent of agents) {
			const kind = agent.profile.kind;
			if (!isFollowedKind(kind)) continue;
			const resumed = resumedSession(kind, agent.profile.args);
			const seen = swept.has(agent.id);
			if (!seen && !agent.named && resumed !== undefined) {
				const name = this.#givenSessionName(kind, resumed);
				if (name !== undefined) {
					swept.set(agent.id, name);
					const agentId = agent.id;
					// After this save: a rename is an intent of its own.
					queueMicrotask(() => {
						void this.#ports
							.dispatch({
								type: "rename_agent",
								agentId,
								name: name,
							})
							.catch(
								this.#ports.notices.sayFailure(
									`${this.#ports.agentCalled(agentId)} にセッション名 ${name} を戻す処理`,
								),
							);
					});
					continue;
				}
			}
			const name = agent.named ? agent.name : undefined;
			if (seen && swept.get(agent.id) === name) continue;
			swept.set(agent.id, name);
			if (name === undefined) continue;
			// None known: `sessionNamed` writes the name down when its CLI
			// names one.
			const known = agent.session ?? resumed;
			if (known !== undefined) this.rememberSessionName(kind, known, name);
		}
		for (const agentId of [...swept.keys()]) {
			if (!agents.some((agent) => agent.id === agentId)) swept.delete(agentId);
		}
	}

	/**
	 * A GUI Agent's CLI named its session `session` — its first, or another
	 * after `/resume` (`ConversationRegistry.onSession`,
	 * `EngineClient.onSession`): the session-meta keeper knows it from now
	 * on and writes the Agent's pairs down under it, and a named Agent's name
	 * is written down for it. Once per session named; the save path never
	 * asks for it (`sweepSessionNames`).
	 */
	sessionNamed(agentId: AgentId, session: SessionId): void {
		const agent = this.#ports.model().agent(agentId);
		if (agent === undefined) return;
		const kind = agent.profile.kind;
		if (!isFollowedKind(kind)) return;
		if (!this.#ports.sessionMeta().sessionNamed(agent, session)) return;
		if (!agent.named) return;
		this.#ports
			.saved()
			.changeNow("session_names", namedNow(kind, session, agent.name));
	}

	/**
	 * An Agent closes on `session`: what the session is known by from now on,
	 * its name and its metadata, is written down.
	 */
	closed(agent: Agent, session: SessionId | undefined): void {
		// A named Agent's session keeps its name for the resume lists.
		if (agent.named && session !== undefined) {
			this.rememberSessionName(agent.profile.kind, session, agent.name);
		}
		// And its metadata, for 'session list --meta' and whoever goes on with it.
		this.#ports.sessionMeta().closed(agent, session);
	}

	/**
	 * After `/resume` in a GUI Agent: an Agent with no name of its own takes
	 * the name the session was given.
	 */
	async sessionResumedIn(agentId: AgentId, session: SessionId): Promise<void> {
		const agent = this.#ports.model().agent(agentId);
		const kind = agent?.profile.kind;
		if (agent === undefined) return;
		if (!isFollowedKind(kind)) return;
		const kept = this.#ports.sessionMeta().resumedIn(agent, session);
		if (kept !== undefined)
			this.restoreSessionMeta(agentId, kept.meta, kept.managed);
		if (agent.named) return;
		const name = this.#givenSessionName(kind, session);
		if (name === undefined) return;
		await this.#ports.dispatch({
			type: "rename_agent",
			agentId,
			name: name,
		});
	}
}
