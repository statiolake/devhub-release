import { anAgentId } from "../../model/ids.testKit.js";
import { hushed } from "../../model/console.testKit.js";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../../model/config.js";
import { devhubSkillPaths } from "../agent/devhubSkill.js";
import { orchestratorSkillPaths } from "../orchestrator/orchestratorSkill.js";
import { AgentSkills } from "./agentSkills.js";
import type { BoardNotice } from "./noticeBoard.js";
import { retried, noticesInto } from "./notices.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { makeTempDir } from "../../model/temp.testKit.js";

// The charters' sweep reads every process: not asked here.
vi.mock("../terminal/programRun.js", () => ({
	programOutput: () => new Promise<string>(() => undefined),
}));

const ORCHESTRATOR = anAgentId("550e8400-e29b-41d4-a716-4466554400a0");
const MEMBER = anAgentId("550e8400-e29b-41d4-a716-4466554400a1");

const skillsIn = (userDataPath: string, noted: BoardNotice[]): AgentSkills =>
	new AgentSkills({
		userDataPath,
		config: () => defaultConfig(),
		notices: noticesInto(noted),
		devhubCommands: {
			terminalLauncherFor: () => Promise.reject(new Error("not reached")),
		},
		forks: { isFork: () => false, freshRole: () => undefined },
		home: { isOrchestratorAgent: (id) => id === ORCHESTRATOR },
	});

describe("an agent skill that cannot be written", () => {
	it("is said on the toast, not only on the log", async () => {
		const dir = makeTempDir("skill-");
		try {
			// A file where the skills' folder has to be: nothing can be made in it.
			const userData = join(dir, "user-data");
			writeFileSync(userData, "not a folder");
			const noted: BoardNotice[] = [];
			hushed("error");
			const skills = skillsIn(userData, noted);
			expect(await skills.devhub(THIS_MACHINE)).toBeUndefined();
			expect(skills.orchestrator(ORCHESTRATOR)).toBeUndefined();
			expect(noted.map((one) => one.summary)).toEqual([
				expect.stringContaining("/devhub") as unknown,
				expect.stringContaining("/devhub-orchestrator") as unknown,
			]);
		} finally {
			vi.restoreAllMocks();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("a failure said with the operation that retries it", () => {
	it("an agent skill not written is written by 「再試行」 once its folder can be made", async () => {
		const dir = makeTempDir("skill-");
		try {
			const userData = join(dir, "user-data");
			writeFileSync(userData, "not a folder");
			const noted: BoardNotice[] = [];
			hushed("error");
			const skills = skillsIn(userData, noted);
			expect(noted).toHaveLength(2);
			expect(await skills.devhub(THIS_MACHINE)).toBeUndefined();
			expect(skills.orchestrator(ORCHESTRATOR)).toBeUndefined();
			rmSync(userData);
			mkdirSync(userData);
			retried(noted[0]);
			retried(noted[1]);
			expect(noted).toHaveLength(2);
			expect(await skills.devhub(THIS_MACHINE)).toEqual(
				devhubSkillPaths(userData),
			);
			expect(skills.orchestrator(ORCHESTRATOR)).toMatchObject(
				orchestratorSkillPaths(userData),
			);
			expect(skills.orchestrator(MEMBER)).toBeUndefined();
			expect(
				existsSync(
					join(
						userData,
						"devhub",
						"agent-skill",
						".claude",
						"skills",
						"devhub",
						"SKILL.md",
					),
				),
			).toBe(true);
			expect(existsSync(join(userData, "devhub", "orchestrator-skill"))).toBe(
				true,
			);
		} finally {
			vi.restoreAllMocks();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
