import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { agentAtWork } from "../../model/agentStatus.js";
import { LetGo, standing, unlessLetGo } from "../standing.js";
import { limitLength } from "../../model/amounts.js";
import { shortId, agentMark } from "../../model/idNames.js";
import { agentCondition } from "../../model/condition.js";
import type { Agent } from "../../model/agent.js";
import type { AgentId } from "../../model/ids.js";
import { reasonOf } from "../../model/failure.js";
import type { RunningWork } from "../../model/runningWork.js";
import { NetworkWatch } from "./networkWatch.js";
import type { DirectTalk } from "./directTalk.js";
import type { LeaderMemory } from "./leaderMemoryKeeper.js";
import { raisedByDevhubWords, type Troubles } from "./troubles.js";
import {
	BACKGROUND_WAIT_MS,
	SessionWork,
	stoppedMessage,
	workWords,
} from "./backgroundWait.js";
import { agentOf, type KindReadings } from "./conditions.js";
import { ForkPool } from "./forks.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";

/** How often a leader's session at work is read. */
const LOOK_MS = BACKGROUND_WAIT_MS / 2;

export interface LeaderWaitsPorts
	extends Pick<OrchestratorLoop, "now" | "leader"> {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "runningWork" | "stopWork"
	>;
	readonly network: NetworkWatch;
	readonly forks: ForkPool;
	readonly directTalk: () => DirectTalk;
	readonly memory: LeaderMemory;
	readonly troubles: () => Troubles;
}

/** One leader's session watched. */
interface Look {
	readonly work: SessionWork;
	/** When it was last read. */
	at: number;
	reading: boolean;
}

/**
 * The orchestrator's side running something long (`backgroundWait.ts`):
 * stopped and told why, then reported if it runs on.
 */
export class LeaderWaits {
	constructor(private readonly ports: LeaderWaitsPorts) {}

	/** The leaders' sessions that run something now. */
	readonly #looks = new Map<AgentId, Look>();

	/** A leader's session running on what DevHub stopped (`Conditions`): raised by the look that found it. */
	readonly kinds: KindReadings<"leader_wait"> = {
		leader_wait: {
			sessions: true,
			reads: (condition, agents) => {
				const agent = agentOf(condition, agents);
				return (
					agent !== undefined && this.#looks.get(agent.id)?.work.stands === true
				);
			},
		},
	};

	/**
	 * The router or reviewer, and every running leader turn, read while it
	 * runs something: `working`, or its turn over with background work listed
	 * (`background`). One at its prompt, waiting on the person, or in direct
	 * talk with them, is left alone.
	 */
	watch(agents: readonly Agent[], now: number): void {
		if (this.ports.network.away) return;
		const ids = new Set([
			...(this.ports.leader() === undefined ? [] : [this.ports.leader()]),
			...this.ports.forks.leaderTurnIds(),
		]);
		const running = agents.filter(
			({ id, workStatus }) =>
				ids.has(id) &&
				agentAtWork(workStatus) &&
				!this.ports.directTalk().isDirectTalk(id, agents),
		);
		const seen = new Set(running.map((one) => one.id));
		for (const id of [...this.#looks.keys()])
			if (!seen.has(id)) this.#looks.delete(id);
		for (const { id } of running) {
			const look = this.#looks.get(id) ?? {
				work: new SessionWork(),
				at: -Infinity,
				reading: false,
			};
			this.#looks.set(id, look);
			if (look.reading || now < look.at + LOOK_MS) continue;
			look.at = now;
			look.reading = true;
			void unlessLetGo(() => this.#look(id, look)).finally(() => {
				look.reading = false;
			});
		}
	}

	async #look(id: AgentId, look: Look): Promise<void> {
		// Its turn over, or its session gone: nothing of it is looked at.
		const running = standing(() => {
			if (this.#looks.get(id) !== look) throw new LetGo();
		});
		let works: readonly RunningWork[];
		try {
			works = running.after(await this.ports.host.runningWork(id));
		} catch (error) {
			running.look();
			// Read again at the next look; a session that cannot be read is
			// said where its conversation stands broken.
			this.ports.host.log(
				`[devhub] ${agentMark(id)}: what this leader runs could not be read: ${reasonOf(error).message}`,
			);
			return;
		}
		const { stop, report } = look.work.observe(works, this.ports.now());
		if (stop.length > 0) {
			// Told first: a leader turn whose words are on their way is not over
			// (`ForkPool`), so stopping it does not close it before it reads them.
			void this.ports.memory.deliver(id, { text: stoppedMessage(stop) });
			this.ports.host.log(
				`[devhub] ${agentMark(id)}, a leader, ran ${stop.map((one) => `${one.where} "${one.title}"`).join(", ")} for ${limitLength(BACKGROUND_WAIT_MS, "en")}: stopped, and told why`,
			);
			await Promise.all(stop.map((work) => this.#stop(id, work)));
		}
		if (report.length > 0) this.#report(id, report);
	}

	async #stop(id: AgentId, work: RunningWork): Promise<void> {
		try {
			await this.ports.host.stopWork(id, work);
		} catch (error) {
			// Running on, it is the 困りごと of the look one interval from now.
			this.ports.host.log(
				`[devhub] ${agentMark(id)}: ${work.where} "${work.title}" could not be stopped: ${reasonOf(error).message}`,
			);
		}
	}

	/** The 困りごと on session `id`, whose stopped work runs on; a leader turn already over is closed with it. */
	#report(id: AgentId, works: readonly RunningWork[]): void {
		const raised = this.ports.troubles().raiseByDevhub({
			taskId: 0,
			blocking: false,
			origin: "devhub",
			condition: agentCondition("leader_wait", id, id),
			title: "リーダーの長い処理を停止できない",
			markdown: [
				`リーダーのセッション ${shortId(id)} の${works.map(workWords).join("、")}が、DevHub が停止を求めたあとも動いています。`,
				"動いているあいだ、このリーダーはほかのイベントを処理できません。リーダーの画面で処理を止めるか、リーダーを再起動してください。",
			].join("\n\n"),
		});
		const closed =
			works.every((one) => one.where === "background") &&
			this.ports.forks.endStalled(id);
		this.ports.host.log(
			`[devhub] ${agentMark(id)} runs on what DevHub stopped: ${raisedByDevhubWords(raised)}; ${closed ? "its fork's turn is over: closed, its slot freed" : "left as it is"}`,
		);
	}

	/** When the next look at each session comes due (`DuePart`). */
	moments(): readonly number[] {
		return [...this.#looks.values()].map((one) => one.at + LOOK_MS);
	}
}
