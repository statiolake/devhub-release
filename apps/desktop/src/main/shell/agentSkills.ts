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
	readonly userDataPath: string;
	readonly config: () => Pick<Config, "orchestrator">;
	readonly notices: Pick<Notices, "sayFailure">;
	readonly devhubCommands: Pick<DevhubCommands, "terminalLauncherFor">;
	readonly forks: Pick<OrchestratorForks, "isFork" | "freshRole">;
	readonly home: Pick<OrchestratorHome, "isOrchestratorAgent">;
}

const writingOf = (skill: string): string =>
	`エージェント用スキル /${skill} の書き込み`;

export class AgentSkills {
	readonly #ports: AgentSkillsPorts;
	/** None while it could not be written. */
	#devhub: DevhubSkill | undefined;
	#orchestrator: OrchestratorSkill | undefined;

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
	 * nothing else makes one), and its forks' (`orchestrator/forks.ts`), which
	 * have its charter (`orchestratorCharter.ts` says why) and its tools.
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
	 * A skill that cannot be written is skipped: the Agents start without it until
	 * 「再試行」 has written it.
	 */
	#writeDevhub(): void {
		const { userDataPath, notices } = this.#ports;
		const skill = devhubSkillPaths(userDataPath);
		try {
			writeDevhubSkill(skill, launcherScript(launcherRequest(userDataPath)));
			this.#devhub = skill;
		} catch (error) {
			notices.sayFailure(writingOf("devhub"), {
				retry: () => {
					this.#writeDevhub();
				},
			})(error);
		}
	}

	#writeOrchestrator(): void {
		const { userDataPath, notices } = this.#ports;
		const skill = orchestratorSkillPaths(userDataPath);
		try {
			writeOrchestratorSkill(skill);
			this.#orchestrator = skill;
		} catch (error) {
			notices.sayFailure(writingOf(ORCHESTRATOR_SKILL_NAME), {
				retry: () => {
					this.#writeOrchestrator();
				},
			})(error);
		}
	}

	/**
	 * Before any launch, for a launch writes its own charter again. A process list
	 * that cannot be read sweeps nothing.
	 */
	#sweepCharters(): void {
		const what = "どのセッションも使っていない Orchestrator 憲章を削除する処理";
		const since = Date.now();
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
