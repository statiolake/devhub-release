/**
 * DevHub's own sessions as the Agents they are
 * (`orchestrator/ownSessions.ts` has the rule): the calls that hold one, its
 * close, and the passes that close again the ones no call holds.
 */

import { limitLength } from "../../model/amounts.js";
import { type AgentId } from "../../model/ids.js";
import type { Notices } from "./notices.js";
import type { AppModel } from "../../model/appModel.js";
import {
	OWN_SESSION_REAP_MS,
	ownSessionsToClose,
} from "../orchestrator/ownSessions.js";
import { OWN_SESSION_KEY } from "../../model/ownSessions.js";
import { reasonOf } from "../../model/failure.js";
import type { AnsweredCloses } from "./answeredCloses.js";
import type { OrchestratorForks } from "./orchestratorForks.js";

export interface OwnSessionsPorts {
	readonly model: () => AppModel;
	readonly closeAgent: AnsweredCloses["closeAgent"];
	readonly notices: Notices;
	/** A session is gone: what was kept about it as a fork goes with it. */
	readonly forget: OrchestratorForks["forget"];
}

export class OwnSessions {
	readonly #ports: OwnSessionsPorts;
	/** The ids of DevHub's own sessions whose calls are running (`hold`). */
	readonly #held = new Set<AgentId>();
	/** The last failure said of closing each own session, so a retry that fails alike is not said again. */
	readonly #failures = new Map<AgentId, string>();
	#reaper: ReturnType<typeof setInterval> | undefined;

	constructor(ports: OwnSessionsPorts) {
		this.#ports = ports;
	}

	/**
	 * Close one of DevHub's own sessions (`orchestrator/ownSessions.ts`): a
	 * `quick_text` step's, the screener's, a gate check's or a delivery's
	 * fork. Its row goes; what DevHub kept about it as a fork goes with it.
	 * A close that fails is said, with the session's name.
	 */
	close(agentId: AgentId): void {
		// No call holds it from here: a close that fails leaves a row the
		// reaping pass closes again (`ownSessionsToClose`).
		this.#held.delete(agentId);
		const forget = () => {
			this.#ports.forget(agentId);
			this.#failures.delete(agentId);
		};
		const agent = this.#ports.model().agent(agentId);
		if (agent === undefined) {
			forget();
			return;
		}
		void this.#ports
			.closeAgent(agentId)
			.then(forget)
			.catch((error: unknown) => {
				// Said once per session and cause, logged every time: the row
				// itself shows the failed stop, and the next reaping pass tries
				// again.
				const why = reasonOf(error).message;
				console.warn(
					`[devhub] own session ${agent.name} (${agentId}) did not close: ${why} — tried again within ${limitLength(OWN_SESSION_REAP_MS, "en")}`,
				);
				if (this.#failures.get(agentId) === why) return;
				this.#failures.set(agentId, why);
				this.#ports.notices.sayFailure(
					`DevHub 自身のセッション ${agent.name} を閉じる処理（閉じられるまで DevHub が ${limitLength(OWN_SESSION_REAP_MS)}ごとにやり直します）`,
				)(error);
			});
	}

	/**
	 * Close every row of DevHub's own that no call holds
	 * (`ownSessionsToClose`): at startup, the
	 * ones the state file brought back; after, each one whose close failed.
	 * `why` names the pass, for the log.
	 */
	#reap(why: "startup" | "pass"): void {
		for (const agent of ownSessionsToClose(
			this.#ports.model().agents,
			this.#held,
		)) {
			console.warn(
				`[devhub] own session ${agent.name} (${String(agent.id)}, ${OWN_SESSION_KEY}=${agent.meta?.[OWN_SESSION_KEY] ?? ""}) held by no call (${why === "startup" ? "left from the last run" : "its close did not finish"}): closing`,
			);
			this.close(agent.id);
		}
	}

	/** A call has started this one: it is that call's until it closes it, and no reaping pass closes it meanwhile. */
	hold(agentId: AgentId): void {
		this.#held.add(agentId);
	}

	/**
	 * No call that starts one of DevHub's own sessions outlives a restart:
	 * every such row the state brought back is closed, and from then on every
	 * one whose close did not finish.
	 */
	start(): void {
		this.#reap("startup");
		this.#reaper ??= setInterval(() => {
			this.#reap("pass");
		}, OWN_SESSION_REAP_MS);
	}

	/** DevHub quits: nothing is closed again. */
	stop(): void {
		if (this.#reaper !== undefined) clearInterval(this.#reaper);
	}
}
