import { git } from "../../model/git.testKit.js";
import { drawnLine } from "../../model/notice.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	convertReviewEntry,
	convertReviewFile,
	REVIEW_IMPORT_KEY,
	REVIEW_STATE_KEY,
	reviewSnapshotRef,
	settleReviewImports,
	type ReviewMigrationPorts,
} from "./reviewMigration.js";
import { ExtensionStorage, workspaceKey } from "./storage.js";
import type { JsonValue } from "../../model/jsonValue.js";

const REPO = "statiolake/review-relay";
const BLOB = "0123456789abcdef0123456789abcdef01234567";

let root: string;
beforeEach(async () => {
	root = await fs.mkdtemp(join(tmpdir(), "review-migration-"));
});
afterEach(async () => {
	await fs.rm(root, { recursive: true, force: true });
});

function ports(storage = new ExtensionStorage(join(root, "storage"))) {
	const logged: string[] = [];
	const said: string[] = [];
	const gits: [string, string, readonly string[]][] = [];
	const value: ReviewMigrationPorts = {
		userData: root,
		storage,
		git: (machine, folder, args) => {
			gits.push([machine, folder, args]);
			return Promise.resolve(machine === "local" ? git(folder, ...args) : "");
		},
		log: (line) => logged.push(line),
		said: (what) => said.push(`${drawnLine(what)}\n${what.technical ?? ""}`),
	};
	return { ports: value, storage, logged, said, gits };
}

async function writeReviewFile(reviews: unknown): Promise<string> {
	const path = join(root, "review.json");
	await fs.writeFile(path, JSON.stringify({ version: 1, reviews }));
	return path;
}

const COMMENT = {
	id: 3,
	path: "a.ts",
	side: "new",
	start: 2,
	end: 4,
	quote: "x",
	body: "直す",
	kind: "comment",
	state: "sent",
	sentAt: 1700000000000,
};

describe("an entry of review.json as the extension's state", () => {
	it("takes every field, the list's flat as paths, and the marks per diff", () => {
		const converted = convertReviewEntry("local\n/w", {
			scope: "revision",
			revision: "main...",
			mode: "single",
			nextId: 4,
			comments: [COMMENT],
			recent: ["main...", "HEAD~2"],
			list: "flat",
			sinceViewed: false,
			onlyUnviewed: true,
			viewed: {
				branch: { "a.ts": BLOB, "gone.ts": "-" },
				"revision:main...": { "b.ts": BLOB },
				uncommitted: {},
			},
		});
		expect(converted.dropped).toEqual([]);
		expect(converted.state).toEqual({
			version: 1,
			scope: { kind: "revision", revision: "main..." },
			recent: ["main...", "HEAD~2"],
			list: "paths",
			sinceViewed: false,
			onlyUnviewed: true,
			mode: "single",
			nextId: 4,
			comments: [COMMENT],
		});
		expect(converted.marks).toEqual({
			version: 1,
			ref: reviewSnapshotRef("local\n/w"),
			diffs: [
				{ scope: { kind: "branch" }, marks: { "a.ts": BLOB, "gone.ts": "-" } },
				{
					scope: { kind: "revision", revision: "main..." },
					marks: { "b.ts": BLOB },
				},
			],
		});
	});

	it("is the defaults where the tab wrote nothing, with no marks", () => {
		const converted = convertReviewEntry("local\n/w", {
			scope: "branch",
			mode: "review",
			nextId: 1,
			comments: [],
		});
		expect(converted.dropped).toEqual([]);
		expect(converted.state).toMatchObject({
			scope: { kind: "branch" },
			recent: [],
			list: "tree",
			sinceViewed: true,
			onlyUnviewed: false,
		});
		expect(converted.marks).toBeUndefined();
	});

	it("drops what is malformed and says each with what it was", () => {
		const converted = convertReviewEntry("local\n/w", {
			scope: "revision",
			mode: "loud",
			nextId: 2,
			comments: [COMMENT, { ...COMMENT, body: 5 }, { ...COMMENT }],
			viewed: { branch: { "a.ts": "HEAD" }, "other:x": {} },
		});
		expect(converted.state).toMatchObject({
			scope: { kind: "branch" },
			mode: "review",
			// Above every comment's id, as the extension checks.
			nextId: 4,
			comments: [COMMENT],
		});
		expect(converted.marks).toBeUndefined();
		expect(converted.dropped).toEqual([
			'its scope (ブランチ now): {"scope":"revision"}',
			'its send mode: "loud"',
			`a comment: ${JSON.stringify({ ...COMMENT, body: 5 })}`,
			`a comment whose id is another's: ${JSON.stringify(COMMENT)}`,
			'the viewed mark of a.ts in branch: "HEAD"',
			'the viewed marks of "other:x": {}',
		]);
	});
});

describe("review.json converted at startup", () => {
	it("writes each Workspace's state and import, and deletes the file", async () => {
		const path = await writeReviewFile({
			"local\n/w": {
				scope: "uncommitted",
				mode: "review",
				nextId: 4,
				comments: [COMMENT],
				viewed: { uncommitted: { "a.ts": BLOB } },
			},
			"ssh:box\n/srv/w": {
				scope: "branch",
				mode: "review",
				nextId: 1,
				comments: [],
			},
		});
		const { ports: given, storage, said, logged } = ports();
		await convertReviewFile(given);
		const local = workspaceKey({ kind: "local" }, "/w");
		const remote = workspaceKey({ kind: "ssh", host: "box" }, "/srv/w");
		expect(await storage.get(REPO, local, REVIEW_STATE_KEY)).toMatchObject({
			scope: { kind: "uncommitted" },
			comments: [COMMENT],
		});
		expect(await storage.get(REPO, local, REVIEW_IMPORT_KEY)).toEqual({
			version: 1,
			ref: reviewSnapshotRef("local\n/w"),
			diffs: [{ scope: { kind: "uncommitted" }, marks: { "a.ts": BLOB } }],
		});
		expect(await storage.get(REPO, remote, REVIEW_STATE_KEY)).toMatchObject({
			scope: { kind: "branch" },
		});
		expect(await storage.get(REPO, remote, REVIEW_IMPORT_KEY)).toBeUndefined();
		await expect(fs.access(path)).rejects.toThrow();
		expect(said).toEqual([]);
		expect(logged).toEqual([
			"review.json: converted into the Review extension's storage and deleted",
		]);
	});

	it("drops an entry the extension keeps its own review for, and lets its ref go", async () => {
		await writeReviewFile({
			"local\n/w": {
				scope: "branch",
				mode: "review",
				nextId: 4,
				comments: [COMMENT],
				viewed: { branch: { "a.ts": BLOB } },
			},
		});
		const { ports: given, storage, said } = ports();
		const local = workspaceKey({ kind: "local" }, "/w");
		const own = { version: 1, scope: { kind: "uncommitted" } };
		await storage.set(REPO, local, REVIEW_STATE_KEY, own);
		await convertReviewFile(given);
		expect(await storage.get(REPO, local, REVIEW_STATE_KEY)).toEqual(own);
		expect(await storage.get(REPO, local, REVIEW_IMPORT_KEY)).toEqual({
			version: 1,
			ref: reviewSnapshotRef("local\n/w"),
			diffs: [],
		});
		expect(said).toHaveLength(1);
		expect(said[0]).toMatch(
			/"local:\/w" is dropped, as the Review extension keeps its own review of that folder: \{.*直す/u,
		);
	});

	it("takes a conversion cut short as its own, not the extension's", async () => {
		const entry = {
			scope: "branch",
			mode: "review",
			nextId: 1,
			comments: [],
			viewed: { branch: { "a.ts": BLOB } },
		};
		await writeReviewFile({ "local\n/w": entry });
		const first = ports();
		const local = workspaceKey({ kind: "local" }, "/w");
		const converted = convertReviewEntry("local\n/w", entry);
		// As the storage has it once it is written.
		const kept = (value: unknown) =>
			JSON.parse(JSON.stringify(value)) as JsonValue;
		await first.storage.set(
			REPO,
			local,
			REVIEW_IMPORT_KEY,
			kept(converted.marks),
		);
		await first.storage.set(
			REPO,
			local,
			REVIEW_STATE_KEY,
			kept(converted.state),
		);
		await convertReviewFile(first.ports);
		expect(first.said).toEqual([]);
		expect(await first.storage.get(REPO, local, REVIEW_IMPORT_KEY)).toEqual(
			converted.marks,
		);
	});

	it("keeps the file when a write fails, to convert it at the next start", async () => {
		const path = await writeReviewFile({
			"local\n/w": { scope: "branch", mode: "review", nextId: 1, comments: [] },
		});
		await fs.mkdir(join(root, "storage"));
		await fs.writeFile(
			join(root, "storage", "statiolake__review-relay.json"),
			"{",
		);
		const { ports: given, said } = ports();
		await convertReviewFile(given);
		await fs.access(path);
		expect(said[0]).toMatch(
			/"local:\/w" could not be written .*cannot be read.*is kept in .* and converted again at the next start/u,
		);
	});

	it("keeps only the entry that failed, and converts it alone at the next start", async () => {
		const marked = {
			scope: "branch",
			mode: "review",
			nextId: 1,
			comments: [],
			viewed: { branch: { "a.ts": BLOB } },
		};
		const path = await writeReviewFile({
			"local\n/w": marked,
			"local\n/big": {
				scope: "branch",
				mode: "review",
				nextId: 1,
				comments: [],
			},
		});
		const storage = new ExtensionStorage(join(root, "storage"));
		const local = workspaceKey({ kind: "local" }, "/w");
		const big = workspaceKey({ kind: "local" }, "/big");
		let failing = true;
		const flaky = {
			get: storage.get.bind(storage),
			entries: storage.entries.bind(storage),
			set: (...args: Parameters<ExtensionStorage["set"]>) =>
				failing && args[1] === big
					? Promise.reject(new Error("too large"))
					: storage.set(...args),
		};
		const first = ports();
		await convertReviewFile({ ...first.ports, storage: flaky });
		expect(JSON.parse(await fs.readFile(path, "utf8"))).toEqual({
			version: 1,
			reviews: {
				"local\n/big": {
					scope: "branch",
					mode: "review",
					nextId: 1,
					comments: [],
				},
			},
		});
		expect(first.said[0]).toMatch(
			/"local:\/big" could not be written .*too large/u,
		);
		// Used since: the state of /w changes, and its import is still pending.
		await storage.set(REPO, local, REVIEW_STATE_KEY, {
			version: 1,
			changed: true,
		});
		const pending = await storage.get(REPO, local, REVIEW_IMPORT_KEY);
		failing = false;
		const second = ports();
		await convertReviewFile({ ...second.ports, storage: flaky });
		expect(second.said).toEqual([]);
		expect(await storage.get(REPO, local, REVIEW_IMPORT_KEY)).toEqual(pending);
		expect(await storage.get(REPO, big, REVIEW_STATE_KEY)).toMatchObject({
			scope: { kind: "branch" },
		});
		await expect(fs.access(path)).rejects.toThrow();
	});

	it("leaves an import still pending when it drops an entry for the extension's own review", async () => {
		await writeReviewFile({
			"local\n/w": { scope: "branch", mode: "review", nextId: 1, comments: [] },
		});
		const { ports: given, storage } = ports();
		const local = workspaceKey({ kind: "local" }, "/w");
		const pending = {
			version: 1,
			ref: reviewSnapshotRef("local\n/w"),
			diffs: [{ scope: { kind: "branch" }, marks: { "a.ts": BLOB } }],
		};
		await storage.set(REPO, local, REVIEW_IMPORT_KEY, pending);
		await storage.set(REPO, local, REVIEW_STATE_KEY, { version: 1, own: true });
		await convertReviewFile(given);
		expect(await storage.get(REPO, local, REVIEW_IMPORT_KEY)).toEqual(pending);
	});

	it("moves an unreadable file aside and says so", async () => {
		await fs.writeFile(join(root, "review.json"), "{ not json");
		const { ports: given, said } = ports();
		await convertReviewFile(given);
		const left = await fs.readdir(root);
		expect(left).toContain("review.json.corrupt");
		expect(left).not.toContain("review.json");
		expect(said[0]).toMatch(/を読めませんでした（.*に移し/u);
	});

	it("drops an entry whose key names no machine and folder", async () => {
		await writeReviewFile({ "/w": { scope: "branch" } });
		const { ports: given, said } = ports();
		await convertReviewFile(given);
		expect(said[0]).toMatch(/"\/w" is dropped \(its key is not/u);
		await expect(fs.access(join(root, "review.json"))).rejects.toThrow();
	});

	it("does nothing without a review.json", async () => {
		const { ports: given, said, logged } = ports();
		await convertReviewFile(given);
		expect([...said, ...logged]).toEqual([]);
	});
});

describe("the snapshots' ref, once the extension has the marks", () => {
	function repository(): string {
		const folder = join(root, "repo");
		mkdirSync(folder);
		git(folder, "init", "-q");
		return folder;
	}

	it("is deleted with the key when diffs is empty, and left while it is not", async () => {
		const folder = repository();
		const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
			cwd: folder,
			input: "seen\n",
			encoding: "utf8",
		}).trim();
		const tree = execFileSync("git", ["mktree"], {
			cwd: folder,
			input: `100644 blob ${blob}\t${blob}\n`,
			encoding: "utf8",
		}).trim();
		const entryKey = `local\n${folder}`;
		const ref = reviewSnapshotRef(entryKey);
		git(folder, "update-ref", ref, tree);
		const { ports: given, storage, logged } = ports();
		const key = workspaceKey({ kind: "local" }, folder);
		const pending = {
			version: 1,
			ref,
			diffs: [{ scope: { kind: "branch" }, marks: { "a.ts": blob } }],
		};
		await storage.set(REPO, key, REVIEW_IMPORT_KEY, pending);
		await settleReviewImports(given);
		expect(await storage.get(REPO, key, REVIEW_IMPORT_KEY)).toEqual(pending);
		await storage.set(REPO, key, REVIEW_IMPORT_KEY, { ...pending, diffs: [] });
		await settleReviewImports(given, key);
		expect(await storage.get(REPO, key, REVIEW_IMPORT_KEY)).toBeUndefined();
		expect(git(folder, "for-each-ref", ref)).toBe("");
		expect(logged.at(-1)).toMatch(
			/are deleted, as the Review extension has its marks/u,
		);
	});

	it("says a value it cannot read and keeps it", async () => {
		const { ports: given, storage, logged } = ports();
		const key = workspaceKey({ kind: "local" }, "/w");
		await storage.set(REPO, key, REVIEW_IMPORT_KEY, { version: 2 });
		await settleReviewImports(given);
		expect(await storage.get(REPO, key, REVIEW_IMPORT_KEY)).toEqual({
			version: 2,
		});
		expect(logged[0]).toMatch(/are not deleted yet \(devhub-import is not/u);
	});
});
