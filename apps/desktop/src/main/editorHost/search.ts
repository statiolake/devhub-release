/**
 * Search on the Workspace's machine (`docs/editor-tasks.md` P0): the
 * Editor's file list and grep, one `EditorSearch` per Editor page.
 *
 * Each search is `rg` through `Runtime.spawnStream`, run in the Workspace's
 * folder, found with `Runtime.resolveProgram("rg")` (so an SSH Workspace
 * searches its own host with its own `rg`). The argv is built here, word by
 * word, and never joined into a shell string; the user's pattern and glob are
 * one word each. No `rg` is an `error` event with the sentence DevHub says
 * everywhere for a missing program.
 *
 * - **Files**: `rg --files --hidden --no-ignore-vcs -g '!{.git,...}'`.
 * - **Grep**: `rg --vimgrep --sort=path --smart-case` with the same filters,
 *   the pattern after `-e` and an optional `-g glob`. The folder is named
 *   (`.`) so that `rg` never reads the stdin DevHub holds open for the
 *   stream, and its `./` is taken off the paths.
 *
 * The results are streamed to the page in batches (`EditorSearchEventWire`),
 * paths relative to the folder. A newer request cancels the older one (the
 * page has one search going), and nothing is said for a cancelled search.
 * Results are capped (`MAX_FILES`, `MAX_MATCHES`): at the cap `rg` is
 * stopped and `done` says `capped`, so the page can show the count as a
 * lower bound. `rg` exit 1 is "nothing found"; exit 2 with results is a
 * `warning` (an unreadable folder), without any an `error` (a bad pattern).
 */

import { StringDecoder } from "node:string_decoder";
import type {
	EditorGrepMatchWire,
	EditorSearchEventWire,
	EditorSearchRequestWire,
} from "../../ipc/contract.js";
import { failureText } from "../../model/wire.js";
import { runtimeUnavailableMessage } from "../../ipc/settings.js";
import type { Runtime } from "../runtime/runtime.js";
import { CancellationToken } from "../terminal/ports.js";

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
	const common = ["--hidden", "--no-ignore-vcs", "-g", SKIPPED];
	if (request.kind === "files") return [rg, "--files", ...common];
	return [
		rg,
		"--vimgrep",
		"--sort=path",
		"--smart-case",
		"--max-columns",
		MAX_COLUMNS,
		"--max-columns-preview",
		...common,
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
	private current: Job | undefined;
	private closed = false;

	constructor(
		private readonly runtime: Runtime,
		/** The Workspace's folder on the machine. */
		private readonly root: string,
		/** This Mac's launch PATH, for `resolveProgram` (a host uses its own). */
		private readonly searchPath: string,
		private readonly send: (event: EditorSearchEventWire) => void,
	) {}

	/** Start a search; the one before it, if any, is cancelled. */
	start(request: EditorSearchRequestWire): void {
		if (this.closed) return;
		this.current?.cancel.cancel();
		const job: Job = { id: request.id, cancel: new CancellationToken() };
		this.current = job;
		void this.run(job, request).catch((error: unknown) => {
			this.say(job, {
				id: job.id,
				kind: "error",
				message: failureText(error),
			});
		});
	}

	cancel(id: number): void {
		if (this.current?.id !== id) return;
		this.current.cancel.cancel();
		this.current = undefined;
	}

	close(): void {
		this.closed = true;
		this.current?.cancel.cancel();
		this.current = undefined;
	}

	private say(job: Job, event: EditorSearchEventWire): void {
		if (job.cancel.isCancelled || this.closed) return;
		this.send(event);
	}

	private async run(job: Job, request: EditorSearchRequestWire): Promise<void> {
		const { id } = job;
		if (request.kind === "grep" && request.pattern === "") {
			this.say(job, { id, kind: "error", message: "the pattern is empty" });
			return;
		}
		const rg = await this.runtime.resolveProgram("rg", this.searchPath);
		if (job.cancel.isCancelled) return;
		if (rg.kind === "unavailable") {
			this.say(job, {
				id,
				kind: "error",
				message: runtimeUnavailableMessage(rg),
			});
			return;
		}
		const grep = request.kind === "grep";
		const cap = grep ? MAX_MATCHES : MAX_FILES;
		const stream = this.runtime.spawnStream({
			argv: searchArgv(rg.value, request),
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
				message: `rg said a line that is not a match: ${unparsed}`,
			});
			return;
		}
		if (capped) {
			this.say(job, { id, kind: "done", count, capped: true });
			return;
		}
		const said = end.stderr.toString("utf8").trim();
		if (end.signal !== null) {
			this.say(job, {
				id,
				kind: "error",
				message: `rg was stopped by ${end.signal}${said === "" ? "" : `: ${said}`}`,
			});
		} else if (end.code === 0 || end.code === 1) {
			this.say(job, { id, kind: "done", count, capped: false });
		} else if (count > 0) {
			this.say(job, {
				id,
				kind: "done",
				count,
				capped: false,
				warning: said === "" ? `rg exited ${end.code}` : said,
			});
		} else {
			this.say(job, {
				id,
				kind: "error",
				message: said === "" ? `rg exited ${end.code}` : said,
			});
		}
	}
}
