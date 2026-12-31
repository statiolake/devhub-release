/**
 * Keeps `session-meta.json` in step with the Agents, so an Agent's name and
 * metadata outlive it under the CLI session it ran.
 *
 * An Agent whose CLI has named no session yet is not asked for one: the CLI
 * says so when it does (`sessionNamed`), and they are written down then. An
 * Agent started since DevHub did on a session something is kept of is given it
 * back; one of the state file DevHub started with is not: it was seen before
 * (`seed`), by whoever renamed it or took its pairs.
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
import { type RunsOn, runsOnOf, startedOn } from "../../model/agentModel.js";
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
	agents(): readonly Agent[];
	readonly runs: AppModel["setAgentSession"];
	/** Asked by `set` alone. */
	readonly sessionOf: OpenSessions["now"];
	/** After the save that found it. */
	giveBack(agentId: AgentId, given: GivenBack): void;
	/** Undefined: no such profile now. */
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

	/**
	 * What `agent` runs on over its profile's own: what its start chose, and for
	 * Claude any model but the profile's, for a session it goes on with keeps no
	 * other record of the one it was started on.
	 */
	runsOver(agent: Agent): RunsOn {
		const { id, kind, args, chosen } = agent.profile;
		if (kind !== "claude" || chosen.model !== undefined) return chosen;
		const { model } = startedOn({ kind, args });
		const own = startedOn({ kind, args: this.ports.profileArgs?.(id) ?? [] });
		return model === undefined || model === own.model
			? chosen
			: { ...chosen, model };
	}

	sweep(): void {
		const agents = this.ports.agents();
		for (const agent of agents) {
			const kind = cliKind(agent.profile.kind);
			if (kind === undefined) continue;
			const resumed = resumedSession({ kind, args: agent.profile.args });
			if (resumed !== undefined && agent.session === undefined)
				this.#runs(agent, resumed);
			const seen = this.#swept.has(agent.id);
			if (
				!seen &&
				resumed !== undefined &&
				this.#givesBack(agent, kind, resumed)
			)
				continue;
			const now = signature(agent, this.runsOver(agent));
			if (!this.#changed(agent, now)) continue;
			if (agent.session !== undefined) this.#write(agent, kind, agent.session);
		}
		const open = new Set<AgentId>(agents.map((agent) => agent.id));
		for (const kept of [this.#swept, this.#running])
			for (const agentId of [...kept.keys()])
				if (!open.has(agentId)) kept.delete(agentId);
	}

	/**
	 * `agent`'s CLI named `session`, its first or another. Another may be one
	 * something is kept of (`/resume`, which `resumedIn` tells of only once it is
	 * over): the Agent is given that back, and nothing is written over it. False
	 * when it was known already.
	 */
	sessionNamed(agent: Agent, sessionId: SessionId): boolean {
		const kind = cliKind(agent.profile.kind);
		if (kind === undefined) return false;
		if (agent.session === sessionId) return false;
		const another = agent.session !== undefined;
		this.#runs(agent, sessionId);
		if (!another || !this.#givesBack(agent, kind, sessionId))
			this.#write(agent, kind, sessionId);
		return true;
	}

	closed(agent: Agent, sessionId: SessionId | undefined): void {
		const kind = cliKind(agent.profile.kind);
		if (kind === undefined || sessionId === undefined) return;
		this.#write(agent, kind, sessionId);
	}

	/** `/resume` in a GUI Agent went on with `session`. */
	resumedIn(agent: Agent, sessionId: SessionId): void {
		const kind = cliKind(agent.profile.kind);
		if (kind === undefined) return;
		this.#runs(agent, sessionId);
		this.#givesBack(agent, kind, sessionId);
	}

	#changed(agent: Agent, now: string): boolean {
		if (this.#swept.get(agent.id) === now) return false;
		this.#swept.set(agent.id, now);
		return true;
	}

	/**
	 * False: there is nothing for it. A name a person gave the Agent stays its
	 * own, and is the session's from now on.
	 */
	#givesBack(
		agent: Agent,
		kind: SessionNameKind,
		sessionId: SessionId,
	): boolean {
		const given = givenBack(
			this.index.of({ cli: kind, session: sessionId }),
			agent,
		);
		if (given === undefined) return false;
		if (agent.named) this.#write(agent, kind, sessionId, given);
		// Seen as it will be: having it again is no change of the Agent's own.
		const then = signature(agent, this.runsOver(agent), given);
		if (this.#changed(agent, then)) this.ports.giveBack(agent.id, given);
		return true;
	}

	/** Until the save after the Agent is gone. */
	cliSessionOf(agentId: AgentId): CliSession | undefined {
		const agent = this.#running.get(agentId);
		return agent?.session === undefined
			? undefined
			: { cli: agent.profile.kind, session: agent.session };
	}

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
					...runsOnOf(record),
				});
		for (const agent of this.ports.agents()) {
			if (agent.session === undefined || agent.profile.kind !== kind) continue;
			known.set(agent.session, {
				name: agent.name,
				meta: agent.meta,
				...(agent.managed ? { managed: true } : {}),
				...this.runsOver(agent),
				liveAgentId: agent.id,
			});
		}
		return known;
	}

	/** One pair of a session no Agent runs now, set or, with undefined, removed. */
	async set(
		kind: AgentProfileKind,
		sessionId: SessionId,
		key: string,
		value: string | undefined,
	): Promise<AgentMeta> {
		const cli = cliKind(kind);
		if (cli === undefined)
			throw new Refusal(
				`a ${kind} session has no metadata.`,
				`${kind} のセッションには情報を付けられません。`,
			);
		// Asked first: one that runs `session` and has not said so would be edited
		// behind its back, and its next save would write its own pairs over it.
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
			if (agent.profile.kind === cli && agent.session === sessionId)
				throw new Refusal(
					`session ${sessionId} is agent ${agent.id}'s, running now: use 'agent meta ${agent.id}'.`,
					"このセッションは動いているエージェントのものです。エージェントのほうで変えてください。",
				);
		}
		const record = this.index.of({ cli, session: sessionId });
		const meta = withMeta(record?.meta ?? NO_META, key, value);
		this.index.remember({ ...record, kind: cli, session: sessionId, meta });
		return meta;
	}

	#runs(agent: Agent, sessionId: SessionId): void {
		this.#running.set(agent.id, agent);
		this.ports.runs(agent.id, sessionId);
	}

	/** `carries`: what it is being given back. */
	#write(
		agent: Agent,
		kind: SessionNameKind,
		sessionId: SessionId,
		carries: Pick<GivenBack, "meta" | "managed"> = agent,
	): void {
		this.index.remember({
			kind,
			session: sessionId,
			meta: carries.meta,
			...(carries.managed ? { managed: true } : {}),
			...this.runsOver(agent),
			name: agent.name,
			...(agent.named ? { named: true } : {}),
		});
	}
}

function cliKind(kind: AgentProfileKind): SessionNameKind | undefined {
	return isFollowedKind(kind) ? kind : undefined;
}

/**
 * What tells that an Agent's pairs or name changed; `given`: what it is being
 * given back.
 */
function signature(
	agent: Agent,
	{ model, effort }: RunsOn,
	given?: GivenBack,
): string {
	const bare = hasNoneOfItsOwn(agent);
	return JSON.stringify([
		given === undefined || !bare ? agent.meta : given.meta,
		given?.name ?? agent.name,
		given?.name !== undefined || agent.named,
		agent.managed || given?.managed === true,
		model ?? null,
		effort ?? null,
	]);
}
