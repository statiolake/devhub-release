/**
 * The skills DevHub's Agents are started with: `/devhub` (`agent/devhubSkill.ts`)
 * for all of them, `/devhub-orchestrator` and a charter
 * (`orchestrator/orchestratorSkill.ts`) for the orchestrator's own and its
 * forks. Both are files, written anew by every run before any launch, and a
 * launch is given what was written.
 */

import { ORCHESTRATOR_SKILL_NAME } from "../../model/skillFile.js";
import type { MachineId } from "../../model/machineId.js";
import type { AgentId } from "../../model/ids.js";
import type { Config } from "../../model/config.js";
import {
	devhubSkillPaths,
	writeDevhubSkill,
	type DevhubSkill,
} from "../agent/devhubSkill.js";
import { launcherScript } from "../cli/install.js";
import {
	charterDirectory,
	orchestratorLaunchSkill,
	orchestratorSkillPaths,
	sweepCharters,
	writeOrchestratorSkill,
	type OrchestratorLaunchSkill,
	type OrchestratorSkill,
} from "../orchestrator/orchestratorSkill.js";
import { runtimeById } from "../runtime/registry.js";
import { programOutput } from "../terminal/programRun.js";
import { launcherRequest } from "./appCommands.js";
import type { DevhubCommands } from "./devhubCommands.js";
import type { Notices } from "./notices.js";
import type { OrchestratorForks } from "./orchestratorForks.js";
import type { OrchestratorHome } from "./orchestratorHome.js";
import { isThisMachine } from "../../model/machineId.js";
import { PS } from "../diagnostics/processTable.js";

export interface AgentSkillsPorts {
	/** This profile's user-data directory: the skills are kept in it. */
	readonly userDataPath: string;
	readonly config: () => Pick<Config, "orchestrator">;
	readonly notices: Pick<Notices, "sayFailure">;
	/** What another machine has of the skill: written there with its `devhub`. */
	readonly devhubCommands: Pick<DevhubCommands, "terminalLauncherFor">;
	readonly forks: Pick<OrchestratorForks, "isFork" | "freshRole">;
	readonly home: Pick<OrchestratorHome, "isOrchestratorAgent">;
}

export class AgentSkills {
	readonly #ports: AgentSkillsPorts;
	/** `/devhub` as written; none while it could not be. */
	#devhub: DevhubSkill | undefined;
	/** `/devhub-orchestrator` as written; none while it could not be. */
	#orchestrator: OrchestratorSkill | undefined;

	/** Writes them, and removes the charters nothing runs on. */
	constructor(ports: AgentSkillsPorts) {
		this.#ports = ports;
		this.#writeDevhub();
		this.#writeOrchestrator();
		this.#sweepCharters();
	}

	/**
	 * `/devhub` for an Agent on `machine`. This Mac's is written here;
	 * another machine's is written there with its `devhub` command, when its
	 * terminal launcher is installed (`SshRuntime.terminalLauncher`).
	 */
	async devhub(machine: MachineId): Promise<DevhubSkill | undefined> {
		return isThisMachine(machine)
			? this.#devhub
			: (
					await this.#ports.devhubCommands
						.terminalLauncherFor(runtimeById(machine))
						.catch(() => undefined)
				)?.skill;
	}

	/**
	 * `/devhub-orchestrator` and the charter: the orchestrator's, which is
	 * on this Mac (`OrchestratorHome.start` opens its folder here, and
	 * nothing else makes one), and its forks' (`orchestrator/forks.ts`), so
	 * a fork's tools and system prompt are the orchestrator's: its prompt
	 * cache is theirs. One charter for all of them (`orchestratorCharter.ts`).
	 */
	orchestrator(agentId: AgentId): OrchestratorLaunchSkill | undefined {
		const { forks, home, config, userDataPath } = this.#ports;
		if (this.#orchestrator === undefined) return undefined;
		if (!forks.isFork(agentId) && !home.isOrchestratorAgent(agentId))
			return undefined;
		const role = forks.freshRole(agentId);
		const workerGuide = config().orchestrator.worker_guide;
		return orchestratorLaunchSkill(
			{
				...this.#orchestrator,
				...(role === undefined ? {} : { role }),
				...(workerGuide === undefined ? {} : { workerGuide }),
			},
			userDataPath,
		);
	}

	/**
	 * `/devhub` and its launcher. A skill that cannot be written is said on
	 * the toast and skipped: the Agents start without it until 「再試行」 has
	 * written it.
	 */
	#writeDevhub(): void {
		const { userDataPath, notices } = this.#ports;
		const skill = devhubSkillPaths(userDataPath);
		try {
			writeDevhubSkill(skill, launcherScript(launcherRequest(userDataPath)));
			this.#devhub = skill;
		} catch (error) {
			notices.sayFailure("エージェント用スキル /devhub の書き込み", {
				retry: () => {
					this.#writeDevhub();
				},
			})(error);
		}
	}

	/** `/devhub-orchestrator`, beside `/devhub` and naming the same launcher. */
	#writeOrchestrator(): void {
		const { userDataPath, notices } = this.#ports;
		const skill = orchestratorSkillPaths(userDataPath);
		try {
			writeOrchestratorSkill(skill);
			this.#orchestrator = skill;
		} catch (error) {
			notices.sayFailure(
				`エージェント用スキル /${ORCHESTRATOR_SKILL_NAME} の書き込み`,
				{
					retry: () => {
						this.#writeOrchestrator();
					},
				},
			)(error);
		}
	}

	/**
	 * Remove the orchestrator's charter files no running program was started
	 * with (`sweepCharters`), before any launch: a launch writes its own again.
	 * Every process's command line is read from `ps`; one that cannot be read
	 * sweeps nothing, and says so, as does a file that cannot be removed.
	 */
	#sweepCharters(): void {
		const what = "どのセッションも使っていない Orchestrator 憲章を削除する処理";
		const since = Date.now();
		// Swept again from the start: a fresh `ps`, and a file removed only
		// if no program was started with it.
		const retry = (): void => {
			this.#sweepCharters();
		};
		const failed = (failure: unknown): void => {
			this.#ports.notices.sayFailure(what, { retry })(failure);
		};
		void programOutput({
			file: PS,
			args: ["-ww", "-axo", "args="],
			timeoutMs: 10_000,
		})
			.then((listed) => {
				const swept = sweepCharters(
					charterDirectory(this.#ports.userDataPath),
					listed,
					since,
				);
				if (swept.failed.length > 0) failed(new Error(swept.failed.join("; ")));
			})
			.catch(failed);
	}
}
