/**
 * `devhub --tell skill`.
 */

import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import {
	coordinator,
	setup,
	viaSocket,
	outside,
	desktop,
} from "../service.testKit.js";

describe("skill", () => {
	it("prints the /devhub skill for this DevHub's devhub command, from anywhere", async () => {
		const { service } = setup();
		for (const caller of [outside, desktop, coordinator]) {
			const answer = await viaSocket(service, ["skill"], caller);
			expect(answer.message).toBe("---\nname: devhub\n---\n# /devhub\n");
			expect(answer.data).toEqual({
				text: "---\nname: devhub\n---\n# /devhub\n",
				cli: "/x/bin/devhub",
			});
		}
	});

	it("prints the /devhub-orchestrator skill with skill --orchestrator", async () => {
		const { service } = setup();
		for (const caller of [outside, desktop, coordinator]) {
			const answer = await viaSocket(
				service,
				["skill", "--orchestrator"],
				caller,
			);
			expect(answer.message).toBe(
				"---\nname: devhub-orchestrator\n---\n# /devhub-orchestrator\n",
			);
			expect(answer.data).toEqual({
				text: "---\nname: devhub-orchestrator\n---\n# /devhub-orchestrator\n",
				cli: "/x/bin/devhub",
				skillFile: "/x/orchestrator-skill/SKILL.md",
			});
		}
		expect(parseTellArguments(["skill", "--orchestrator"])).toMatchObject({
			kind: "tell",
			command: { verb: "skill", orchestrator: true },
		});
		expect(parseTellArguments(["skill", "--orchestra"]).kind).toBe("invalid");
	});

	it("prints the /devhub-config skill with skill --config", async () => {
		const { service } = setup();
		const answer = await viaSocket(service, ["skill", "--config"], outside);
		expect(answer.message).toContain("name: devhub-config");
		expect(
			parseTellArguments(["skill", "--config", "--orchestrator"]).kind,
		).toBe("invalid");
	});
});
