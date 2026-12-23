/**
 * An Agent moved to another of `[claude] accounts` while it launches, with the
 * billing over a real coordinator: the account chosen is kept through the
 * launch.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { billingIn, claudeProfile } from "./agentBilling.testKit.js";
import { AGENT, launching } from "./agentLaunching.testKit.js";
import { openAgentIds } from "./keptRecords.js";
import { THIS_MACHINE } from "../../model/machineId.js";

describe("a launch and Claude accounts", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-accounts-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("keeps the account chosen while an Agent launches, and does not move it again", () => {
		const { coordinator, finish } = launching();
		const { model } = coordinator;
		const { billing, did, said } = billingIn(
			dir,
			{
				claude: { accounts: ["claude", "claude-b"] },
				profiles: ["claude", "claude-b"].map((id) =>
					claudeProfile(id, join(dir, id)),
				),
			},
			{
				agentIds: () => openAgentIds(model),
				agentDisplayName: () => model.agentLabelIfOpen(AGENT) ?? AGENT,
			},
		);
		billing.claudeAccounts.reading("claude", [
			{
				window: "5-hour",
				durationMinutes: 300,
				usedPercent: 100,
				resetsAt: Date.now() + 3_600_000,
			},
		]);
		expect(billing.claudeAccounts.isOut("claude")).toBe(true);

		billing.claudeLaunchEnv(AGENT, "claude", undefined);
		finish();

		expect(billing.claudeAccount(AGENT, "claude")).toBe("claude-b");
		billing.observeBilling({
			agent: model.agent(AGENT)!,
			status: "idle",
			machine: THIS_MACHINE,
			session: undefined,
			stopped: undefined,
			unasked: false,
		});
		expect(did).toEqual([]);
		expect(said).toHaveLength(1);
	});
});
