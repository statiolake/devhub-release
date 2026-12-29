/**
 * An Agent moved to another Claude account (`agent/claudeAccounts.ts`) and
 * then closed: what is read of its session is what it said there, not the
 * copy left in the account it came from. Real files, and the accounts as
 * `AgentBilling` wires them.
 */

import { hushed } from "../../model/console.testKit.js";
import { anAgentProfileId } from "../../model/ids.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, sessionId } from "../../model/ids.js";
import {
	claudeProjectName,
	claudeProjects,
	claudeSessionFile,
} from "../agent/conversation/claude/sessionFiles.js";
import {
	carryClaudeSession,
	installSessionFolders,
} from "../agent/conversation/claude/sessions.js";
import {
	listPastSessions,
	previewPastSession,
	sessionHistory,
	sessionPresent,
} from "../agent/conversation/resume.js";
import { localRuntime } from "../runtime/registry.js";
import { AgentHosts, type AgentHostsOptions } from "./agentHosts.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { billingIn, claudeProfile } from "./agentBilling.testKit.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const SESSION = sessionId("11111111-2222-4333-8444-555555555555");

let dir: string;
let work: string;
beforeEach(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "devhub-moved-")));
	work = join(dir, "work");
	mkdirSync(work);
	hushed("log");
});
afterEach(() => {
	installSessionFolders(undefined);
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

const profileOf = (id: string) =>
	AgentProfile.create(
		agentProfileId(id),
		id,
		"claude",
		"claude",
		[],
		new Map([["CLAUDE_CONFIG_DIR", join(dir, id)]]),
	);
const fileIn = (account: string, folder = work) =>
	claudeSessionFile(
		join(claudeProjects(join(dir, account)), claudeProjectName(folder)),
		SESSION,
	);
const said = (text: string, minute: number) =>
	`${JSON.stringify({
		type: "user",
		uuid: `u${String(minute)}`,
		parentUuid: null,
		sessionId: SESSION,
		cwd: work,
		timestamp: `2026-01-01T00:0${String(minute)}:00.000Z`,
		message: { role: "user", content: text },
	})}\n`;

/** An Agent of profile a that spoke there, was moved to b, and spoke there. */
function moved() {
	const open = new Set<string>([AGENT]);
	const { billing } = billingIn(
		dir,
		{
			claude: { accounts: ["a", "b"] },
			profiles: [
				claudeProfile(anAgentProfileId("a"), join(dir, "a")),
				claudeProfile(anAgentProfileId("b"), join(dir, "b")),
			],
		},
		{ agentIds: () => open },
	);
	mkdirSync(dirname(fileIn("a")), { recursive: true });
	writeFileSync(fileIn("a"), said("said on a", 1));
	utimesSync(fileIn("a"), 1_000, 1_000);
	billing.claudeAccounts.reading("a", [
		{
			window: "7-day",
			durationMinutes: 7 * 24 * 60,
			usedPercent: 100,
			resetsAt: Date.now() + 3_600_000,
		},
	]);
	expect(
		billing.claudeLaunchEnv(
			{ agentId: AGENT, profile: anAgentProfileId("a") },
			SESSION,
		),
	).toEqual({
		CLAUDE_CONFIG_DIR: join(dir, "b"),
	});
	appendFileSync(fileIn("b"), said("said on b", 2));
	installSessionFolders(billing.claudeAccounts);
	return { billing, close: () => open.clear() };
}

describe("the session of an Agent moved to another account and closed", () => {
	it("is drawn as it went on there", async () => {
		moved().close();
		const drawn = await sessionHistory(
			{ runtime: localRuntime(), profile: profileOf("a") },
			work,
			SESSION,
		);
		expect(drawn.join("\n")).toContain("said on b");
	});

	it("is there with no copy where it began", async () => {
		moved().close();
		rmSync(fileIn("a"));
		expect(
			await sessionPresent(
				{ runtime: localRuntime(), profile: profileOf("a") },
				work,
				SESSION,
			),
		).toBe(true);
	});

	it("is listed once, and previewed, as it went on there", async () => {
		moved().close();
		const listed = await listPastSessions(
			{ runtime: localRuntime(), profile: profileOf("a") },
			work,
		);
		expect(listed.map((one) => [one.id, one.updatedAt, one.account])).toEqual([
			[SESSION, Date.parse("2026-01-01T00:02:00.000Z"), "b"],
		]);
		const last = await previewPastSession(
			{ runtime: localRuntime(), profile: profileOf("a") },
			SESSION,
			work,
		);
		expect(last.at(-1)?.text).toBe("said on b");
	});

	it("is carried to another folder, and to whichever account it is started on there", async () => {
		const { billing, close } = moved();
		close();
		const again = join(dir, "again");
		mkdirSync(again);
		await carryClaudeSession(
			{ runtime: localRuntime(), profile: profileOf("a") },
			work,
			again,
			SESSION,
		);
		expect(existsSync(fileIn("b", again))).toBe(true);
		// Account a has room again: the Agent opened there starts on it.
		billing.claudeAccounts.reading("a", [
			{
				window: "7-day",
				durationMinutes: 7 * 24 * 60,
				usedPercent: 1,
				resetsAt: Date.now() + 3_600_000,
			},
		]);
		const reopened = agentId("550e8400-e29b-41d4-a716-4466554400a1");
		expect(
			billing.claudeLaunchEnv(
				{ agentId: reopened, profile: anAgentProfileId("a") },
				SESSION,
			),
		).toEqual({
			CLAUDE_CONFIG_DIR: join(dir, "a"),
		});
		expect(readFileSync(fileIn("a", again), "utf8")).toContain("said on b");
	});
});

describe("an open Agent moved to another account", () => {
	it("signs in to an MCP server in that account's folder", async () => {
		const { billing } = moved();
		const hosts = new AgentHosts(
			fakeOf<AgentHostsOptions>("AgentHostsOptions", {
				machineRuntime: () => localRuntime(),
				claudeAccountEnv: (agent) => billing.claudeAccountEnv(agent),
			}),
		);
		const { env } = await hosts.commandBeside(
			{ agentId: AGENT, machine: THIS_MACHINE },
			profileOf("a"),
		);
		expect(env["CLAUDE_CONFIG_DIR"]).toBe(join(dir, "b"));
	});
});
