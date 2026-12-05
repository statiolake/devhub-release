import { describe, expect, it } from "vitest";
import {
	adoption,
	isWorkAgent,
	openWorkRecords,
	terminalRelease,
	workTie,
	type AgentSeen,
} from "./workAgents.js";

const agent = (
	id: string,
	presentation: "gui" | "tui",
	managed: boolean,
	session?: string,
): AgentSeen => ({ id, presentation, managed, session });

const RECORDS = [
	{ agentId: "bound", sessions: ["s0", "s1"] },
	{ agentId: "gone", sessions: ["s2"] },
];

describe("which open agents are a task's work", () => {
	it("reads only open tasks' records", () => {
		expect(
			openWorkRecords([
				{ agents: [RECORDS[0]!] },
				{ done: { at: 1 }, agents: [RECORDS[1]!] },
			]),
		).toEqual([RECORDS[0]]);
	});

	it("is bound by a record's id, or continues the session a record resumes while the agent it names is not open", () => {
		const open = new Set(["bound"]);
		const table: [AgentSeen, ReturnType<typeof workTie>][] = [
			[agent("bound", "gui", false), "bound"],
			[agent("other", "gui", false, "s2"), "continues"],
			[agent("other", "tui", false, "s2"), "continues"],
			// The agent the record names is open: it is that record's still.
			[agent("other", "gui", false, "s1"), undefined],
			// A past session of a record, not the one it resumes.
			[agent("other", "gui", false, "s0"), undefined],
			[agent("other", "gui", false, "s9"), undefined],
			[agent("other", "gui", false), undefined],
		];
		for (const [one, tie] of table) {
			expect(workTie(one, RECORDS, open), JSON.stringify(one)).toBe(tie);
			expect(isWorkAgent(one, RECORDS, open)).toBe(tie !== undefined);
		}
	});

	it("adopts every save a GUI agent an open task's record takes — named or going on with its session — never a terminal nor the orchestrator", () => {
		const agents = [
			agent("bound", "gui", false),
			agent("cont", "gui", false, "s2"),
			agent("term", "tui", false, "s2"),
			agent("orch", "gui", false, "s0"),
			agent("free", "gui", false, "s9"),
			agent("done", "gui", true, "s2"),
		];
		const ids = (list: readonly AgentSeen[]) => list.map((one) => one.id);
		expect(ids(adoption(agents, RECORDS, "orch"))).toEqual(["bound", "cont"]);
	});

	it("takes out of management a managed terminal no task holds, and leaves one a task holds", () => {
		const { release, held } = terminalRelease(
			[
				agent("free", "tui", true, "s9"),
				agent("bound", "tui", true),
				agent("cont", "tui", true, "s2"),
				agent("unmanaged", "tui", false),
				agent("gui", "gui", true),
			],
			RECORDS,
		);
		expect(release.map((one) => one.id)).toEqual(["free"]);
		expect(held.map((one) => one.id)).toEqual(["bound", "cont"]);
	});
});
