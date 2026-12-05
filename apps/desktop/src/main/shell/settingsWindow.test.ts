/**
 * What the Settings window is sent of the settings: never a key the file
 * gives as plain text.
 */

import { describe, expect, it } from "vitest";
import { defaultConfig, type Config } from "../../model/config.js";
import { PLAINTEXT_KEPT } from "../../model/domain.js";
import { toWireConfig } from "./settingsWindow.js";

describe("the settings as the Settings window is sent them", () => {
	it("carry a mark in place of each key the file gives as plain text, and no value", () => {
		const config: Config = {
			...defaultConfig(),
			agentProfiles: [
				{
					id: "codex",
					display_name: "Codex",
					kind: "codex",
					command: "codex",
					presentation: undefined,
					args: [
						"--api-key",
						"sk-arg-apart",
						"--token=sk-arg-joined",
						"-m",
						"o3",
					],
					env: {
						OPENAI_API_KEY: "sk-env-value",
						OPENAI_BASE_URL: "https://example.test",
						ANTHROPIC_API_KEY: "",
					},
				},
			],
			orchestrator: {
				...defaultConfig().orchestrator,
				env: { GH_TOKEN: "ghp-orchestrator-value", LANG: "ja_JP.UTF-8" },
			},
		};
		const wire = toWireConfig(config);
		const text = JSON.stringify(wire);
		for (const value of [
			"sk-arg-apart",
			"sk-arg-joined",
			"sk-env-value",
			"ghp-orchestrator-value",
		])
			expect(text).not.toContain(value);
		expect(wire.agentProfiles[0]?.env).toEqual({
			OPENAI_API_KEY: PLAINTEXT_KEPT,
			OPENAI_BASE_URL: "https://example.test",
			ANTHROPIC_API_KEY: "",
		});
		expect(wire.agentProfiles[0]?.args).toEqual([
			"--api-key",
			PLAINTEXT_KEPT,
			`--token=${PLAINTEXT_KEPT}`,
			"-m",
			"o3",
		]);
		expect(wire.orchestrator.env).toEqual({
			GH_TOKEN: PLAINTEXT_KEPT,
			LANG: "ja_JP.UTF-8",
		});
	});
});
