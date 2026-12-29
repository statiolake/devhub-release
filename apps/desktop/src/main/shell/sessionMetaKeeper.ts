/**
 * Keeps `session-meta.json` (`model/sessionMeta.ts`) in step with the
 * Agents, so an Agent's name and metadata outlive it under the CLI session it
 * ran.
 *
 * - **On every save** (`sweep`): an Agent whose pairs or name changed since
 *   the sweep last saw it has them written down under its session — the one
 *   its CLI named (`sessionNamed`), else the one its record resumed
 *   (`resumedSession`). One whose CLI has named none yet is not asked: its
 *   CLI says so when it does (`sessionNamed`), which writes them down then.
 *   So they are there once it is stopped, and once it is closed (`closed`
 *   writes them again then).
 * - **An Agent started since DevHub did on a session something is kept of** —
 *   New Agent's earlier sessions, `/resume` in another worktree, `agent
 *   resume`, Reopen Closed — is given it back (`giveBack`; what, is
 *   `givenBack`'s to say); so is one that `/resume` went on with another in
 *   (`resumedIn`). An Agent of the state file DevHub started with was seen
 *   before (`seed`), by whoever renamed it or took its pairs, so it is not.
 * - **Listings** (`known`) read the index with the live Agents' own over it,
 *   and say which Agent runs a session now.
 * - **A stopped session's pairs** are set by `set`, checked as an Agent's
 *   are; a session an Agent runs now is refused, its pairs being the Agent's.
 */

import type { KnownSession } from "../../model/pastSession.js";
import { NO_META, withMeta, type AgentMeta } from "../../model/agentMeta.js";
import {
	isFollowedKind,
	type SessionNameKind,
	type AgentProfileKind,
} from "../../model/agentProfile.js";
import type { Agent } from "../../model/agent.js";
import type { AgentId, SessionId, AgentProfileId } from "../../model/ids.js";
import { modelOverride } from "../../model/agentModel.js";
import {
	givenBack,
	hasNoneOfItsOwn,
	type GivenBack,
} from "../../model/sessionMeta.js";
import { resumedSession } from "../agent/conversation/sessionArgs.js";
import type { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { Refusal } from "../../model/refusal.js";
import type { CliSession } from "../../model/draft.js";
import type { OpenSessions } from "./openSessions.js";
import type { AppModel } from "../../model/appModel.js";

export interface SessionMetaKeeperPorts {
	/** Every Agent open now. */
	agents(): readonly Agent[];
	/** Agent `agentId` runs `session` (`Agent.session`). */
	readonly runs: AppModel["setAgentSession"];
	/**
	 * The CLI session an Agent runs, as its CLI names it; undefined: not yet.
	 * Asked by `set` alone; everything else goes by `sessionNamed`.
	 */
	readonly sessionOf: OpenSessions["now"];
	/** Give an Agent what its session was known by (after the save that found it). */
	giveBack(agentId: AgentId, given: GivenBack): void;
	/**
	 * The configured profile's own arguments, to tell the model an Agent was
	 * given over them (`modelOverride`); undefined: no such profile now.
	 */
	profileArgs?(profileId: AgentProfileId): readonly string[] | undefined;
}

export class SessionMetaKeeper {
	/** The Agents whose session is known, each until the save after it is gone. */
	readonly #running = new Map<AgentId, Agent>();
	/** The Agents the sweep has seen, and what it last wrote for each. */
	readonly #swept = new Map<AgentId, string | undefined>();

	constructor(
		readonly index: SessionMetaFile,
		private readonly ports: SessionMetaKeeperPorts,
	) {}

	/** These Agents were there before anybody could start one on a session. */
	seed(agentIds: Iterable<AgentId>): void {
		for (const agentId of agentIds)
			if (!this.#swept.has(agentId)) this.#swept.set(agentId, undefined);
	}

	/** The model `agent` was given over its profile's own, if it was given one. */
	modelOf(agent: Agent): string | undefined {
		if (agent.profile.kind !== "claude") return undefined;
		return modelOverride(
			agent.profile.args,
			this.ports.profileArgs?.(agent.profile.id),
		);
	}

	sweep(): void {
		const agents = this.ports.agents();
		for (const agent of agents) {
			const kind = cliKind(agent.profile.kind);
			if (kind === undefined) continue;
			const resumed = resumedSession({ kind, args: agent.profile.args });
			// What its CLI named (`sessionNamed`) over what it was started on.
			if (resumed !== undefined && agent.session === undefined)
				this.#runs(agent, resumed);
			const seen = this.#swept.has(agent.id);
			if (
				!seen &&
				resumed !== undefined &&
				this.#givesBack(agent, kind, resumed)
			)
				continue;
			const now = signature(agent, this.modelOf(agent));
			if (seen && this.#swept.get(agent.id) === now) continue;
			this.#swept.set(agent.id, now);
			// None known: its CLI says so when it names one (`sessionNamed`),
			// which writes these down then.
			if (agent.session !== undefined) this.#write(agent, kind, agent.session);
		}
		const open = new Set<AgentId>(agents.map((agent) => agent.id));
		for (const kept of [this.#swept, this.#running])
			for (const agentId of [...kept.keys()])
				if (!open.has(agentId)) kept.delete(agentId);
	}

	/**
	 * Agent `agent`'s CLI named `session`, its first or another: known from
	 * now on, and its pairs and name written down under it. Another may be one
	 * something is kept of (`/resume`, which `resumedIn` tells of only once it
	 * is over): the Agent is given that back, and nothing is written over it.
	 * False when it was known already.
	 */
	sessionNamed(agent: Agent, session: SessionId): boolean {
		const kind = cliKind(agent.profile.kind);
		if (kind === undefined) return false;
		if (agent.session === session) return false;
		const another = agent.session !== undefined;
		this.#runs(agent, session);
		if (!another || !this.#givesBack(agent, kind, session))
			this.#write(agent, kind, session);
		return true;
	}

	/** An Agent is being closed on `session`: its pairs and name, written down. */
	closed(agent: Agent, session: SessionId | undefined): void {
		const kind = cliKind(agent.profile.kind);
		if (kind === undefined || session === undefined) return;
		this.#write(agent, kind, session);
	}

	/** `/resume` in a GUI Agent went on with `session`: it is given back what is kept of it. */
	resumedIn(agent: Agent, session: SessionId): void {
		const kind = cliKind(agent.profile.kind);
		if (kind === undefined) return;
		this.#runs(agent, session);
		this.#givesBack(agent, kind, session);
	}

	/**
	 * Give `agent` back what is kept of `session`; false: there is nothing for
	 * it. A name a person gave the Agent stays its own, and is the session's
	 * from now on.
	 */
	#givesBack(agent: Agent, kind: SessionNameKind, session: SessionId): boolean {
		const given = givenBack(this.index.of({ cli: kind, session }), agent);
		if (given === undefined) return false;
		if (agent.named) this.#write(agent, kind, session, given);
		// Seen as it will be: having it again is no change of the Agent's own.
		const then = signature(agent, this.modelOf(agent), given);
		if (this.#swept.get(agent.id) === then) return true;
		this.#swept.set(agent.id, then);
		this.ports.giveBack(agent.id, given);
		return true;
	}

	/** The session Agent `agentId` runs, with the CLI it is of: until the save after the Agent is gone. */
	cliSessionOf(agentId: AgentId): CliSession | undefined {
		const agent = this.#running.get(agentId);
		return agent?.session === undefined
			? undefined
			: { cli: agent.profile.kind, session: agent.session };
	}

	/** The sessions of `kind` something is kept of, or an Agent runs. */
	known(kind: SessionNameKind): Map<SessionId, KnownSession> {
		const known = new Map<SessionId, KnownSession>();
		for (const record of this.index.records)
			if (record.kind === kind)
				known.set(record.session, {
					...(record.named === true && record.name !== undefined
						? { name: record.name }
						: {}),
					meta: record.meta,
					...(record.managed === true ? { managed: true } : {}),
					...(record.model === undefined ? {} : { model: record.model }),
				});
		for (const agent of this.ports.agents()) {
			if (agent.session === undefined || agent.profile.kind !== kind) continue;
			const model = this.modelOf(agent);
			known.set(agent.session, {
				name: agent.name,
				meta: agent.meta,
				...(agent.managed ? { managed: true } : {}),
				...(model === undefined ? {} : { model }),
				liveAgentId: agent.id,
			});
		}
		return known;
	}

	/**
	 * Set (or, with undefined, remove) one pair of a session no Agent runs
	 * now; answers its pairs.
	 */
	async set(
		kind: AgentProfileKind,
		session: SessionId,
		key: string,
		value: string | undefined,
	): Promise<AgentMeta> {
		const cli = cliKind(kind);
		if (cli === undefined)
			throw new Refusal(
				`a ${kind} session has no metadata.`,
				`${kind} のセッションには情報を付けられません。`,
			);
		// Every Agent of the CLI asked which session it runs, so a live one is
		// never edited behind its back (its own pairs win on the next sweep).
		await Promise.all(
			this.ports
				.agents()
				.filter(
					(agent) => agent.profile.kind === cli && agent.session === undefined,
				)
				.map(async (agent) => {
					const found = await this.ports.sessionOf(agent.id);
					if (found !== undefined) this.#runs(agent, found);
				}),
		);
		for (const agent of this.ports.agents()) {
			if (agent.profile.kind === cli && agent.session === session)
				throw new Refusal(
					`session ${session} is agent ${agent.id}'s, running now: use 'agent meta ${agent.id}'.`,
					"このセッションは動いているエージェントのものです。エージェントのほうで変えてください。",
				);
		}
		const record = this.index.of({ cli, session });
		const meta = withMeta(record?.meta ?? NO_META, key, value);
		this.index.remember({ ...record, kind: cli, session, meta });
		return meta;
	}

	#runs(agent: Agent, session: SessionId): void {
		this.#running.set(agent.id, agent);
		this.ports.runs(agent.id, session);
	}

	/** `agent`'s pairs and name, written down under `session`; `carries`: what it is being given back. */
	#write(
		agent: Agent,
		kind: SessionNameKind,
		session: SessionId,
		carries: Pick<GivenBack, "meta" | "managed"> = agent,
	): void {
		const model = this.modelOf(agent);
		this.index.remember({
			kind,
			session,
			meta: carries.meta,
			...(carries.managed ? { managed: true } : {}),
			...(model === undefined ? {} : { model }),
			name: agent.name,
			...(agent.named ? { named: true } : {}),
		});
	}
}

function cliKind(kind: AgentProfileKind): SessionNameKind | undefined {
	return isFollowedKind(kind) ? kind : undefined;
}

/**
 * What the sweep compares to tell an Agent's pairs or name changed; `given`:
 * what it is being given back.
 */
function signature(
	agent: Agent,
	model: string | undefined,
	given?: GivenBack,
): string {
	const bare = hasNoneOfItsOwn(agent);
	return JSON.stringify([
		given === undefined || !bare ? agent.meta : given.meta,
		given?.name ?? agent.name,
		given?.name !== undefined || agent.named,
		agent.managed || given?.managed === true,
		model ?? null,
	]);
}
