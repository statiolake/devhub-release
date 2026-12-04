/**
 * The right area's レビュー tab, as main holds it (`docs/review.md`): each
 * Workspace's diff against its base, read with the Workspace's git on its
 * machine, and the person's comments on it, kept in `review.json`.
 *
 * A comment is sent to the Agent beside the area as the master's words
 * (`workerMessages.ts`) through the same queue every injected text takes:
 * it reaches the Agent as a turn of its own the moment it can take one, so
 * no Agent has to look anything up to find it. Pending comments wait here,
 * per Workspace, until the person submits them as one review.
 */

import { createHash } from "node:crypto";
import {
	existsSync,
	readFileSync,
	renameSync,
	watch as watchFiles,
	writeFileSync,
	type FSWatcher,
} from "node:fs";
import { join, posix } from "node:path";
import {
	CHANNELS,
	type ReviewAction,
	type ReviewFileView,
	type ReviewFileWire,
	type ReviewWire,
} from "../../ipc/contract.js";
import {
	addedLines,
	addedRows,
	deletedRows,
	parseRevision,
	VIEWED_DELETED,
	viewedState,
	parseChangedFiles,
	parseFileDiff,
	parseUntracked,
	REVIEW_SCOPES,
	unchangedRows,
	type ReviewComment,
	type ReviewFile,
	type ReviewListMode,
	type ReviewRow,
	type ReviewScope,
	type ReviewSendMode,
} from "../../model/review.js";
import {
	reviewCommentMessage,
	reviewSubmittedMessage,
} from "../orchestrator/workerMessages.js";
import type { Runtime, Watcher } from "../runtime/runtime.js";
import { runGit, type GitCommand } from "../shell/git.js";
import { failureText } from "../../model/wire.js";

/** The most of one file's diff, or of the file, the tab reads. */
const MAX_FILE_BYTES = 4 * 1024 * 1024 - 1;
/** Whole-file context: every line of a changed file is drawn. */
const WHOLE_FILE = "-U100000000";
/** How long the files are left to settle after a change before reading. */
const SETTLE_MS = 500;
/** How many revisions written before are offered again. */
const RECENT_REVISIONS = 10;

export interface ReviewWorkspace {
	readonly root: string;
	/** Which machine, as the key comments are kept under (`local`, `ssh:host`). */
	readonly machine: string;
	readonly runtime: Runtime;
}

export interface ReviewHostPorts {
	readonly userData: string;
	workspace(workspaceId: string): ReviewWorkspace | undefined;
	git(runtime: Runtime): Promise<GitCommand>;
	/** The Agent beside the Workspace's right area, which comments go to. */
	agentBeside(
		workspaceId: string,
	): { readonly id: string; readonly name: string } | undefined;
	/** Queue `text` for the Agent; throws when it cannot be queued. */
	deliver(agentId: string, text: string): void;
	/** Open an absolute path of the Workspace in its editor at `line`. */
	openInEditor(
		workspaceId: string,
		path: string,
		line: number | undefined,
	): Promise<void>;
	sideContents(workspaceId: string): Electron.WebContents | undefined;
	sideOf(contents: Electron.WebContents): string | undefined;
}

/** What `review.json` keeps for one Workspace folder. */
interface Kept {
	scope: ReviewScope;
	mode: ReviewSendMode;
	nextId: number;
	comments: ReviewComment[];
	/** The `revision` scope's revision, and those written before it. */
	revision?: string;
	recent?: string[];
	list?: ReviewListMode;
	sinceViewed?: boolean;
	onlyUnviewed?: boolean;
	/**
	 * Viewed marks, per diff (`diffKey`) and path: the blob of the file as
	 * it was viewed (a snapshot, kept from `git gc` by `snapshotRef`), or
	 * `VIEWED_DELETED`.
	 */
	viewed?: Record<string, Record<string, string>>;
}

interface Stored {
	readonly version: 1;
	readonly reviews: Record<string, Kept>;
}

/** What was last read with git for one Workspace. */
interface Read {
	loading: boolean;
	base?: string;
	baseLabel?: string;
	error?: string;
	files: readonly ReviewFile[];
	generation: number;
	/** What the files were at the last read: unchanged, nothing is redrawn. */
	fingerprint?: string;
	reveal?: { path: string; line?: number; seq: number };
	/** A read is running; `again` when another was asked for meanwhile. */
	running?: Promise<void>;
	again?: boolean;
}

/** What follows one Workspace's files while its tab is on screen. */
interface Follow {
	closed: boolean;
	timer?: ReturnType<typeof setTimeout>;
	head?: Watcher;
	files?: FSWatcher;
	poll?: ReturnType<typeof setInterval>;
}

export class ReviewHost {
	private readonly ports: ReviewHostPorts;
	private readonly storePath: string;
	private readonly stored: Stored;
	private readonly reads = new Map<string, Read>();
	private revealSeq = 0;
	private readonly follows = new Map<string, Follow>();
	/** Why `review.json` could not be read, said once at startup. */
	readonly refused: string | undefined;

	constructor(ports: ReviewHostPorts) {
		this.ports = ports;
		this.storePath = join(ports.userData, "review.json");
		const loaded = load(this.storePath);
		this.stored = loaded.stored;
		this.refused = loaded.refused;
	}

	install(
		handle: (
			channel: string,
			listener: (
				event: Electron.IpcMainInvokeEvent,
				...args: never[]
			) => unknown,
		) => void,
	): void {
		handle(CHANNELS.getReview, (event) =>
			this.asked(this.sideOf(event.sender)),
		);
		handle(
			CHANNELS.getReviewFile,
			(event, path: string, view: ReviewFileView) =>
				this.file(this.sideOf(event.sender), path, view),
		);
		handle(CHANNELS.reviewAct, (event, action: ReviewAction) =>
			this.act(this.sideOf(event.sender), action),
		);
	}

	private sideOf(contents: Electron.WebContents): string {
		const workspaceId = this.ports.sideOf(contents);
		if (workspaceId === undefined)
			throw new Error("this page is not a right area's");
		return workspaceId;
	}

	private workspace(workspaceId: string): ReviewWorkspace {
		const workspace = this.ports.workspace(workspaceId);
		if (workspace === undefined)
			throw new Error(`the workspace ${workspaceId} is no longer open`);
		return workspace;
	}

	private kept(workspace: ReviewWorkspace): Kept {
		const key = `${workspace.machine}\n${workspace.root}`;
		let kept = this.stored.reviews[key];
		if (kept === undefined) {
			kept = { scope: "branch", mode: "review", nextId: 1, comments: [] };
			this.stored.reviews[key] = kept;
		}
		return kept;
	}

	private save(): void {
		const part = `${this.storePath}.part`;
		writeFileSync(part, `${JSON.stringify(this.stored, null, "\t")}\n`, {
			mode: 0o600,
		});
		renameSync(part, this.storePath);
	}

	/** The marks of the diff the Workspace shows now. */
	private marks(kept: Kept): Record<string, string> {
		const key = diffKey(kept);
		kept.viewed ??= {};
		return (kept.viewed[key] ??= {});
	}

	wire(workspaceId: string): ReviewWire {
		const workspace = this.workspace(workspaceId);
		const kept = this.kept(workspace);
		const read = this.reads.get(workspaceId);
		const agent = this.ports.agentBeside(workspaceId);
		const marks = this.marks(kept);
		return {
			root: workspace.root,
			scope: kept.scope,
			mode: kept.mode,
			comments: kept.comments,
			recent: kept.recent ?? [],
			list: kept.list ?? "tree",
			sinceViewed: kept.sinceViewed ?? true,
			onlyUnviewed: kept.onlyUnviewed ?? false,
			...(kept.revision === undefined ? {} : { revision: kept.revision }),
			loading: read?.loading ?? true,
			files: (read?.files ?? []).map((file) => {
				const viewed = viewedState(marks[file.path], file.blob);
				return viewed === undefined ? file : { ...file, viewed };
			}),
			generation: read?.generation ?? 0,
			...(read?.baseLabel === undefined ? {} : { base: read.baseLabel }),
			...(read?.error === undefined ? {} : { error: read.error }),
			...(read?.reveal === undefined ? {} : { reveal: read.reveal }),
			...(agent === undefined ? {} : { agent: agent.name }),
		};
	}

	/** Tell the Workspace's page what the tab draws, if it has a page, and whoever else listens (the phone's). */
	publish(workspaceId: string): void {
		if (this.ports.workspace(workspaceId) === undefined) return;
		const contents = this.ports.sideContents(workspaceId);
		const page =
			contents === undefined || contents.isDestroyed() ? undefined : contents;
		if (page === undefined && this.listeners.size === 0) return;
		const wire = this.wire(workspaceId);
		page?.send(CHANNELS.reviewChanged, wire);
		for (const listener of this.listeners) listener(workspaceId, wire);
	}

	private readonly listeners = new Set<
		(workspaceId: string, review: ReviewWire) => void
	>();

	/** Hear every Workspace's tab as it is published (`publish`). */
	onChanged(
		listener: (workspaceId: string, review: ReviewWire) => void,
	): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** The tab as a page asks for it: read first when it never was. */
	asked(workspaceId: string): ReviewWire {
		if (this.reads.get(workspaceId) === undefined)
			void this.refresh(workspaceId);
		return this.wire(workspaceId);
	}

	/** Show `path` (relative to the root) at `line`: a file link followed. */
	reveal(workspaceId: string, path: string, line: number | undefined): void {
		const read = this.readOf(workspaceId);
		read.reveal = {
			path,
			...(line === undefined ? {} : { line }),
			seq: ++this.revealSeq,
		};
		void this.refresh(workspaceId);
	}

	private readOf(workspaceId: string): Read {
		let read = this.reads.get(workspaceId);
		if (read === undefined) {
			read = { loading: true, files: [], generation: 0 };
			this.reads.set(workspaceId, read);
		}
		return read;
	}

	/**
	 * Read the changed files again with git. `quiet` (a change on disk):
	 * not said as loading, and nothing redrawn when nothing changed. A read
	 * asked for while one runs runs once more after it.
	 */
	async refresh(
		workspaceId: string,
		options: { readonly quiet?: boolean } = {},
	): Promise<void> {
		const read = this.readOf(workspaceId);
		if (read.running !== undefined) {
			read.again = true;
			if (options.quiet !== true) read.fingerprint = undefined;
			return read.running;
		}
		read.running = (async () => {
			try {
				do {
					read.again = false;
					await this.readOnce(workspaceId, options.quiet === true);
				} while (read.again);
			} finally {
				read.running = undefined;
			}
		})();
		return read.running;
	}

	private async readOnce(workspaceId: string, quiet: boolean): Promise<void> {
		const workspace = this.workspace(workspaceId);
		const read = this.readOf(workspaceId);
		if (!quiet) {
			read.loading = true;
			read.fingerprint = undefined;
			this.publish(workspaceId);
		}
		const kept = this.kept(workspace);
		try {
			const git = await this.ports.git(workspace.runtime);
			const run = (args: readonly string[], stdin?: string) =>
				runGit(git, args, {
					cwd: workspace.root,
					...(stdin === undefined ? {} : { stdin }),
				});
			const { base, label } = await baseOf(run, kept);
			const diff = ["diff", "--no-color", "--no-ext-diff", "-M", "-z"];
			const [nameStatus, numstat, untracked] = await Promise.all([
				run([...diff, "--name-status", base]),
				run([...diff, "--numstat", base]),
				run(["ls-files", "--others", "--exclude-standard", "-z"]),
			]);
			const listed = [
				...parseChangedFiles(nameStatus, numstat),
				...parseUntracked(untracked, () => undefined),
			].sort((a, b) => a.path.localeCompare(b.path));
			const blobs = await hashFiles(
				run,
				listed.filter((file) => file.status !== "D").map((one) => one.path),
				false,
			);
			read.files = listed.map((file) => {
				const blob = blobs.get(file.path);
				return blob === undefined ? file : { ...file, blob };
			});
			read.base = base;
			read.baseLabel = label;
			delete read.error;
		} catch (error: unknown) {
			read.files = [];
			delete read.base;
			delete read.baseLabel;
			read.error = failureText(error);
		} finally {
			read.loading = false;
		}
		const fingerprint = JSON.stringify([read.base, read.error, read.files]);
		if (fingerprint === read.fingerprint) return;
		read.fingerprint = fingerprint;
		read.generation++;
		this.publish(workspaceId);
	}

	/**
	 * Follow the files of these Workspaces — those whose レビュー tab is on
	 * screen — and read them again a moment after they change: the
	 * Agent's edits show as it makes them. Here a watch of the folder; on
	 * another machine, which has no watch to offer, a poll at its cadence.
	 * `HEAD` (a commit, a checkout) is watched on both.
	 */
	follow(workspaceIds: ReadonlySet<string>): void {
		for (const [id, follow] of this.follows)
			if (!workspaceIds.has(id)) {
				closeFollow(follow);
				this.follows.delete(id);
			}
		for (const id of workspaceIds) {
			if (this.follows.has(id)) continue;
			const workspace = this.ports.workspace(id);
			if (workspace === undefined) continue;
			const follow: Follow = { closed: false };
			this.follows.set(id, follow);
			const changed = () => {
				if (follow.closed) return;
				if (follow.timer !== undefined) clearTimeout(follow.timer);
				follow.timer = setTimeout(() => {
					follow.timer = undefined;
					if (follow.closed || this.ports.workspace(id) === undefined) return;
					void this.refresh(id, { quiet: true }).catch((error: unknown) => {
						console.error("[devhub] the review could not be read", error);
					});
				}, SETTLE_MS);
			};
			void workspace.runtime.watchGitDirectory(workspace.root, changed).then(
				(watcher) => {
					if (follow.closed) watcher.close();
					else follow.head = watcher;
				},
				(error: unknown) => {
					console.error(
						`[devhub] ${workspace.root}'s HEAD is not followed by the review`,
						error,
					);
				},
			);
			if (workspace.machine === "local") {
				try {
					follow.files = watchFiles(
						workspace.root,
						{ recursive: true },
						(_event, name) => {
							// git's own files are `HEAD`'s watch: an index
							// written by the diff itself must not read it again.
							const path = name === null ? "" : String(name);
							if (path === ".git" || path.startsWith(".git/")) return;
							changed();
						},
					);
					follow.files.on("error", (error) => {
						console.error(
							`[devhub] ${workspace.root} is no longer followed by the review`,
							error,
						);
					});
				} catch (error: unknown) {
					console.error(
						`[devhub] ${workspace.root} could not be followed by the review`,
						error,
					);
				}
			} else
				follow.poll = setInterval(
					changed,
					workspace.runtime.cadence.repositoryPollMs,
				);
		}
	}

	/**
	 * One file's rows: against the base (`full`) — a changed one's diff,
	 * else the file — or, for a file changed since it was viewed, its
	 * snapshot against now (`since`).
	 */
	async file(
		workspaceId: string,
		path: string,
		view: ReviewFileView = "full",
	): Promise<ReviewFileWire> {
		const workspace = this.workspace(workspaceId);
		if (typeof path !== "string" || !isInside(path))
			throw new Error(
				`${JSON.stringify(path)} is not a path in ${workspace.root}`,
			);
		if (view !== "full" && view !== "since")
			throw new Error(`${JSON.stringify(view)} is not a view of a file`);
		const read = this.reads.get(workspaceId);
		const changed = read?.files.find((one) => one.path === path);
		const mark = this.marks(this.kept(workspace))[path];
		const sinceChanged =
			changed !== undefined && viewedState(mark, changed.blob) === "changed";
		if (view === "since") {
			if (!sinceChanged || mark === undefined)
				throw new Error(`${path} has not changed since it was viewed`);
			const rows = await this.sinceRows(workspace, changed, mark);
			return "binary" in rows
				? { path, changed: true, binary: true, rows: [], view }
				: { path, changed: true, rows: rows.rows, view };
		}
		const full = await this.fullRows(workspace, read, changed, path);
		if (!sinceChanged || mark === undefined || "binary" in full) return full;
		const since = await this.sinceRows(workspace, changed, mark);
		return "binary" in since
			? full
			: { ...full, sinceLines: addedLines(since.rows) };
	}

	private async fullRows(
		workspace: ReviewWorkspace,
		read: Read | undefined,
		changed: ReviewFile | undefined,
		path: string,
	): Promise<ReviewFileWire> {
		const absolute = posix.join(workspace.root, path);
		if (changed === undefined || changed.status === "?") {
			const text = await workspace.runtime.readTextFile(
				absolute,
				MAX_FILE_BYTES,
			);
			const base = {
				path,
				changed: changed !== undefined,
				view: "full" as const,
			};
			if (text.includes("\0")) return { ...base, binary: true, rows: [] };
			return {
				...base,
				rows: changed === undefined ? unchangedRows(text) : addedRows(text),
			};
		}
		if (read?.base === undefined)
			throw new Error(`there is no base to diff ${path} against`);
		const git = await this.ports.git(workspace.runtime);
		const out = await runGit(
			git,
			[
				"diff",
				"--no-color",
				"--no-ext-diff",
				"-M",
				WHOLE_FILE,
				read.base,
				"--",
				...(changed.oldPath === undefined ? [] : [changed.oldPath]),
				path,
			],
			{ cwd: workspace.root },
		);
		const parsed = parseFileDiff(cutCheck(out, path));
		return "binary" in parsed
			? { path, changed: true, binary: true, rows: [], view: "full" }
			: { path, changed: true, rows: parsed.rows, view: "full" };
	}

	/** The snapshot taken when the file was viewed, against the file now. */
	private async sinceRows(
		workspace: ReviewWorkspace,
		changed: ReviewFile,
		mark: string,
	): Promise<{ readonly binary: true } | { readonly rows: ReviewRow[] }> {
		const git = await this.ports.git(workspace.runtime);
		const run = (args: readonly string[], stdin?: string) =>
			runGit(git, args, {
				cwd: workspace.root,
				...(stdin === undefined ? {} : { stdin }),
			});
		const shown = (blob: string) =>
			run(["cat-file", "blob", blob]).catch((error: unknown) => {
				throw new Error(
					`the snapshot of ${changed.path} taken when it was viewed is not in the repository any more (${failureText(error)}); mark it viewed again`,
				);
			});
		if (changed.status === "D") {
			const text = cutCheck(await shown(mark), changed.path);
			return text.includes("\0")
				? { binary: true }
				: { rows: deletedRows(text) };
		}
		const now = (await hashFiles(run, [changed.path], true)).get(changed.path);
		if (now === undefined) throw new Error(`git did not hash ${changed.path}`);
		if (mark === VIEWED_DELETED) {
			const text = cutCheck(await shown(now), changed.path);
			return text.includes("\0") ? { binary: true } : { rows: addedRows(text) };
		}
		await shown(mark);
		const out = await run([
			"diff",
			"--no-color",
			"--no-ext-diff",
			WHOLE_FILE,
			mark,
			now,
		]);
		return parseFileDiff(cutCheck(out, changed.path));
	}

	/**
	 * Mark files viewed (each one's snapshot written to the repository) or
	 * not, and keep the snapshots from `git gc`.
	 */
	private async markViewed(
		workspaceId: string,
		paths: readonly string[],
		viewed: boolean,
	): Promise<void> {
		const workspace = this.workspace(workspaceId);
		const kept = this.kept(workspace);
		const marks = this.marks(kept);
		const files = this.reads.get(workspaceId)?.files ?? [];
		const chosen = paths.map((path) => {
			const file = files.find((one) => one.path === path);
			if (file === undefined)
				throw new Error(`${path} is not one of the changed files`);
			return file;
		});
		if (!viewed) {
			for (const file of chosen) delete marks[file.path];
		} else {
			const git = await this.ports.git(workspace.runtime);
			const run = (args: readonly string[], stdin?: string) =>
				runGit(git, args, {
					cwd: workspace.root,
					...(stdin === undefined ? {} : { stdin }),
				});
			const present = chosen.filter((file) => file.status !== "D");
			const blobs = await hashFiles(
				run,
				present.map((file) => file.path),
				true,
			);
			for (const file of chosen) {
				const blob =
					file.status === "D" ? VIEWED_DELETED : blobs.get(file.path);
				if (blob === undefined)
					throw new Error(`git did not hash ${file.path}`);
				marks[file.path] = blob;
			}
			// The blob as hashed now is the file's: the list says so too, so
			// a file edited since the last read is not drawn as viewed and
			// changed at once.
			const read = this.reads.get(workspaceId);
			if (read !== undefined)
				read.files = read.files.map((file) => {
					const blob = blobs.get(file.path);
					return blob === undefined ? file : { ...file, blob };
				});
		}
		this.save();
		await this.keepSnapshots(workspace, kept);
	}

	/**
	 * Point `refs/devhub-review/<folder>` at a tree of every snapshot the
	 * folder's marks name, so `git gc` keeps them; with none, delete it.
	 */
	private async keepSnapshots(
		workspace: ReviewWorkspace,
		kept: Kept,
	): Promise<void> {
		const git = await this.ports.git(workspace.runtime);
		const run = (args: readonly string[], stdin?: string) =>
			runGit(git, args, {
				cwd: workspace.root,
				...(stdin === undefined ? {} : { stdin }),
			});
		const ref = snapshotRef(workspace);
		const blobs = new Set(
			Object.values(kept.viewed ?? {}).flatMap((marks) =>
				Object.values(marks).filter((blob) => blob !== VIEWED_DELETED),
			),
		);
		if (blobs.size === 0) {
			const there = await run(["for-each-ref", "--format=%(refname)", ref]);
			if (there.trim() !== "") await run(["update-ref", "-d", ref]);
			return;
		}
		const tree = (
			await run(
				["mktree"],
				[...blobs]
					.sort()
					.map((blob) => `100644 blob ${blob}\t${blob}\n`)
					.join(""),
			)
		).trim();
		await run(["update-ref", ref, tree]);
	}

	async act(workspaceId: string, action: ReviewAction): Promise<void> {
		const workspace = this.workspace(workspaceId);
		const kept = this.kept(workspace);
		switch (action.kind) {
			case "refresh":
				await this.refresh(workspaceId);
				return;
			case "scope":
				if (!REVIEW_SCOPES.includes(action.scope))
					throw new Error(`${JSON.stringify(action.scope)} is not a scope`);
				if (action.scope === "revision") {
					const revision = (action.revision ?? kept.revision ?? "").trim();
					parseRevision(revision);
					kept.revision = revision;
					kept.recent = [
						revision,
						...(kept.recent ?? []).filter((one) => one !== revision),
					].slice(0, RECENT_REVISIONS);
				}
				kept.scope = action.scope;
				this.save();
				await this.refresh(workspaceId);
				return;
			case "forget-revision":
				kept.recent = (kept.recent ?? []).filter(
					(one) => one !== action.revision,
				);
				this.save();
				break;
			case "viewed":
				if (!Array.isArray(action.paths) || action.paths.length === 0)
					throw new Error("no files are chosen to mark");
				await this.markViewed(workspaceId, action.paths, action.viewed);
				break;
			case "clear-viewed":
				if (kept.viewed !== undefined) delete kept.viewed[diffKey(kept)];
				this.save();
				await this.keepSnapshots(workspace, kept);
				break;
			case "list":
				if (action.list !== "tree" && action.list !== "flat")
					throw new Error(`${JSON.stringify(action.list)} is not a list`);
				kept.list = action.list;
				this.save();
				break;
			case "since-viewed":
				kept.sinceViewed = action.on === true;
				this.save();
				break;
			case "only-unviewed":
				kept.onlyUnviewed = action.on === true;
				this.save();
				break;
			case "mode":
				if (action.mode !== "review" && action.mode !== "single")
					throw new Error(`${JSON.stringify(action.mode)} is not a mode`);
				kept.mode = action.mode;
				this.save();
				break;
			case "comment": {
				if (action.body.trim() === "") throw new Error("the comment is empty");
				if (!isInside(action.path))
					throw new Error(`${action.path} is not in ${workspace.root}`);
				const now = action.comment === "question" || action.now;
				const comment: ReviewComment = {
					id: kept.nextId++,
					path: action.path,
					side: action.side === "old" ? "old" : "new",
					start: action.start,
					end: action.end,
					quote: action.quote,
					body: action.body,
					kind: action.comment === "question" ? "question" : "comment",
					state: now ? "sent" : "pending",
					...(now ? { sentAt: Date.now() } : {}),
				};
				// Sent before it is kept: a comment that did not reach the
				// Agent is not recorded as sent.
				if (now)
					this.ports.deliver(
						this.target(workspaceId).id,
						reviewCommentMessage(workspace.root, comment),
					);
				kept.comments.push(comment);
				this.save();
				break;
			}
			case "edit": {
				const comment = this.pending(kept, action.id);
				if (action.body.trim() === "") throw new Error("the comment is empty");
				kept.comments = kept.comments.map((one) =>
					one === comment ? { ...one, body: action.body } : one,
				);
				this.save();
				break;
			}
			case "delete": {
				const comment = kept.comments.find((one) => one.id === action.id);
				if (comment === undefined)
					throw new Error(`there is no comment ${String(action.id)}`);
				kept.comments = kept.comments.filter((one) => one !== comment);
				this.save();
				break;
			}
			case "submit": {
				const pending = kept.comments.filter((one) => one.state === "pending");
				if (pending.length === 0 && action.summary.trim() === "")
					throw new Error("the review has no comments and no summary");
				this.ports.deliver(
					this.target(workspaceId).id,
					reviewSubmittedMessage(workspace.root, action.summary, pending),
				);
				const sentAt = Date.now();
				kept.comments = kept.comments.map((one) =>
					one.state === "pending" ? { ...one, state: "sent", sentAt } : one,
				);
				this.save();
				break;
			}
			case "clear-sent":
				kept.comments = kept.comments.filter((one) => one.state === "pending");
				this.save();
				break;
			case "open-editor":
				if (!isInside(action.path))
					throw new Error(`${action.path} is not in ${workspace.root}`);
				await this.ports.openInEditor(
					workspaceId,
					posix.join(workspace.root, action.path),
					action.line,
				);
				return;
			default:
				throw new Error(
					`${JSON.stringify((action as { kind: unknown }).kind)} is not a review action`,
				);
		}
		this.publish(workspaceId);
	}

	private target(workspaceId: string): { id: string; name: string } {
		const agent = this.ports.agentBeside(workspaceId);
		if (agent === undefined)
			throw new Error(
				"no Agent is beside this review to send it to: open the Agent whose changes these are",
			);
		return agent;
	}

	private pending(kept: Kept, id: number): ReviewComment {
		const comment = kept.comments.find((one) => one.id === id);
		if (comment === undefined)
			throw new Error(`there is no comment ${String(id)}`);
		if (comment.state !== "pending")
			throw new Error("a comment that was sent cannot be changed");
		return comment;
	}

	/** Workspaces gone: what was read for them goes too (comments stay). */
	prune(workspaces: ReadonlySet<string>): void {
		for (const id of this.reads.keys())
			if (!workspaces.has(id)) this.reads.delete(id);
	}

	/** Stop following every folder (DevHub quitting, a test's end). */
	close(): void {
		this.follow(new Set());
	}
}

function closeFollow(follow: Follow): void {
	follow.closed = true;
	if (follow.timer !== undefined) clearTimeout(follow.timer);
	if (follow.poll !== undefined) clearInterval(follow.poll);
	follow.head?.close();
	follow.files?.close();
}

/** Which diff a mark belongs to: the scope, and the revision of its own. */
function diffKey(kept: Kept): string {
	return kept.scope === "revision"
		? `revision:${kept.revision ?? ""}`
		: kept.scope;
}

/** The ref that keeps a folder's snapshots: one per folder, worktrees apart. */
function snapshotRef(workspace: ReviewWorkspace): string {
	const id = createHash("sha256")
		.update(`${workspace.machine}\n${workspace.root}`)
		.digest("hex")
		.slice(0, 32);
	return `refs/devhub-review/${id}`;
}

/** git's answer is cut at 4 MB (`git.ts`): one that long is not drawn as whole. */
function cutCheck(out: string, path: string): string {
	if (Buffer.byteLength(out) >= MAX_FILE_BYTES)
		throw new Error(`the diff of ${path} is over 4 MB; open it in the editor`);
	return out;
}

/** Each path's blob as the work tree has it; `write` keeps it as a snapshot. */
async function hashFiles(
	run: (args: readonly string[], stdin?: string) => Promise<string>,
	paths: readonly string[],
	write: boolean,
): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	if (paths.length === 0) return out;
	const odd = paths.find((path) => path.includes("\n"));
	if (odd !== undefined)
		throw new Error(
			`${JSON.stringify(odd)} has a line break in its name, which git hash-object --stdin-paths cannot be given`,
		);
	const blobs = (
		await run(
			["hash-object", ...(write ? ["-w"] : []), "--stdin-paths"],
			`${paths.join("\n")}\n`,
		)
	)
		.split("\n")
		.filter((line) => line !== "");
	if (blobs.length !== paths.length)
		throw new Error(
			`git hash-object answered ${String(blobs.length)} blobs for ${String(paths.length)} files`,
		);
	paths.forEach((path, index) => out.set(path, blobs[index]!));
	return out;
}

/** A relative path that stays inside the root. */
function isInside(path: string): boolean {
	if (path === "" || path.startsWith("/")) return false;
	const normal = posix.normalize(path);
	return normal !== ".." && !normal.startsWith("../");
}

async function baseOf(
	run: (args: readonly string[]) => Promise<string>,
	kept: Kept,
): Promise<{ base: string; label: string }> {
	const scope = kept.scope;
	if (scope === "revision") {
		const { revision, mergeBase } = parseRevision(kept.revision ?? "");
		const commit = (
			await run([
				"rev-parse",
				"--verify",
				"--end-of-options",
				`${revision}^{commit}`,
			])
		).trim();
		if (!mergeBase)
			return { base: commit, label: `${revision} @ ${commit.slice(0, 7)}` };
		const base = (await run(["merge-base", "HEAD", commit])).trim();
		return { base, label: `${revision}... @ ${base.slice(0, 7)}` };
	}
	const head = await headCommit(run);
	if (head === undefined) {
		// Nothing committed yet: every file is the branch's, and the base
		// is the empty tree.
		const empty = (
			await run(["hash-object", "-t", "tree", "/dev/null"])
		).trim();
		return { base: empty, label: "コミットなし (空のツリー)" };
	}
	if (scope === "uncommitted")
		return { base: head, label: `HEAD @ ${head.slice(0, 7)}` };
	const upstream = await branchBase(run);
	const base = (await run(["merge-base", "HEAD", upstream])).trim();
	return { base, label: `${upstream} @ ${base.slice(0, 7)}` };
}

/** `HEAD`'s commit, or undefined when its branch has none yet (a fresh `git init`). */
async function headCommit(
	run: (args: readonly string[]) => Promise<string>,
): Promise<string | undefined> {
	try {
		return (await run(["rev-parse", "--verify", "HEAD"])).trim();
	} catch (error: unknown) {
		// Unborn: HEAD names a branch that does not exist yet. Anything
		// else is the failure it was.
		const branch = await run(["symbolic-ref", "-q", "HEAD"]).catch(() => "");
		if (branch.trim() === "") throw error;
		const at = await run([
			"for-each-ref",
			"--format=%(objectname)",
			branch.trim(),
		]);
		if (at.trim() !== "") throw error;
		return undefined;
	}
}

/**
 * What ブランチ diffs from the merge base with: where DevHub starts a
 * branch (`git.ts` `baseRef`) — `origin/HEAD`, and in a repository with no
 * `origin` the branch checked out in its main worktree. A repository with
 * an `origin` that has never been told its HEAD is said, not guessed at.
 */
async function branchBase(
	run: (args: readonly string[]) => Promise<string>,
): Promise<string> {
	const remotes = (await run(["remote"])).split("\n").map((one) => one.trim());
	if (remotes.includes("origin"))
		return (
			await run(["rev-parse", "--abbrev-ref", "origin/HEAD"]).catch(
				(error: unknown) => {
					throw new Error(
						`the branch's base is the merge base with origin/HEAD, which this repository does not have (git remote set-head origin --auto sets it): ${failureText(error)}`,
					);
				},
			)
		).trim();
	const main = (await run(["worktree", "list", "--porcelain"])).split(
		"\n\n",
	)[0];
	const branch = /^branch refs\/heads\/(.+)$/mu.exec(main ?? "")?.[1];
	if (branch === undefined)
		throw new Error(
			"the branch's base is the merge base with the branch checked out in the main worktree, as this repository has no origin, and the main worktree has none checked out (a detached HEAD)",
		);
	return branch;
}

function load(path: string): { stored: Stored; refused?: string } {
	const empty = (): Stored => ({ version: 1, reviews: {} });
	if (!existsSync(path)) return { stored: empty() };
	try {
		const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
		if (
			typeof value !== "object" ||
			value === null ||
			(value as { version?: unknown }).version !== 1 ||
			typeof (value as { reviews?: unknown }).reviews !== "object"
		)
			throw new Error("it is not version 1 of the review file");
		return { stored: value as Stored };
	} catch (error: unknown) {
		// Kept aside rather than written over: the comments in it are the
		// person's, and the next save would lose them.
		const aside = `${path}.unreadable-${String(Date.now())}`;
		renameSync(path, aside);
		return {
			stored: empty(),
			refused: `${path} could not be read (${failureText(error)}); it was moved to ${aside} and the review comments start empty.`,
		};
	}
}
