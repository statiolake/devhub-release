/**
 * The folder of a Workspace asked for (`openedFolder.ts`), against real
 * folders and a real repository: found where it is, its worktree made first,
 * or the reason why not.
 */

import type { EffectOf } from "../../model/coordinator.js";
import { type AgentId, agentId } from "../../model/ids.js";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	operationId,
	operationToken,
	requestedLocation,
	type ProviderEvent,
} from "../../model/intents.js";
import {
	newWorktreeDirectory,
	type WorktreeWanted,
	type WorktreeWork,
} from "../../model/worktrees.js";
import { heldMachines } from "../runtime/machineHolds.js";
import type { ExecRequest } from "../runtime/runtime.js";
import { ensureWorktree } from "./gitCheckouts.js";
import { runGit, type GitCommand, gitIn } from "./git.js";
import { command as untrusting, TRUSTING } from "./gitRepository.testKit.js";
import type { BoardNotice } from "./noticeBoard.js";
import { OpenedFolders } from "./openedFolder.js";

const token = operationToken(
	operationId("550e8400-e29b-41d4-a716-446655440000"),
	1,
);
// A hook of the repository's runs in these.
const command: GitCommand = { ...untrusting, trust: TRUSTING };

let parent: string;
beforeEach(async () => {
	parent = await realpath(await mkdtemp(join(tmpdir(), "devhub-opened-")));
});
afterEach(async () => {
	await rm(parent, { recursive: true, force: true });
});

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");
/** Its Workspace closed before it was open, one Agent asked for in it. */
const left: EffectOf<"leave_opening"> = {
	kind: "leave_opening",
	agentIds: [AGENT],
	resolving: token,
};

function folders(
	git = () => Promise.resolve(command),
	heard: (step: string | undefined) => void = () => undefined,
) {
	const events: ProviderEvent[] = [];
	const said: (string | undefined)[] = [];
	const notices: BoardNotice[] = [];
	const went: string[] = [];
	const closed: AgentId[] = [];
	const opened = new OpenedFolders({
		gitCommand: git,
		says: (_id, step) => {
			said.push(step);
			heard(step);
		},
		accept: (event) => events.push(event),
		closeAgent: (id) => closed.push(id),
		mainWorktreeOf: ({ path }) =>
			path === "/src/app_other" ? "/src/app" : undefined,
		report: (notice) => notices.push(notice),
		open: (location) => went.push(location.path),
	});
	const find = (path: string, worktree?: WorktreeWanted) =>
		opened.find({
			kind: "resolve_workspace_path",
			token,
			location: requestedLocation({ kind: "local", path }),
			...(worktree === undefined ? {} : { worktree }),
		});
	return { closed, events, said, notices, went, opened, find };
}

const wanted = (
	branch: string,
	work: WorktreeWork = { kind: "branch" },
): WorktreeWanted => ({ clone: join(parent, "app"), work, branch });

/** The clone those are asked of, with a branch `topic`. */
async function cloned(): Promise<string> {
	const clone = join(parent, "app");
	await mkdir(clone);
	await runGit(command, ["init", "-b", "main", clone]);
	await runGit(command, ["commit", "--allow-empty", "-m", "first"], {
		cwd: clone,
	});
	await runGit(command, ["branch", "topic"], { cwd: clone });
	return clone;
}

describe("the folder of a Workspace asked for", () => {
	it("is what its machine calls it", async () => {
		const { events, find } = folders();
		await find(`${parent}/`);
		expect(events).toMatchObject([
			{ type: "workspace_path_resolved", location: { path: parent } },
		]);
	});

	it("says why it is none: which one to whoever asked, and the reason alone for its row", async () => {
		const file = join(parent, "file");
		await writeFile(file, "");
		const { events, find } = folders();
		await find(file);
		const [event] = events;
		if (event?.type !== "workspace_path_unresolved")
			throw new Error("it was found");
		expect(event.reason).toContain(file);
		expect(event.failure).toMatchObject({
			code: "workspace_unavailable",
			detail: `フォルダをワークスペースとして開けませんでした: ${event.reason}`,
		});
		expect(events[0]).not.toHaveProperty("askerSays");
		// One that is not there: its name once, too.
		const gone = join(parent, "gone");
		await find(gone);
		const missing = events[1];
		if (missing?.type !== "workspace_path_unresolved")
			throw new Error("it was found");
		expect(missing.failure.detail?.split(gone)).toHaveLength(2);
	});

	it("is its branch's worktree, made where git puts it, or git's refusal, which whoever asked says", async () => {
		await cloned();
		const { events, said, find } = folders();
		await find("/not/where/it/goes", wanted("topic"));
		expect(events).toMatchObject([
			{
				type: "workspace_path_resolved",
				location: { path: join(parent, "app_topic") },
			},
		]);
		expect(said).toEqual(["worktree", undefined]);
		events.length = 0;
		await find("/not/where/it/goes", wanted("never-was"));
		expect(events).toMatchObject([
			{
				type: "workspace_path_unresolved",
				failure: { code: "workspace_unavailable" },
				reason: expect.stringContaining("never-was"),
				askerSays: true,
			},
		]);
	});

	it("keeps what the fetch of an assignment came to, for whoever asked", async () => {
		const clone = await cloned();
		const origin = join(parent, "origin.git");
		await runGit(command, ["init", "--bare", "-b", "main", origin]);
		await runGit(command, ["remote", "add", "origin", origin], { cwd: clone });
		await runGit(command, ["push", "origin", "main"], { cwd: clone });
		const { opened, find } = folders();
		const assigned = wanted("feature/128-wip", { kind: "issue", number: 128 });
		await find("/not/where/it/goes", assigned);
		expect(opened.fetchFor(assigned)).toBe("fetched");
		const picked = wanted("topic");
		await find("/not/where/it/goes", picked);
		expect(opened.fetchFor(picked)).toBeUndefined();
	});

	it("is expected where the work's worktree goes, beside the clone's main one", () => {
		const { opened } = folders();
		const at = (
			path: string,
			more: Partial<WorktreeWanted> = {},
			listed?: string,
		) =>
			opened.expected(
				{ kind: "local", path },
				{ ...wanted("fix/login"), clone: path, ...more },
				listed,
			).path;
		const usual = at("/src/app");
		expect(usual).toBe(newWorktreeDirectory("/src/app", wanted("fix/login")));
		expect(at("/src/app_other")).toBe(usual);
		expect(at("/src/app", { folderName: "app_mine" })).toBe("/src/app_mine");
		expect(at("/src/app", { folder: "/tmp/ran-here" })).toBe("/tmp/ran-here");
		expect(at("/src/app", {}, "/src/listed")).toBe("/src/listed");
	});

	it("is let go at once when its Workspace is closed, whatever git does", async () => {
		const git = Promise.withResolvers<GitCommand>();
		const { events, said, closed, opened, find } = folders(() => git.promise);
		const finding = find("/not/where/it/goes", wanted("topic"));
		opened.leave(left);
		expect(events).toMatchObject([{ type: "workspace_path_unresolved" }]);
		expect(closed).toEqual([AGENT]);
		git.resolve(command);
		await finding;
		// What comes after is late, and the coordinator drops it.
		expect(said).toEqual([]);
	});

	it("is said when its Workspace is closed once it is made", async () => {
		await cloned();
		const kept = join(parent, "app_topic");
		// As it is locked, the last git of its making, and right after it.
		for (const at of ["lock", "made"]) {
			const exec = (request: ExecRequest) => {
				if (at === "lock" && request.argv.includes("lock")) opened.leave(left);
				return command.runtime.exec(request);
			};
			const runtime = new Proxy(command.runtime, {
				get(target, name) {
					if (name === "exec") return exec;
					const own: unknown = Reflect.get(target, name, target);
					return typeof own === "function"
						? (own.bind(target) as unknown)
						: own;
				},
			});
			const { notices, opened, find } = folders(
				() => Promise.resolve({ ...command, runtime }),
				(step) => {
					if (at === "made" && step === undefined) opened.leave(left);
				},
			);
			await find("/not/where/it/goes", wanted("topic"));
			await expect.poll(() => notices.length).toBe(1);
			expect(notices[0]?.summary).toContain(kept);
			await runGit(command, ["worktree", "remove", "-f", "-f", kept], {
				cwd: join(parent, "app"),
			});
		}
	});

	it("is said, with the way to it, when it was let go and could not be taken away", async () => {
		const clone = await cloned();
		await mkdir(join(clone, ".git", "hooks"), { recursive: true });
		await writeFile(
			join(clone, ".git", "hooks", "post-checkout"),
			"#!/bin/sh\necho left > left-by-a-hook\n",
			{ mode: 0o755 },
		);
		/** The machines held as what was made is taken away. */
		let held: readonly string[] = [];
		const exec = (request: ExecRequest) => {
			const answer = command.runtime.exec(request);
			if (request.argv.includes("add")) opened.leave(left);
			if (request.argv.includes("remove")) held = heldMachines();
			return answer;
		};
		const runtime = new Proxy(command.runtime, {
			get(target, name) {
				if (name === "exec") return exec;
				const own: unknown = Reflect.get(target, name, target);
				return typeof own === "function" ? (own.bind(target) as unknown) : own;
			},
		});
		const { notices, went, opened, find } = folders(() =>
			Promise.resolve({ ...command, runtime }),
		);
		await find("/not/where/it/goes", wanted("topic"));
		// A turn after it, so that it is over.
		await ensureWorktree(
			gitIn(command, clone),
			{ kind: "branch", create: true },
			"after",
		);
		expect(held).toEqual(["local"]);
		const kept = join(parent, "app_topic");
		expect(notices).toHaveLength(1);
		expect(notices[0]?.summary).toContain(kept);
		const [open] = notices[0]?.actions ?? [];
		await open?.run();
		expect(went).toEqual([kept]);
	});
});
