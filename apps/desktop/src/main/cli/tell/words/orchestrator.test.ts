import { expect, it } from "vitest";
import { modeLine } from "./orchestrator.js";

it("says why saving came by itself in the person's words: whose window, how full, and the setting by its name", () => {
	expect(
		modeLine({
			mode: "saving",
			autoSaving: {
				cli: "claude",
				window: "7-day",
				durationMinutes: 10080,
				usedPercent: 81.6,
				threshold: 80,
			},
		}),
	).toContain("(自動: Claude の週間枠が 82%、節約のしきい値 80%)");
});
