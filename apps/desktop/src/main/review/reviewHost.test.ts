import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localRuntime } from "../runtime/registry.js";
import { ReviewHost, type ReviewHostPorts } from "./reviewHost.js";

const WS = "ws-1";

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.com",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.com",
		},
	});
}

describe("ReviewHost", () => {
	let scratch: string;
	let repo: string;
	let delivered: { agentId: string; text: string }[];
	let opened: { path: string; line: number | undefined }[];
	let agent: { id: string; name: string } | undefined;

	beforeEach(() => {
		scratch = mkdtempSync(join(tmpdir(), "review-host-"));
		const origin = join(scratch, "origin");
		repo = join(scratch, "repo");
		execFileSync("git", ["init", "-q", "-b", "main", origin]);
		writeFileSync(join(origin, "a.txt"), "one\ntwo\nthree\n");
		writeFileSync(join(origin, "gone.txt"), "bye\n");
		git(origin, "add", ".");
		git(origin, "commit", "-qm", "first");
		execFileSync("git", ["clone", "-q", origin, repo]);
		git(repo, "checkout", "-qb", "work");
		writeFileSync(join(repo, "a.txt"), "one\nTWO\nthree\nfour\n");
		git(repo, "rm", "-q", "gone.txt");
		git(repo, "commit", "-qam", "change");
		writeFileSync(join(repo, "new.txt"), "fresh\n");
		delivered = [];
		opened = [];
		agent = { id: "agent-1", name: "Builder" };
	});
	afterEach(() => rmSync(scratch, { recursive: true, force: true }));

	const hosts: ReviewHost[] = [];
	afterEach(() => {
		for (const one of hosts.splice(0)) one.close();
	});

	function host(): ReviewHost {
		const ports: ReviewHostPorts = {
			userData: scratch,
			workspace: (id) =>
				id === WS
					? { root: repo, machine: "local", runtime: localRuntime() }
					: undefined,
			git: (runtime) => Promise.resolve({ runtime, git: "git" }),
			agentBeside: () => agent,
			deliver: (agentId, text) => delivered.push({ agentId, text }),
			openInEditor: (_id, path, line) => {
				opened.push({ path, line });
				return Promise.resolve();
			},
			sideContents: () => undefined,
			sideOf: () => WS,
		};
		const made = new ReviewHost(ports);
		hosts.push(made);
		return made;
	}

	it("reads the branch's changes against the merge base with origin/HEAD", async () => {
		const review = host();
		await review.refresh(WS);
		const wire = review.wire(WS);
		expect(wire.error).toBeUndefined();
		expect(wire.base).toMatch(/^origin\/main @ [0-9a-f]{7}$/u);
		expect(wire.files).toEqual([
			{
				path: "a.txt",
				status: "M",
				added: 2,
				deleted: 1,
				blob: git(repo, "hash-object", "a.txt").trim(),
			},
			{ path: "gone.txt", status: "D", added: 0, deleted: 1 },
			{
				path: "new.txt",
				status: "?",
				blob: git(repo, "hash-object", "new.txt").trim(),
			},
		]);
		const file = await review.file(WS, "a.txt");
		expect(file.rows.map((row) => `${row.kind}${row.text}`)).toEqual([
			" one",
			"-two",
			"+TWO",
			" three",
			"+four",
		]);
		expect((await review.file(WS, "new.txt")).rows).toEqual([
			{ kind: "+", new: 1, text: "fresh" },
		]);
	});

	it("says why there is no diff, rather than showing none", async () => {
		git(repo, "remote", "set-head", "origin", "--delete");
		const review = host();
		await review.refresh(WS);
		expect(review.wire(WS).error).toMatch(/origin\/HEAD/u);
		// git's own sentence, never the failure's wire as JSON.
		expect(review.wire(WS).error).not.toMatch(
			/[{"]code|workspace_unavailable/u,
		);
		await review.act(WS, { kind: "scope", scope: "uncommitted" });
		expect(review.wire(WS).error).toBeUndefined();
		expect(review.wire(WS).files.map((one) => one.path)).toEqual(["new.txt"]);
	});

	it("diffs a repository with no origin from the branch its main worktree has checked out", async () => {
		git(repo, "remote", "remove", "origin");
		git(repo, "checkout", "-q", "main");
		git(repo, "worktree", "add", "-q", join(scratch, "linked"), "work");
		writeFileSync(join(scratch, "linked", "a.txt"), "edited\n");
		const linked = join(scratch, "linked");
		repo = linked;
		const review = host();
		await review.refresh(WS);
		const wire = review.wire(WS);
		expect(wire.error).toBeUndefined();
		expect(wire.base).toMatch(/^main @ [0-9a-f]{7}$/u);
		expect(wire.files.map((one) => [one.path, one.status])).toEqual([
			["a.txt", "M"],
			["gone.txt", "D"],
		]);
	});

	it("diffs a fresh git init, with no commit, from the empty tree", async () => {
		const fresh = join(scratch, "fresh");
		execFileSync("git", ["init", "-q", "-b", "main", fresh]);
		writeFileSync(join(fresh, "calc.py"), "x = 1\n");
		git(fresh, "add", "calc.py");
		writeFileSync(join(fresh, "calc.py"), "x = 2\n");
		repo = fresh;
		const review = host();
		await review.refresh(WS);
		const wire = review.wire(WS);
		expect(wire.error).toBeUndefined();
		expect(wire.base).toBe("コミットなし (空のツリー)");
		expect(wire.files.map((one) => [one.path, one.status])).toEqual([
			["calc.py", "A"],
		]);
		expect((await review.file(WS, "calc.py")).rows).toEqual([
			{ kind: "+", new: 1, text: "x = 2" },
		]);
	});

	it("draws an unchanged file as it is, and refuses a path outside", async () => {
		writeFileSync(join(repo, "same.txt"), "x\n");
		git(repo, "add", "same.txt");
		git(repo, "commit", "-qm", "same");
		const review = host();
		await review.act(WS, { kind: "scope", scope: "uncommitted" });
		const same = await review.file(WS, "same.txt");
		expect(same.changed).toBe(false);
		expect(same.rows).toEqual([{ kind: " ", old: 1, new: 1, text: "x" }]);
		await expect(review.file(WS, "../origin/a.txt")).rejects.toThrow(
			/not a path/u,
		);
	});

	it("sends a single comment at once, and keeps pending ones for the review", async () => {
		const review = host();
		await review.act(WS, {
			kind: "comment",
			path: "a.txt",
			side: "new",
			start: 2,
			end: 2,
			quote: "+TWO",
			body: "小文字に",
			comment: "comment",
			now: true,
		});
		expect(delivered).toHaveLength(1);
		expect(delivered[0]!.agentId).toBe("agent-1");
		expect(delivered[0]!.text).toMatch(/^マスターより: レビューコメント/u);
		expect(delivered[0]!.text).toContain("a.txt:2");
		expect(delivered[0]!.text).toContain("小文字に");

		for (const body of ["一つ目", "二つ目"])
			await review.act(WS, {
				kind: "comment",
				path: "a.txt",
				side: "new",
				start: 4,
				end: 4,
				quote: "+four",
				body,
				comment: "comment",
				now: false,
			});
		expect(delivered).toHaveLength(1);
		expect(
			review.wire(WS).comments.filter((one) => one.state === "pending"),
		).toHaveLength(2);

		await review.act(WS, { kind: "submit", summary: "全体に良い" });
		expect(delivered).toHaveLength(2);
		const sent = delivered[1]!.text;
		expect(sent).toMatch(/^マスターより: レビュー \(.*コメント 2 件\)/u);
		expect(sent).toContain("全体に良い");
		expect(sent).toContain("一つ目");
		expect(sent).toContain("二つ目");
		expect(review.wire(WS).comments.every((one) => one.state === "sent")).toBe(
			true,
		);
		// Kept across a restart.
		expect(host().wire(WS).comments).toHaveLength(3);
	});

	it("asks a question about any lines, sent at once", async () => {
		const review = host();
		await review.act(WS, {
			kind: "comment",
			path: "a.txt",
			side: "new",
			start: 1,
			end: 3,
			quote: " one\n+TWO\n three",
			body: "なぜ大文字?",
			comment: "question",
			now: false,
		});
		expect(delivered[0]!.text).toMatch(/^マスターより: コードについての質問/u);
	});

	it("refuses to send with no Agent beside it, and records nothing", async () => {
		agent = undefined;
		const review = host();
		await expect(
			review.act(WS, {
				kind: "comment",
				path: "a.txt",
				side: "new",
				start: 1,
				end: 1,
				quote: " one",
				body: "x",
				comment: "comment",
				now: true,
			}),
		).rejects.toThrow(/no Agent/u);
		expect(review.wire(WS).comments).toEqual([]);
	});

	it("opens a line in the editor by its absolute path", async () => {
		await host().act(WS, { kind: "open-editor", path: "a.txt", line: 2 });
		expect(opened).toEqual([{ path: join(repo, "a.txt"), line: 2 }]);
	});

	it("moves an unreadable file aside and says so", () => {
		writeFileSync(join(scratch, "review.json"), "{not json");
		const review = host();
		expect(review.refused).toMatch(/could not be read/u);
		expect(
			readFileSync(review.refused!.match(/moved to (\S+)/u)![1]!, "utf8"),
		).toBe("{not json");
	});

	describe("viewed marks", () => {
		const viewedOf = (review: ReviewHost) =>
			Object.fromEntries(
				review.wire(WS).files.map((one) => [one.path, one.viewed]),
			);

		it("marks files viewed, unmarks them when they change, and shows only what changed since", async () => {
			const review = host();
			await review.refresh(WS);
			await review.act(WS, {
				kind: "viewed",
				paths: ["a.txt", "gone.txt"],
				viewed: true,
			});
			expect(viewedOf(review)).toEqual({
				"a.txt": "viewed",
				"gone.txt": "viewed",
				"new.txt": undefined,
			});
			// The snapshot is kept from git gc by a ref of its own.
			const refs = git(repo, "for-each-ref", "refs/devhub-review/");
			expect(refs).toMatch(/ tree\trefs\/devhub-review\/[0-9a-f]{32}\n$/u);

			writeFileSync(join(repo, "a.txt"), "one\nTWO\nthree\nfour\nfive\n");
			await review.refresh(WS);
			expect(viewedOf(review)["a.txt"]).toBe("changed");
			const since = await review.file(WS, "a.txt", "since");
			expect(since.view).toBe("since");
			expect(since.rows.map((row) => `${row.kind}${row.text}`)).toEqual([
				" one",
				" TWO",
				" three",
				" four",
				"+five",
			]);
			// The full diff says which of its lines changed since.
			expect((await review.file(WS, "a.txt")).sinceLines).toEqual([5]);

			// The same content back: the mark is back.
			writeFileSync(join(repo, "a.txt"), "one\nTWO\nthree\nfour\n");
			await review.refresh(WS);
			expect(viewedOf(review)["a.txt"]).toBe("viewed");
			// Kept across a restart.
			const again = host();
			await again.refresh(WS);
			expect(viewedOf(again)["a.txt"]).toBe("viewed");
			await expect(again.file(WS, "a.txt", "since")).rejects.toThrow(
				/has not changed since/u,
			);
		});

		it("keeps marks per diff, and clears them (and their ref) on asking", async () => {
			const review = host();
			await review.refresh(WS);
			await review.act(WS, { kind: "viewed", paths: ["a.txt"], viewed: true });
			await review.act(WS, { kind: "scope", scope: "uncommitted" });
			expect(viewedOf(review)).toEqual({ "new.txt": undefined });
			await review.act(WS, { kind: "scope", scope: "branch" });
			expect(viewedOf(review)["a.txt"]).toBe("viewed");
			await review.act(WS, { kind: "clear-viewed" });
			expect(viewedOf(review)["a.txt"]).toBeUndefined();
			expect(git(repo, "for-each-ref", "refs/devhub-review/")).toBe("");
			await expect(
				review.act(WS, { kind: "viewed", paths: ["nope"], viewed: true }),
			).rejects.toThrow(/not one of the changed files/u);
		});

		it("diffs against a revision the person names, and remembers it", async () => {
			const review = host();
			await review.act(WS, {
				kind: "scope",
				scope: "revision",
				revision: "origin/main...",
			});
			const wire = review.wire(WS);
			expect(wire.error).toBeUndefined();
			expect(wire.base).toMatch(/^origin\/main\.\.\. @ /u);
			expect(wire.files.map((one) => one.path)).toEqual([
				"a.txt",
				"gone.txt",
				"new.txt",
			]);
			expect(wire.recent).toEqual(["origin/main..."]);
			await expect(
				review.act(WS, { kind: "scope", scope: "revision", revision: "a..b" }),
			).rejects.toThrow(/range/u);
		});

		it("reads the files again a moment after they change while followed", async () => {
			const review = host();
			await review.refresh(WS);
			const before = review.wire(WS).generation;
			review.follow(new Set([WS]));
			await new Promise((resolve) => setTimeout(resolve, 200));
			writeFileSync(join(repo, "later.txt"), "x\n");
			await vi.waitFor(
				() => {
					expect(review.wire(WS).files.map((one) => one.path)).toContain(
						"later.txt",
					);
				},
				{ timeout: 10_000, interval: 100 },
			);
			expect(review.wire(WS).generation).toBeGreaterThan(before);
		});
	});
});
