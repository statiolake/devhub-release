/**
 * Search on the Workspace's machine: the
 * Editor's file list and grep, one `EditorSearch` per Editor page.
 *
 * Each search is `rg` through `Runtime.spawnStream`, run in the Workspace's
 * folder, with the `rg` DevHub carries — `Runtime.rgProgram()`: the one
 * inside the app for a local Workspace, the one delivered to the host
 * (`~/.devhub-server/rg/<version>`) for an SSH Workspace. Never the PATH's or
 * the host's own, as for tmux and bash (`docs/bundled-binaries.md`). The argv
 * is built here, word by word, and never joined into a shell string; the
 * user's pattern and glob are one word each. No `rg` (a build without one, a
 * host it cannot be installed on) is an `error` event with the reason.
 *
 * - **Files**: `rg --files --hidden --no-ignore-vcs -g '!{.git,...}'`: a file
 *   is opened by its name, a git-ignored one too (`.env`).
 * - **Grep**: `rg --vimgrep --hidden --smart-case -g '!{.git,...}'`, the
 *   pattern after `-e` and an optional `-g glob`. What `.gitignore` and its
 *   like leave out is left out, as `rg` and VS Code do, unless the request
 *   says otherwise (`ignored`). The matches come as `rg`'s threads find them,
 *   the first at once: sorted here (`--sort`) they would be read by one
 *   thread. The page orders what it shows. The folder is named
 *   (`.`) so that `rg` never reads the stdin DevHub holds open for the
 *   stream, and its `./` is taken off the paths.
 *
 * The results are streamed to the page in batches (`EditorSearchEventWire`),
 * paths relative to the folder. Each request is a search of its own, until
 * the page cancels it: nothing is said for a cancelled one.
 * Results are capped (`MAX_FILES`, `MAX_MATCHES`): at the cap `rg` is
 * stopped and `done` says `capped`: there are more, and those sent are the
 * ones found first. `rg` exit 1 is "nothing found"; exit 2 with results is a
 * `warning` (an unreadable folder), without any an `error` (a bad pattern).
 */

import { programEnded } from "../../model/endedWords.js";
import { programSaid } from "../../model/programSaid.js";
import { StringDecoder } from "node:string_decoder";
import type {
	EditorGrepMatchWire,
	EditorSearchEventWire,
	EditorSearchRequestWire,
} from "../../ipc/editorFiles.js";
import type { Runtime } from "../runtime/runtime.js";
import { CancellationToken } from "../terminal/ports.js";
import { failureReason } from "../failureReason.js";

/** The most files one listing sends. */
export const MAX_FILES = 100_000;
/** The most matches one grep sends. */
export const MAX_MATCHES = 5_000;
/** The most results in one batch. */
const BATCH = 1_000;
/** Longer lines are cut by `rg`, so one match is never a megabyte. */
const MAX_COLUMNS = "1000";

/** What a search never goes into (they are not ignored by `.gitignore` everywhere). */
const SKIPPED = "!{.git,node_modules,target,.mypy_cache,__pycache__}";

const VIMGREP = /^(.*?):(\d+):(\d+):(.*)$/su;

export function searchArgv(
	rg: string,
	request: EditorSearchRequestWire,
): readonly string[] {
	const common = ["--hidden", "-g", SKIPPED];
	if (request.kind === "files")
		return [rg, "--files", "--no-ignore-vcs", ...common];
	return [
		rg,
		"--vimgrep",
		"--smart-case",
		"--max-columns",
		MAX_COLUMNS,
		"--max-columns-preview",
		...common,
		...(request.ignored ? ["--no-ignore"] : []),
		...(request.glob === undefined ? [] : ["-g", request.glob]),
		"-e",
		request.pattern,
		"--",
		".",
	];
}

interface Job {
	readonly id: number;
	readonly cancel: CancellationToken;
}

export class EditorSearch {
	/** Those under way, by id. */
	private readonly jobs = new Map<number, Job>();
	private closed = false;

	constructor(
		private readonly runtime: Runtime,
		/** The Workspace's folder on the machine. */
		private readonly root: string,
		private readonly send: (event: EditorSearchEventWire) => void,
	) {}

	/** Start a search, in place of one of the same id (a page before this one's). */
	start(request: EditorSearchRequestWire): void {
		if (this.closed) return;
		this.cancel(request.id);
		const job: Job = { id: request.id, cancel: new CancellationToken() };
		this.jobs.set(job.id, job);
		void this.run(job, request)
			.catch((error: unknown) => {
				this.say(job, {
					id: job.id,
					kind: "error",
					message: failureReason(error, "a search of the Editor's"),
				});
			})
			.finally(() => {
				if (this.jobs.get(job.id) === job) this.jobs.delete(job.id);
			});
	}

	cancel(id: number): void {
		this.jobs.get(id)?.cancel.cancel();
		this.jobs.delete(id);
	}

	close(): void {
		this.closed = true;
		for (const id of [...this.jobs.keys()]) this.cancel(id);
	}

	private say(job: Job, event: EditorSearchEventWire): void {
		if (job.cancel.isCancelled || this.closed) return;
		this.send(event);
	}

	private async run(job: Job, request: EditorSearchRequestWire): Promise<void> {
		const { id } = job;
		if (request.kind === "grep" && request.pattern === "") {
			this.say(job, { id, kind: "error", message: "パターンが空です" });
			return;
		}
		const rg = await this.runtime.rgProgram();
		if (job.cancel.isCancelled) return;
		if (rg.kind === "unavailable") {
			this.say(job, { id, kind: "error", message: rg.reason.shown });
			return;
		}
		const grep = request.kind === "grep";
		const cap = grep ? MAX_MATCHES : MAX_FILES;
		const stream = this.runtime.spawnStream({
			argv: searchArgv(rg.path, request),
			cwd: this.root,
			cancel: job.cancel,
		});
		const decoder = new StringDecoder("utf8");
		let count = 0;
		let capped = false;
		let rest = "";
		let paths: string[] = [];
		let matches: EditorGrepMatchWire[] = [];
		let unparsed: string | undefined;

		const flush = (): void => {
			if (paths.length > 0) this.say(job, { id, kind: "files", paths: paths });
			if (matches.length > 0)
				this.say(job, { id, kind: "matches", matches: matches });
			paths = [];
			matches = [];
		};
		const take = (line: string): void => {
			if (line === "" || capped || unparsed !== undefined) return;
			if (grep) {
				const m = VIMGREP.exec(line);
				if (m === null) {
					unparsed = line;
					return;
				}
				matches.push({
					path: m[1]!.replace(/^\.\//u, ""),
					line: Number(m[2]),
					column: Number(m[3]),
					text: m[4]!,
				});
			} else {
				paths.push(line.replace(/^\.\//u, ""));
			}
			count += 1;
			if (paths.length + matches.length >= BATCH) flush();
			if (count >= cap) capped = true;
		};

		try {
			for await (const chunk of stream.stdout) {
				const lines = (rest + decoder.write(chunk)).split("\n");
				rest = lines.pop() ?? "";
				for (const line of lines) take(line);
				flush();
				if (capped || unparsed !== undefined) {
					stream.kill();
					break;
				}
			}
			if (!capped && unparsed === undefined) {
				take(rest + decoder.end());
				flush();
			}
		} finally {
			// The reader stopped early (the cap, a line it cannot read) or the
			// stream is over: either way the process is not left running.
			if (capped || unparsed !== undefined) stream.kill();
		}
		const end = await stream.ended;
		if (job.cancel.isCancelled) return;
		if (unparsed !== undefined) {
			this.say(job, {
				id,
				kind: "error",
				message: `検索の答えを読めませんでした: ${unparsed}`,
			});
			return;
		}
		if (capped) {
			this.say(job, { id, kind: "done", count, capped: true });
			return;
		}
		const said = programSaid(end.stderr.toString("utf8"));
		const ending = said === "" ? programEnded("rg", end) : said;
		if (end.signal !== null) {
			this.say(job, {
				id,
				kind: "error",
				message: `検索が途中で止められました（${end.signal}${said === "" ? "" : `: ${said}`}）。もう一度検索してください`,
			});
		} else if (end.code === 0 || end.code === 1) {
			this.say(job, { id, kind: "done", count, capped: false });
		} else if (count > 0) {
			this.say(job, {
				id,
				kind: "done",
				count,
				capped: false,
				warning: ending,
			});
		} else {
			this.say(job, {
				id,
				kind: "error",
				message: ending,
			});
		}
	}
}
