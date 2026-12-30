/**
 * The two ways a Workspace can start that are not "find one that exists": an
 * empty folder made, or a repository cloned into one. Neither opens it: opening
 * a folder is one act with one implementation (`open_folder`), handed their
 * path as the picker's own candidates are.
 */

import { homedir } from "node:os";
import { resolve } from "node:path";
import { localRuntime } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import type { Config } from "../../model/config.js";
import { cloneDirectoryName, typedIn } from "../../model/projects.js";
import { NETWORK_TIMEOUT_MS, runGit, type GitCommand } from "./git.js";
import { workspaceFailure as projectFailure } from "../../model/failure.js";
import { expandHome } from "../../model/homePath.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/**
 * With no `[projects] directory`, the first filesystem source's folder: the
 * settings say there already where the person's projects live.
 */
export function defaultProjectDirectory(config: Config): string {
	const configured = config.projects.directory;
	if (configured !== undefined)
		return resolve(expandHome(configured, homedir()));
	const source = config.workspace_sources.find(
		(candidate) => candidate.type === "filesystem",
	);
	return source ? expandHome(source.path, homedir()) : homedir();
}

/** Never empty, so that the sheet always has something to take with Return. */
export function cloneParentChoices(
	config: Config,
	derived: readonly string[],
): readonly string[] {
	const fallback = defaultProjectDirectory(config);
	const named = config.projects.directory === undefined ? [] : [fallback];
	const choices = [...new Set([...named, ...derived])];
	return choices.length > 0 ? choices : [fallback];
}

function requireAbsolute(path: string): string {
	const expanded = expandHome(path.trim(), homedir());
	if (expanded.length === 0) {
		throw projectFailure("フォルダのパスを入力してください。");
	}
	if (!isAbsolutePath(expanded)) {
		throw projectFailure(
			`フォルダは絶対パスで入力してください（「${expanded}」は絶対パスではありません）。`,
		);
	}
	return expanded;
}

async function refuseIfPresent(runtime: Runtime, path: string): Promise<void> {
	let kind;
	try {
		kind = await runtime.stat(path);
	} catch {
		// The question, not a swallow: a path DevHub cannot look at is not refused
		// for existing, and the `mkdir` below fails with the system's own words.
		return;
	}
	if (kind === "absent") return;
	throw projectFailure(`${path} はすでにあります。別の名前にしてください。`);
}

/**
 * `mkdir -p` would succeed on a folder that is there: "New Project" on a folder
 * full of somebody's work would look like it worked.
 */
export async function createProject(path: string): Promise<string> {
	// Nothing has chosen a Workspace yet, so a new project is a folder on this
	// machine.
	const runtime = localRuntime();
	const target = requireAbsolute(path);
	await refuseIfPresent(runtime, target);
	await runtime.makeDirectory(target);
	return target;
}

/**
 * For a date source's row ("today's workspace"): it is the same folder whether
 * or not anything has made it yet, so one that turned up between the search and
 * the choice is the answer, not a collision as it is for `createProject`.
 */
export async function ensureWorkspaceFolder(path: string): Promise<string> {
	const target = requireAbsolute(path);
	await localRuntime().makeDirectory(target);
	return target;
}

export interface CloneRequest {
	readonly url: string;
	readonly parentDirectory: string;
	readonly command: GitCommand;
}

export async function cloneProject(request: CloneRequest): Promise<string> {
	const name = cloneDirectoryName(request.url);
	if (!name) {
		throw projectFailure(
			"リポジトリの URL として読めません。最後がリポジトリ名の URL を入力してください。",
		);
	}
	const parent = requireAbsolute(request.parentDirectory);
	const target = typedIn(parent, name);
	await refuseIfPresent(request.command.runtime, target);
	await request.command.runtime.makeDirectory(parent);
	// `--` so a URL that begins with a dash is a URL and not an option.
	await runGit(request.command, ["clone", "--", request.url.trim(), target], {
		timeoutMs: NETWORK_TIMEOUT_MS,
	});
	return target;
}
