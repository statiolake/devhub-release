/**
 * Keeps `session-meta.json` (`model/sessionMeta.ts`) in step with the
 * Agents, so an Agent's metadata outlives it under the CLI session it ran.
 *
 * - **On every save** (`sweep`): an Agent whose pairs or name changed since
 *   the sweep last saw it has them written down under its session — the one
 *   its CLI named (`sessionNamed`), else the one its record resumed
 *   (`resumedSession`). One whose CLI has named none yet is not asked: its
 *   CLI says so when it does (`sessionNamed`), which writes them down then.
 *   So they are there once it is stopped, and once it is closed (`closed`
 *   writes them again then).
 * - **An Agent started since DevHub did on a session with pairs** and none
 *   of its own — New Agent's earlier sessions, `agent resume`, Reopen
 *   Closed — is given them back (`restore`), the way `sweepSessionNames`
 *   gives a name back; `/resume` inside a GUI Agent says so (`resumedIn`).
 *   Not the mark of a session DevHub ran for itself (`resumedMeta`).
 *   An Agent of the state file DevHub started with was seen before
 *   (`seed`), so it is not.
 * - **Listings** (`known`) read the index with the live Agents' own pairs over
 *   it, and say which Agent runs a session now.
 * - **A stopped session's pairs** are set by `set`, checked as an Agent's
 *   are; a session an Agent runs now is refused, its pairs being the Agent's.
 */

import { NO_META, withMeta, type AgentMeta } from "../../model/agentMeta.js";
import {
	isFollowedKind,
	type SessionNameKind,
} from "../../model/agentProfile.js";
import type { Agent } from "../../model/agent.js";
import type { AgentId, SessionId } from "../../model/ids.js";
import { modelOverride } from "../../model/agentModel.js";
import { resumedMeta } from "../../model/ownSessions.js";
import { resumedSession } from "../agent/conversation/sessionArgs.js";
import type { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { Refusal } from "../../model/refusal.js";

export interface SessionMetaKeeperPorts {
	/** Every Agent open now. */
	agents(): readonly Agent[];
	/** Agent `agentId` runs `session` (`Agent.session`). */
	runs(agentId: AgentId, session: SessionId): void;
	/**
	 * The CLI session an Agent runs, as its CLI names it; undefined: not yet.
	 * Asked by `set` alone; everything else goes by `sessionNamed`.
	 */
	sessionOf(agentId: AgentId): Promise<SessionId | undefined>;
	/** Give an Agent these pairs and its managed flag (after the save that found them). */
	restore(agentId: AgentId, meta: AgentMeta, managed: boolean): void;
	/**
	 * The configured profile's own arguments, to tell the model an Agent was
	 * given over them (`modelOverride`); undefined: no such profile now.
	 */
	profileArgs?(profileId: string): readonly string[] | undefined;
}

export interface KnownSession {
	readonly meta?: AgentMeta;
	readonly managed?: boolean;
	/** The model it ran on over its profile's own (`model/agentModel.ts`). */
	readonly model?: string;
	/** The Agent running it now. */
	readonly liveAgentId?: AgentId;
}

export class SessionMetaKeeper {
	/** The Agents whose session is known, each until the save after it is gone. */
	readonly #running = new Map<string, Agent>();
	/** The Agents the sweep has seen, and what it last wrote for each. */
	readonly #swept = new Map<string, string | undefined>();

	constructor(
		readonly index: SessionMetaFile,
		private readonly ports: SessionMetaKeeperPorts,
	) {}

	/** These Agents were there before anybody could start one on a session. */
	seed(agentIds: Iterable<string>): void {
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
			const resumed = resumedSession(kind, agent.profile.args);
			// What its CLI named (`sessionNamed`) over what it was started on.
			if (resumed !== undefined && agent.session === undefined)
				this.#runs(agent, resumed);
			const seen = this.#swept.has(agent.id);
			if (
				!seen &&
				resumed !== undefined &&
				Object.keys(agent.meta).length === 0 &&
				!agent.managed
			) {
				const record = this.index.of(kind, resumed);
				if (record !== undefined) {
					const managed = record.managed === true;
					const meta = resumedMeta(record.meta);
					this.#swept.set(
						agent.id,
						signature(agent, this.modelOf(agent), meta, managed),
					);
					this.ports.restore(agent.id, meta, managed);
					continue;
				}
			}
			const now = signature(agent, this.modelOf(agent));
			if (seen && this.#swept.get(agent.id) === now) continue;
			this.#swept.set(agent.id, now);
			// None known: its CLI says so when it names one (`sessionNamed`),
			// which writes these down then.
			if (agent.session !== undefined) this.#write(agent, kind, agent.session);
		}
		const open = new Set<string>(agents.map((agent) => agent.id));
		for (const kept of [this.#swept, this.#running])
			for (const agentId of [...kept.keys()])
				if (!open.has(agentId)) kept.delete(agentId);
	}

	/**
	 * Agent `agent`'s CLI named `session` (its first, or another after
	 * `/resume`): known from now on, and its pairs and name written down
	 * under it. False when it was known already.
	 */
	sessionNamed(agent: Agent, session: SessionId): boolean {
		const kind = cliKind(agent.profile.kind);
		if (kind === undefined) return false;
		if (agent.session === session) return false;
		this.#runs(agent, session);
		this.#write(agent, kind, session);
		return true;
	}

	/** An Agent is being closed on `session`: its pairs and name, written down. */
	closed(agent: Agent, session: SessionId | undefined): void {
		const kind = cliKind(agent.profile.kind);
		if (kind === undefined || session === undefined) return;
		this.#write(agent, kind, session);
	}

	/**
	 * `/resume` in a GUI Agent went on with `session`: the pairs and the
	 * managed flag to give it, when it has neither of its own and the session
	 * has some.
	 */
	resumedIn(
		agent: Agent,
		session: SessionId,
	): { readonly meta: AgentMeta; readonly managed: boolean } | undefined {
		const kind = cliKind(agent.profile.kind);
		if (kind === undefined) return undefined;
		this.#runs(agent, session);
		const record = this.index.of(kind, session);
		if (
			record === undefined ||
			Object.keys(agent.meta).length > 0 ||
			agent.managed
		)
			return undefined;
		const managed = record.managed === true;
		const meta = resumedMeta(record.meta);
		this.#swept.set(
			agent.id,
			signature(agent, this.modelOf(agent), meta, managed),
		);
		return { meta, managed };
	}

	/** The session Agent `agentId` runs, with the CLI it is of: until the save after the Agent is gone. */
	cliSessionOf(
		agentId: string,
	): { readonly cli: string; readonly session: SessionId } | undefined {
		const agent = this.#running.get(agentId);
		return agent?.session === undefined
			? undefined
			: { cli: agent.profile.kind, session: agent.session };
	}

	/** The sessions of `kind` whose pairs or Agent are known. */
	known(kind: SessionNameKind): Map<string, KnownSession> {
		const known = new Map<string, KnownSession>();
		for (const record of this.index.records)
			if (record.kind === kind)
				known.set(record.session, {
					meta: record.meta,
					...(record.managed === true ? { managed: true } : {}),
					...(record.model === undefined ? {} : { model: record.model }),
				});
		for (const agent of this.ports.agents()) {
			if (agent.session === undefined || agent.profile.kind !== kind) continue;
			const model = this.modelOf(agent);
			known.set(agent.session, {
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
	 * now; answers its pairs. `given` is the person-given name the session is
	 * known by, for a session the index has no entry for yet.
	 */
	async set(
		kind: string,
		session: SessionId,
		key: string,
		value: string | undefined,
		given?: string,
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
		const record = this.index.of(cli, session);
		const meta = withMeta(record?.meta ?? NO_META, key, value);
		const name =
			record?.name !== undefined
				? { name: record.name, named: record.named === true }
				: given === undefined
					? undefined
					: { name: given, named: true };
		this.index.remember(
			cli,
			session,
			meta,
			name,
			record?.managed === true,
			record?.model,
		);
		return meta;
	}

	#runs(agent: Agent, session: SessionId): void {
		this.#running.set(agent.id, agent);
		this.ports.runs(agent.id, session);
	}

	/** `agent`'s pairs and name, written down under `session`. */
	#write(agent: Agent, kind: SessionNameKind, session: SessionId): void {
		this.index.remember(
			kind,
			session,
			agent.meta,
			{ name: agent.name, named: agent.named },
			agent.managed,
			this.modelOf(agent),
		);
	}
}

function cliKind(kind: string): SessionNameKind | undefined {
	return isFollowedKind(kind) ? kind : undefined;
}

/**
 * What the sweep compares to tell an Agent's pairs or name changed; `meta`
 * and `managed`: what it is being given.
 */
function signature(
	agent: Agent,
	model: string | undefined,
	meta: AgentMeta = agent.meta,
	managed: boolean = agent.managed,
): string {
	return JSON.stringify([
		meta,
		agent.name,
		agent.named,
		managed,
		model ?? null,
	]);
}
