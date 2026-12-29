/**
 * The token fixtures (`main/tokenUsage/fixtures/`) as one report, for the
 * tests of `usage --by`: Claude's session and its subagent run by one Agent,
 * and a Codex rollout on an SSH host that no Agent ran.
 */

import type { TokenReport } from "../../../model/tokenUsage.js";
import { anAgentId } from "../../../model/ids.testKit.js";
import { sessionId } from "../../../model/ids.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { UsageStore } from "../../tokenUsage/usageStore.js";
import { buildTokenReport, resolveRange } from "../../../model/tokenReport.js";
import { claudeUsage, codexUsage } from "../../../model/tokenTranscripts.js";
import { THIS_MACHINE, machineOfHost } from "../../../model/machineId.js";

export const NOW = Date.parse("2026-11-13T10:00:00.000Z");
const fixture = (name: string) => {
	const url = new URL(`../../tokenUsage/fixtures/${name}`, import.meta.url);
	// A page's test (jsdom) has its modules' URLs from the project's root:
	// the same file, under it.
	return readFileSync(
		existsSync(url) ? url : join(process.cwd(), url.pathname),
		"utf8",
	);
};

/** The fixtures' requests, Claude's session run by one Agent. */
export function fixtureReport(by: "agent" | "model" = "agent"): TokenReport {
	const store = UsageStore.in();
	const claude = claudeUsage(fixture("claude-session.jsonl"), {});
	store.read(
		{
			machine: THIS_MACHINE,
			cli: "claude",
			path: "/c/projects/-work-app/s.jsonl",
			session: sessionId("s"),
		},
		{ readTo: 1, mtimeMs: NOW, ...claude },
		() => false,
	);
	const sub = claudeUsage(fixture("claude-subagent.jsonl"), {});
	store.read(
		{
			machine: THIS_MACHINE,
			cli: "claude",
			path: "/c/projects/-work-app/s/subagents/agent-abc123.jsonl",
			session: sessionId("s"),
			subagent: "abc123",
		},
		{ readTo: 1, mtimeMs: NOW, subagentLabel: "Survey the parser", ...sub },
		() => false,
	);
	const codex = codexUsage(fixture("codex-rollout.jsonl"), {});
	store.read(
		{
			machine: machineOfHost("box"),
			cli: "codex",
			path: "/x/rollout.jsonl",
			session: sessionId("t"),
		},
		{ readTo: 1, mtimeMs: NOW, ...codex },
		() => false,
	);
	return buildTokenReport({
		records: store.requests(0, NOW),
		ownerOf: ({ cli }) =>
			cli === "claude"
				? {
						agentId: anAgentId("a1"),
						name: "Builder",
						profile: "Claude",
						machine: THIS_MACHINE,
						workspaceLabel: "app",
						role: "worker",
					}
				: undefined,
		tasks: [],
		workspaces: [],
		range: resolveRange("days7", NOW, {}),
		by,
		takenAt: NOW,
	});
}
