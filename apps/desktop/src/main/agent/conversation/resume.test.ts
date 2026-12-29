/**
 * Listing a CLI's earlier sessions, and looking into one.
 *
 * The listing scripts run for real, under `sh`, against files and a fake
 * `codex` made in a temporary directory.
 */

import { anExecResult } from "../../runtime/runtime.testKit.js";
import { drawnAs } from "./conversation.testKit.js";
import type { KnownSession } from "../../../model/pastSession.js";
import { anAgentId, aSessionId } from "../../../model/ids.testKit.js";
import { sessionId, type SessionId } from "../../../model/ids.js";
import { codexThreadFolders } from "./codex/sessionFiles.js";
import { claudeProjectName } from "./claude/sessionFiles.js";
import { describe, beforeEach, afterEach, it, expect } from "vitest";
import {
	mkdtemp,
	rm,
	mkdir,
	writeFile,
	readFile,
	chmod,
	stat,
	readdir,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	SESSION,
	FIXTURE,
	touch,
	fakeRuntime,
	CLAUDE,
	CODEX,
	programSaying,
} from "./sessions.testKit.js";
import {
	listPastSessions,
	previewPastSession,
	sessionPresent,
	placeSessions,
} from "./resume.js";
import { Refusal } from "../../../model/refusal.js";
import type { Runtime } from "../../runtime/runtime.js";
import { importedThreadIds, codexImportedThreads } from "./codex/sessions.js";
import type { SessionProfile, RepositoryWorktrees } from "./sessionReading.js";
import { claudeSessionPresent, carryClaudeSession } from "./claude/sessions.js";

describe("listing a Workspace's sessions", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "devhub-resume-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("reads Claude's sessions of that directory, newest first, titled", async () => {
		const project = join(dir, ".claude", "projects", "-work-my-project");
		await mkdir(project, { recursive: true });
		await writeFile(
			join(project, `${SESSION}.jsonl`),
			await readFile(FIXTURE, "utf8"),
		);
		const untitled = [
			{ type: "user", uuid: "x1", isMeta: true, message: { content: "meta" } },
			{
				type: "user",
				uuid: "x2",
				timestamp: "2026-09-21T08:00:00.000Z",
				message: { content: [{ type: "text", text: "Second\n  session" }] },
			},
		];
		await writeFile(
			join(project, "second.jsonl"),
			untitled.map((each) => JSON.stringify(each)).join("\n"),
		);
		// A session nobody wrote in is not offered, as Claude's own /resume does.
		await writeFile(join(project, "empty.jsonl"), "");
		await touch(join(project, `${SESSION}.jsonl`), 1_000);
		await touch(join(project, "second.jsonl"), 2_000);
		await touch(join(project, "empty.jsonl"), 3_000);

		const sessions = await listPastSessions(
			{ runtime: fakeRuntime(dir), profile: CLAUDE },
			"/work/my.project",
		);
		expect(sessions).toEqual([
			{
				id: "second",
				title: "Second session",
				updatedAt: Date.parse("2026-09-21T08:00:00.000Z"),
				cwd: "/work/my.project",
				resumableHere: true,
			},
			{
				id: SESSION,
				title: "List and read the source files",
				updatedAt: Date.parse("2026-09-20T10:03:01.000Z"),
				cwd: "/home/testuser/project",
				// The branch its last line was on.
				branch: "main",
				resumableHere: true,
			},
		]);
	});

	it("names a session by what a person first said: not by a task's end, however many come first, nor by a compaction's summary", async () => {
		const project = join(dir, ".claude", "projects", "-work-told");
		await mkdir(project, { recursive: true });
		const user = (content: unknown, more = {}) =>
			JSON.stringify({
				type: "user",
				uuid: "u",
				message: { content },
				...more,
			});
		const ended =
			"<task-notification><task-id>t</task-id><status>completed</status></task-notification>";
		await writeFile(
			join(project, "s1.jsonl"),
			[
				user("The summary", { isCompactSummary: true }),
				...Array.from({ length: 6 }, () => user(ended)),
				user([{ type: "text", text: `<system-reminder>r${ended}` }]),
				user([
					{ type: "text", text: "Fix the build" },
					{ type: "text", text: ended },
				]),
				user("And the tests"),
			].join("\n"),
		);
		await writeFile(
			join(project, "s2.jsonl"),
			user(
				"<command-message>review</command-message><command-name>/review</command-name><command-args>42</command-args>",
			),
		);
		await touch(join(project, "s1.jsonl"), 2_000);
		await touch(join(project, "s2.jsonl"), 1_000);
		expect(
			(
				await listPastSessions(
					{ runtime: fakeRuntime(dir), profile: CLAUDE },
					"/work/told",
				)
			).map(({ title }) => title),
		).toEqual([expect.stringMatching(/^Fix the build/u), "/review 42"]);
	});

	it("reads every project's sessions when asked for all of them, newest first across directories, and says which can go on here", async () => {
		const projects = join(dir, ".claude", "projects");
		const mine = join(projects, "-work-mine");
		const other = join(projects, "-work-other");
		await mkdir(mine, { recursive: true });
		await mkdir(other, { recursive: true });
		const session = (cwd: string, text: string, stamp: string) =>
			JSON.stringify({
				type: "user",
				uuid: "x",
				cwd,
				timestamp: stamp,
				message: { content: text },
			});
		await writeFile(
			join(mine, "m1.jsonl"),
			session("/work/mine", "Mine", "2026-09-20T00:00:00.000Z"),
		);
		await writeFile(
			join(other, "o1.jsonl"),
			session("/work/other", "Other's", "2026-09-22T00:00:00.000Z"),
		);
		await touch(join(mine, "m1.jsonl"), 1_000);
		await touch(join(other, "o1.jsonl"), 2_000);

		const everywhere = await listPastSessions(
			{ runtime: fakeRuntime(dir), profile: CLAUDE },
			"/work/mine",
			"everywhere",
		);
		expect(everywhere).toEqual([
			{
				id: "o1",
				title: "Other's",
				updatedAt: Date.parse("2026-09-22T00:00:00.000Z"),
				cwd: "/work/other",
				resumableHere: false,
			},
			{
				id: "m1",
				title: "Mine",
				updatedAt: Date.parse("2026-09-20T00:00:00.000Z"),
				cwd: "/work/mine",
				resumableHere: true,
			},
		]);
		expect(
			(
				await listPastSessions(
					{ runtime: fakeRuntime(dir), profile: CLAUDE },
					"/work/mine",
				)
			).map((each) => each.id),
		).toEqual(["m1"]);
	});

	it("titles a Claude session by the name a person gave it, else by Claude's title, else by its first prompt", async () => {
		const project = join(dir, ".claude", "projects", "-work-titles");
		await mkdir(project, { recursive: true });
		const prompt = {
			type: "user",
			uuid: "u1",
			timestamp: "2026-09-20T00:00:00.000Z",
			message: { content: "The first prompt" },
		};
		const aiTitle = (text: string) => ({
			type: "ai-title",
			aiTitle: text,
			sessionId: "s",
		});
		const customTitle = (text: string) => ({
			type: "custom-title",
			customTitle: text,
			sessionId: "s",
		});
		const files: Record<string, readonly object[]> = {
			// Renamed twice, and Claude titled it again after: the latest name.
			named: [
				prompt,
				aiTitle("Generated one"),
				customTitle("Given name"),
				customTitle("Given name, renamed"),
				aiTitle("Generated two"),
			],
			// Never renamed: Claude's latest title.
			generated: [prompt, aiTitle("Generated one"), aiTitle("Generated two")],
			// Neither: the first prompt.
			bare: [prompt],
		};
		let age = 0;
		for (const [id, lines] of Object.entries(files)) {
			const file = join(project, `${id}.jsonl`);
			await writeFile(
				file,
				lines.map((each) => JSON.stringify(each)).join("\n"),
			);
			await touch(file, (age += 1_000));
		}

		const titles = (
			await listPastSessions(
				{ runtime: fakeRuntime(dir), profile: CLAUDE },
				"/work/titles",
			)
		).map((each) => [each.id, each.title]);
		expect(titles).toEqual([
			["bare", "The first prompt"],
			["generated", "Generated two"],
			["named", "Given name, renamed"],
		]);
	});

	it("has none for a directory Claude never ran in", async () => {
		expect(
			await listPastSessions(
				{ runtime: fakeRuntime(dir), profile: CLAUDE },
				"/work/elsewhere",
			),
		).toEqual([]);
	});

	it("asks Codex's app-server, holding its input open until it has answered", async () => {
		const codex = join(dir, "codex");
		const requests = join(dir, "requests");
		const quit = join(dir, "quit");
		// A fake that answers the list a moment later — in JSON spaced the way
		// another serializer spaces it — and at end of input
		// quits without answering what is still in flight — which is what
		// app-server does, and why the input has to stay open. (What is in
		// flight sees that it quit, rather than being killed by a pid that
		// may be another process's by then.)
		await writeFile(
			codex,
			`#!/bin/sh
[ "$*" = "-c a=b app-server" ] || { echo "argv: $*" >&2; exit 2; }
while IFS= read -r line; do
	printf '%s\\n' "$line" >>"${requests}"
	case $line in
	*'"initialize"'*) printf '%s\\n' '{"id":1,"result":{"userAgent":"fake"}}' ;;
	*'"thread/list"'*) { sleep 0.3; [ -e "${quit}" ] || printf '%s\\n' '{"method":"note","params":{}}' '{"id": 2, "result": {"data":[{"id":"t-new","preview":"Fix it","name":"Named","updatedAt":20,"cwd":"/work/project","gitInfo":{"sha":null,"branch":"feature/128-wip","originUrl":null}},{"id":"t-old","preview":"First\\nmessage","name":null,"updatedAt":10,"cwd":"/work/elsewhere"}],"nextCursor":null,"backwardsCursor":null}}'; } & ;;
	esac
done
: >"${quit}"
`,
		);
		await chmod(codex, 0o755);
		const sessions = await listPastSessions(
			{
				runtime: fakeRuntime(dir),
				profile: { ...CODEX, command: codex, args: ["-c", "a=b"] },
			},
			"/work/project",
		);
		expect(sessions).toEqual([
			{
				id: "t-new",
				title: "Named",
				updatedAt: 20_000,
				cwd: "/work/project",
				branch: "feature/128-wip",
				resumableHere: true,
			},
			{
				id: "t-old",
				title: "First message",
				updatedAt: 10_000,
				cwd: "/work/elsewhere",
				resumableHere: true,
			},
		]);
		const asked = (await readFile(requests, "utf8"))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as { method: string; params?: unknown });
		expect(asked.map((each) => each.method)).toEqual([
			"initialize",
			"initialized",
			"thread/list",
		]);
		expect(asked[2]!.params).toEqual({
			cwd: "/work/project",
			limit: 50,
			sortKey: "updated_at",
		});
	});

	it("says what was being asked when the machine gives no answer at all", async () => {
		const runtime = {
			...fakeRuntime(dir),
			exec: () => Promise.reject(new Refusal("terminal runtime timed out")),
		} as Runtime;
		expect(
			await drawnAs(
				listPastSessions({ runtime, profile: CODEX }, "/work/project"),
			),
		).toMatchObject({
			code: "sessions_unreadable",
			detail:
				"codex app-server がスレッドを一覧できませんでした: terminal runtime timed out",
		});
	});

	it("says the machine's words when it answers Claude's listing with a failure", async () => {
		const runtime = {
			...fakeRuntime(dir),
			exec: () =>
				Promise.resolve(
					anExecResult({ code: 71, stderr: "cd: permission denied" }),
				),
		} as Runtime;
		expect(
			await drawnAs(
				listPastSessions({ runtime, profile: CLAUDE }, "/work/project"),
			),
		).toMatchObject({
			code: "sessions_unreadable",
			detail: expect.stringContaining(
				"の Claude のセッションを一覧できませんでした",
			) as string,
		});
	});

	const codexListing = (stdout: string, stderr = "") =>
		listPastSessions(
			{
				runtime: programSaying(fakeRuntime(dir), stdout, stderr),
				profile: CODEX,
			},
			"/work/project",
		);

	it("leaves out a Codex thread whose id leads out of its folder, and lists the rest", async () => {
		const thread = (id: string) => ({
			id,
			preview: "hi",
			name: null,
			updatedAt: 1,
			cwd: "/work/app",
		});
		const answer = {
			id: 2,
			result: { data: [thread("../elsewhere"), thread("t-1")] },
		};
		expect(
			(await codexListing(JSON.stringify(answer))).map((one) => one.id),
		).toEqual(["t-1"]);
	});

	it("says what Codex said when it refuses, or that it ended without answering", async () => {
		expect(
			await drawnAs(
				codexListing(
					'{"id":1,"result":{}}\n{"id":2,"error":{"code":-32600,"message":"no such cwd"}}\n',
				),
			),
		).toMatchObject({
			code: "sessions_unreadable",
			detail:
				"codex app-server がスレッドを一覧できませんでした: no such cwd (-32600)",
		});
		expect(
			await drawnAs(codexListing("", "error: not logged in\n")),
		).toMatchObject({
			code: "sessions_unreadable",
			detail:
				"codex app-server がスレッドを一覧できませんでした: codex app-server が答えずに終了しました: error: not logged in",
		});
	});
});

describe("a session's preview", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "devhub-preview-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("is the last messages of a Claude session, read from the end of its file", async () => {
		const project = join(dir, ".claude", "projects", "-work-project");
		await mkdir(project, { recursive: true });
		const filler = JSON.stringify({
			type: "progress",
			data: "x".repeat(300_000),
		});
		await writeFile(
			join(project, `${SESSION}.jsonl`),
			`${filler}\n${await readFile(FIXTURE, "utf8")}`,
		);
		const preview = await previewPastSession(
			{ runtime: fakeRuntime(dir), profile: CLAUDE },
			SESSION,
			"/work/project",
		);
		expect(preview.at(-1)).toEqual({ role: "agent", text: "It is empty." });
		expect(preview.some((line) => line.role === "person")).toBe(true);
		expect(preview.length).toBeLessThanOrEqual(6);
	});

	it("is the last messages of a Codex rollout, found by its thread id", async () => {
		const day = join(dir, ".codex", "sessions", "2026", "09", "20");
		await mkdir(day, { recursive: true });
		const line = (type: string, message: string) =>
			JSON.stringify({ type: "event_msg", payload: { type, message } });
		await writeFile(
			join(day, "rollout-2026-09-20T10-00-00-t-1.jsonl"),
			[
				JSON.stringify({ type: "session_meta", payload: { id: "t-1" } }),
				line("user_message", "Fix the title"),
				JSON.stringify({
					type: "response_item",
					payload: { type: "reasoning" },
				}),
				line("agent_message", "Fixed."),
			].join("\n"),
		);
		expect(
			await previewPastSession(
				{ runtime: fakeRuntime(dir), profile: CODEX },
				sessionId("t-1"),
				"/work/project",
			),
		).toEqual([
			{ role: "person", text: "Fix the title" },
			{ role: "agent", text: "Fixed." },
		]);
	});

	it("says it could not read the session's end, as its own failure, when the file is not there", async () => {
		expect(
			await drawnAs(
				previewPastSession(
					{ runtime: fakeRuntime(dir), profile: CLAUDE },
					SESSION,
					"/work/project",
				),
			),
		).toMatchObject({
			code: "sessions_unreadable",
			detail: expect.stringContaining(
				`DevHub はセッション ${SESSION}`,
			) as string,
		});
	});
});

describe("OpenCode's sessions, asked of its own commands", () => {
	let dir: string;
	let opencode: SessionProfile;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "devhub-resume-opencode-"));
		const command = join(dir, "opencode");
		const kept = [
			{ id: "ses_new", title: "Newer", updated: 2_000, directory: dir },
			{ id: "ses_old", title: "Older", updated: 1_000, directory: dir },
			{ id: "ses_far", title: "Elsewhere", updated: 3_000, directory: "/far" },
		];
		const said = {
			messages: [
				{ info: { role: "user" }, parts: [{ type: "text", text: "hello" }] },
				{ info: { role: "assistant" }, parts: [{ type: "text", text: "hi" }] },
			],
		};
		await writeFile(
			command,
			`#!/bin/sh
case "$1 $2" in
"session list") cat <<'EOF'
${JSON.stringify(kept)}
EOF
;;
"export ses_new") cat <<'EOF'
${JSON.stringify(said)}
EOF
;;
*) echo "unexpected: $*" >&2; exit 64 ;;
esac
`,
			{ mode: 0o755 },
		);
		opencode = { ...CLAUDE, kind: "opencode", command };
	});
	afterEach(() => rm(dir, { recursive: true, force: true }));

	it("lists those of the folder, newest first", async () => {
		const listed = await listPastSessions(
			{ runtime: fakeRuntime(dir), profile: opencode },
			dir,
		);
		expect(listed.map((one) => one.id)).toEqual(["ses_new", "ses_old"]);
	});

	it("previews one, and says whether one is still kept", async () => {
		const runtime: Runtime = {
			...fakeRuntime(dir),
			stat: () => Promise.resolve("directory"),
		};
		expect(
			await previewPastSession(
				{ runtime, profile: opencode },
				sessionId("ses_new"),
				dir,
			),
		).toEqual([
			{ role: "person", text: "hello" },
			{ role: "agent", text: "hi" },
		]);
		expect(
			await sessionPresent(
				{ runtime, profile: opencode },
				dir,
				sessionId("ses_old"),
			),
		).toBe(true);
		expect(
			await sessionPresent(
				{ runtime, profile: opencode },
				dir,
				sessionId("ses_gone"),
			),
		).toBe(false);
	});
});

describe("a Workspace's sessions across its repository's worktrees", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "devhub-resume-across-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	/** `/work/widget` and its worktree `/work/widget_topic`; `/work/widget_gone` was one. */
	const REPOSITORY: RepositoryWorktrees = {
		worktrees: [
			{ path: "/work/widget", branch: "main" },
			{ path: "/work/widget_topic", branch: "topic" },
		],
		siblingPrefix: "/work/widget_",
		removed: [],
	};

	async function claudeSession(
		cwd: string,
		id: string,
		text: string,
		seconds: number,
		branch?: string,
	): Promise<void> {
		const project = join(dir, ".claude", "projects", claudeProjectName(cwd));
		await mkdir(project, { recursive: true });
		await writeFile(
			join(project, `${id}.jsonl`),
			JSON.stringify({
				type: "user",
				uuid: "x",
				cwd,
				...(branch === undefined ? {} : { gitBranch: branch }),
				timestamp: new Date(seconds * 1000).toISOString(),
				message: { content: text },
			}),
		);
		await touch(join(project, `${id}.jsonl`), seconds);
	}

	it("offers a removed worktree's session whatever became of its branch: the resume makes the worktree again", async () => {
		await claudeSession("/work/widget_gone", "kept", "Kept", 3_000, "old");
		await claudeSession("/work/widget_lost", "lost", "Lost", 2_000, "deleted");
		await claudeSession("/work/widget_bare", "bare", "Bare", 1_000);

		const sessions = await listPastSessions(
			{ runtime: fakeRuntime(dir), profile: CLAUDE },
			"/work/widget",
			"here",
			{ repository: REPOSITORY },
		);

		expect(sessions.map((one) => [one.id, one.worktree])).toEqual([
			["kept", { path: "/work/widget_gone", branch: "old", present: false }],
			[
				"lost",
				{ path: "/work/widget_lost", branch: "deleted", present: false },
			],
			["bare", { path: "/work/widget_bare", present: false }],
		]);
	});

	it("lists the session of a worktree DevHub removed under its clone whatever the folder was named, on the branch DevHub recorded", async () => {
		// Named by its caller (not `widget_…`), and the CLI's last line says
		// another branch than the one the worktree was on.
		await claudeSession("/work/named", "named", "Named", 3_000, "main");
		await claudeSession("/work/named/pkg", "inner", "Inner", 2_000, "main");
		await claudeSession("/work/dropped", "dropped", "Dropped", 1_000, "main");
		// Another repository's, beside it.
		await claudeSession("/work/other", "other", "Other", 500, "main");

		const sessions = await listPastSessions(
			{ runtime: fakeRuntime(dir), profile: CLAUDE },
			"/work/widget",
			"here",
			{
				repository: {
					...REPOSITORY,
					removed: [
						{ path: "/work/named", branch: "old" },
						{ path: "/work/dropped", branch: "deleted" },
					],
				},
			},
		);

		expect(sessions.map((one) => [one.id, one.worktree])).toEqual([
			["named", { path: "/work/named", branch: "old", present: false }],
			["inner", { path: "/work/named", branch: "old", present: false }],
			["dropped", { path: "/work/dropped", branch: "deleted", present: false }],
		]);
	});

	it("still finds Claude's session of a folder that is gone, under the path it ran in", async () => {
		await claudeSession("/work/widget_gone", "gone", "Gone", 3_000, "old");
		// The folder is gone (it has no real path); the session's file is not.
		const runtime: Runtime = {
			...fakeRuntime(dir),
			stat: async (path) =>
				path === "/work/widget_gone"
					? "absent"
					: await stat(path).then(
							(found) => (found.isFile() ? "file" : "directory"),
							() => "absent" as const,
						),
			realpath: () =>
				Promise.reject(new Error("a gone folder has no real path")),
		};
		expect(
			await claudeSessionPresent(
				{ runtime, profile: CLAUDE },
				"/work/widget_gone",
				sessionId("gone"),
			),
		).toBe(true);
		expect(
			await claudeSessionPresent(
				{ runtime, profile: CLAUDE },
				"/work/widget_gone",
				sessionId("x"),
			),
		).toBe(false);
	});

	it("asks the CLI by the id, so a session older than any listing shows is still there", async () => {
		// More sessions than a listing offers: the oldest is not listed, and
		// Claude still keeps it.
		for (let at = 0; at <= 50; at += 1)
			await claudeSession("/work/widget", `s${String(at)}`, "S", 1_000 + at);
		const runtime: Runtime = {
			...fakeRuntime(dir),
			stat: async (path) =>
				await stat(path).then(
					(found) => (found.isFile() ? "file" : "directory"),
					() => "absent" as const,
				),
		};
		const listed = await listPastSessions(
			{ runtime, profile: CLAUDE },
			"/work/widget",
		);
		expect(listed.map((one) => one.id)).not.toContain("s0");
		expect(
			await sessionPresent(
				{ runtime, profile: CLAUDE },
				"/work/widget",
				sessionId("s0"),
			),
		).toBe(true);
		expect(
			await sessionPresent(
				{ runtime, profile: CLAUDE },
				"/work/widget",
				sessionId("never"),
			),
		).toBe(false);
		// Codex: a rollout named for the thread, live or archived.
		const day = join(dir, ".codex", "sessions", "2026", "01", "02");
		await mkdir(day, { recursive: true });
		await writeFile(
			join(day, "rollout-2026-01-02T03-04-05-t-live.jsonl"),
			"{}\n",
		);
		const archived = join(dir, ".codex", "archived_sessions");
		await mkdir(archived, { recursive: true });
		await writeFile(
			join(archived, "rollout-2026-01-01T03-04-05-t-old.jsonl"),
			"{}\n",
		);
		expect(
			await sessionPresent(
				{ runtime, profile: CODEX },
				"/work/widget",
				sessionId("t-live"),
			),
		).toBe(true);
		expect(
			await sessionPresent(
				{ runtime, profile: CODEX },
				"/work/widget",
				sessionId("t-old"),
			),
		).toBe(true);
		expect(
			await sessionPresent(
				{ runtime, profile: CODEX },
				"/work/widget",
				sessionId("t-gone"),
			),
		).toBe(false);
		// A thread id Codex makes (a UUIDv7) names the day it started: only
		// that day's folder, the days beside it and the archive are listed.
		const v7 = sessionId("01936f2a-1c00-7abc-8def-0123456789ab");
		expect(codexThreadFolders(v7)).toEqual([
			"sessions/2024/11/27",
			"sessions/2024/11/26",
			"sessions/2024/11/28",
			"archived_sessions",
		]);
		expect(codexThreadFolders(aSessionId("t-live"))).toEqual([
			"sessions/*/*/*",
			"archived_sessions",
		]);
		// Written the next day in the machine's own time.
		const local = join(dir, ".codex", "sessions", "2024", "11", "28");
		await mkdir(local, { recursive: true });
		await writeFile(
			join(local, `rollout-2024-11-28T04-47-30-${v7}.jsonl`),
			"{}\n",
		);
		expect(
			await sessionPresent({ runtime, profile: CODEX }, "/work/widget", v7),
		).toBe(true);
		// Elsewhere in the tree is not where Codex writes it: not looked for.
		const stray = sessionId("01936f2a-1c00-7abc-8def-0123456789ac");
		await writeFile(
			join(day, `rollout-2026-01-02T03-04-05-${stray}.jsonl`),
			"{}\n",
		);
		expect(
			await sessionPresent({ runtime, profile: CODEX }, "/work/widget", stray),
		).toBe(false);
	});

	it("lists Claude's sessions of every worktree, a removed one's included, each saying which, and named by their Agents", async () => {
		await claudeSession("/work/widget", "here", "Here", 1_000, "main");
		await claudeSession("/work/widget_topic", "topic", "On topic", 2_000, "x");
		await claudeSession("/work/widget_gone", "gone", "Gone", 3_000, "old");
		// Escapes like a worktree's folder, and is another repository.
		await claudeSession("/work/widget-bridge", "bridge", "Bridge", 4_000);
		await claudeSession("/work/unrelated", "far", "Far", 5_000);

		const sessions = await listPastSessions(
			{ runtime: fakeRuntime(dir), profile: CLAUDE },
			"/work/widget",
			"here",
			{
				repository: REPOSITORY,
				known: (id): KnownSession | undefined =>
					id === "topic"
						? { name: "Refactor bot" }
						: id === "here"
							? { meta: { parent: "orch" }, liveAgentId: anAgentId("a1") }
							: id === "gone"
								? { meta: {} }
								: undefined,
			},
		);
		expect(sessions).toEqual([
			{
				id: "gone",
				title: "Gone",
				updatedAt: 3_000_000,
				cwd: "/work/widget_gone",
				branch: "old",
				resumableHere: false,
				worktree: { path: "/work/widget_gone", branch: "old", present: false },
			},
			{
				id: "topic",
				title: "On topic",
				updatedAt: 2_000_000,
				cwd: "/work/widget_topic",
				branch: "x",
				resumableHere: false,
				// The branch checked out there now, over the one the CLI recorded.
				worktree: {
					path: "/work/widget_topic",
					branch: "topic",
					present: true,
				},
				agentName: "Refactor bot",
			},
			{
				id: "here",
				title: "Here",
				updatedAt: 1_000_000,
				cwd: "/work/widget",
				branch: "main",
				resumableHere: true,
				meta: { parent: "orch" },
				liveAgentId: "a1",
			},
		]);
	});

	it("leaves out Codex's imported threads, and asks for every worktree's and the removed ones'", async () => {
		const codex = join(dir, "codex");
		const requests = join(dir, "requests");
		await mkdir(join(dir, ".codex"), { recursive: true });
		await writeFile(
			join(dir, ".codex", "external_agent_session_imports.json"),
			JSON.stringify({
				records: [
					{
						source_path: "/home/u/.claude/projects/x/s.jsonl",
						content_sha256: "ab",
						imported_thread_id: "t-imported",
						imported_at: 1,
					},
				],
				detected_connector_records: [],
			}),
		);
		const thread = (id: string, cwd: string, updatedAt: number) =>
			JSON.stringify({ id, preview: id, name: null, updatedAt, cwd });
		const answer = (id: number, threads: string[]) =>
			`{"id":${String(id)},"result":{"data":[${threads.join(",")}],"nextCursor":null}}`;
		await writeFile(
			codex,
			`#!/bin/sh
while IFS= read -r line; do
	printf '%s\\n' "$line" >>"${requests}"
	case $line in
	*'"initialize"'*) printf '%s\\n' '{"id":1,"result":{}}' ;;
	*'"id":2'*) printf '%s\\n' '${answer(2, [thread("t-here", "/work/widget", 30), thread("t-topic", "/work/widget_topic/src", 20), thread("t-imported", "/work/widget", 40)])}' ;;
	*'"id":3'*) sleep 0.2; printf '%s\\n' '${answer(3, [thread("t-gone", "/work/widget_gone", 25), thread("t-far", "/work/far", 50), thread("t-here", "/work/widget", 30)])}' ;;
	esac
done
`,
		);
		await chmod(codex, 0o755);

		const sessions = await listPastSessions(
			{ runtime: fakeRuntime(dir), profile: { ...CODEX, command: codex } },
			"/work/widget",
			"here",
			{ repository: REPOSITORY },
		);
		expect(
			sessions.map((each) => [each.id, each.resumableHere, each.worktree]),
		).toEqual([
			["t-here", true, undefined],
			["t-gone", false, { path: "/work/widget_gone", present: false }],
			[
				"t-topic",
				false,
				{ path: "/work/widget_topic", branch: "topic", present: true },
			],
		]);
		const asked = (await readFile(requests, "utf8"))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as { id?: number; params?: unknown });
		expect(asked.find((each) => each.id === 2)?.params).toEqual({
			cwd: ["/work/widget", "/work/widget_topic"],
			limit: 50,
			sortKey: "updated_at",
			excludedThreadIds: ["t-imported"],
		});
		expect(asked.find((each) => each.id === 3)?.params).toEqual({
			limit: 200,
			sortKey: "updated_at",
			excludedThreadIds: ["t-imported"],
		});
	});

	it("reads Codex's import ledger as the threads it names, and nothing from one that is not there", async () => {
		expect([
			...importedThreadIds(
				'{"records":[{"imported_thread_id":"a"},{"imported_thread_id":"b"},{"title":"x"}]}',
			),
		]).toEqual(["a", "b"]);
		expect(
			(
				await codexImportedThreads({
					runtime: fakeRuntime(dir),
					profile: CODEX,
				})
			).size,
		).toBe(0);
	});

	it("keeps every directory's sessions when asked for all of them, saying which ran in a worktree", () => {
		const session = (id: SessionId, cwd: string) => ({
			id,
			title: id,
			updatedAt: 1,
			cwd,
			branch: undefined,
			resumableHere: true,
		});
		expect(
			placeSessions(
				"codex",
				[
					session(sessionId("a"), "/work/widget"),
					session(sessionId("b"), "/work/widget_topic"),
					session(sessionId("c"), "/work/far"),
				],
				{ cwd: "/work/widget", scope: "everywhere", repository: REPOSITORY },
			).map((each) => [each.id, each.worktree?.path]),
		).toEqual([
			["a", undefined],
			["b", "/work/widget_topic"],
			["c", undefined],
		]);
	});

	it("carries a Claude session over to the folder it is resumed in, once", async () => {
		await claudeSession("/work/widget_gone", "s1", "Gone", 1_000);
		await mkdir(
			join(dir, ".claude", "projects", "-work-widget-gone", "s1", "subagents"),
			{ recursive: true },
		);
		await carryClaudeSession(
			{ runtime: fakeRuntime(dir), profile: CLAUDE },
			"/work/widget_gone",
			"/work/widget_topic",
			sessionId("s1"),
		);
		const moved = join(dir, ".claude", "projects", "-work-widget-topic");
		expect(await readdir(moved)).toEqual(["s1", "s1.jsonl"].sort());
		// Already there: nothing is done again.
		await carryClaudeSession(
			{ runtime: fakeRuntime(dir), profile: CLAUDE },
			"/work/widget_gone",
			"/work/widget_topic",
			sessionId("s1"),
		);
		await expect(
			carryClaudeSession(
				{ runtime: fakeRuntime(dir), profile: CLAUDE },
				"/work/widget_gone",
				"/work/widget",
				sessionId("missing"),
			),
		).rejects.toThrow(/there is no/u);
	});
});
