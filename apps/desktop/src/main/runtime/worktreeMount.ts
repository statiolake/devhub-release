/**
 * What a git worktree needs from its dev container to still be a repository.
 * DevHub's own git runs on the machine and never needs this; a toolchain that
 * runs git does: a build script that stamps a commit, a language server that
 * reads history, `devhub toolchain -- git status`.
 *
 * A linked worktree's `.git` is a one-line file, `gitdir: <path>`, naming its
 * record in the main repository's `.git` (git calls that one the *common dir*),
 * which `devcontainer up` does not mount: inside, git answers "not a git
 * repository" for every command.
 *
 * The link can be relative (what `--relative-paths` writes) or absolute, and
 * the worktree can sit anywhere in the container. Resolving the host's link
 * from there can land on a path that cannot be mounted (above `/`, or inside
 * the worktree itself). So DevHub does not follow the link at all. It makes
 * git's view in the container independent of the layout, with two mounts:
 *
 * 1. the common dir, read-write (commits write objects and refs), at a fixed
 *   path (`containerCommonDir`);
 *
 * 2. a one-line file, `gitdir: <that path>/worktrees/<name>`, read-only, over
 *   the worktree's `.git` inside the workspace mount: a file over a file.
 *
 * The host's own `.git` file is untouched. The replacement lives in the
 * worktree's own record (git ignores files it does not know there, and removing
 * the worktree removes it), is written once before `up` and never rewritten:
 * Docker Desktop binds a single file by inode, so a file replaced by rename
 * would leave the container on the old one, and a file that is not there when
 * the container is created becomes a directory. Its content depends only on the
 * repository's path and the worktree's name, so it never needs to change.
 *
 * The CLI's `--mount-git-worktree-common-dir` is not used: it only acts on the
 * CLI's default workspace mount, only for relative links, and moves the
 * workspace folder.
 *
 * What does not work inside: the record's back-pointer
 * (`<common>/worktrees/<name>/gitdir`) names the worktree's host path, which is
 * not there, so `git worktree prune` run in the container would delete the
 * worktree's record. DevHub locks the worktrees it creates (`git worktree
 * lock`, which prune respects) and unlocks them before removing; a worktree
 * made by hand should not be pruned from inside its container.
 *
 * `--mount` is not something DevHub can rely on reaching a Docker Compose
 * service, so the person is told which volumes the compose file needs.
 *
 * A mount is fixed when a container is created. A container made without these
 * mounts keeps working, without git in it, until it is removed and built again.
 * DevHub does not check a container it finds for them.
 */

import { sha256Hex } from "../../model/sha256.js";
import { commonDirOf, mainCheckout } from "../../model/worktrees.js";
import { asRecord } from "../../model/record.js";
import {
	readWorkTreeAnswer,
	type WorkTreePlace,
} from "../shell/folderInGit.js";
import { type SavingMachine, writeText } from "./wholeText.js";
import { posix } from "node:path";
import { failureText } from "../../model/failure.js";
import type { Runtime } from "./runtime.js";
import { isWithin, pathBelow } from "../../model/pathWithin.js";
import { plainJson } from "../../model/jsonc.js";
import { gitdirLink } from "../../model/gitdirLink.js";
import { isAbsolutePath, tidyPath } from "../../model/pathNames.js";

export const CONTAINER_GIT_ROOT = "/opt/devhub/git";

/** In a worktree's record; the container sees it as its `.git`. */
export const CONTAINER_DOT_GIT_FILE = "devhub-container-gitdir";

export type WorktreeMount =
	/**
	 * Not a linked worktree: the main checkout, or not a repository. Also a layout
	 * DevHub does not know.
	 */
	| { readonly kind: "none" }
	| {
			readonly kind: "overlay";
			readonly commonDir: string;
			readonly containerCommonDir: string;
			/** On the Docker machine. */
			readonly dotGitFile: string;
			readonly dotGitContent: string;
			readonly containerDotGit: string;
			/** Absent when DevHub could not tell where the main checkout would go. */
			readonly workspace?: WorkspaceOverride;
			/** Why `workspace` is absent, for the build log. */
			readonly note?: string;
	  }
	| {
			readonly kind: "unsupported";
			readonly commonDir: string;
			readonly reason: string;
	  };

/** The common dir is the main checkout's git dir. */
export function isLinkedWorktree(
	facts: Pick<WorktreeFacts, "gitDir" | "commonDir">,
): boolean {
	return facts.gitDir !== facts.commonDir;
}

export interface WorktreeFacts extends Omit<WorkTreePlace, "prefix"> {
	/** What `<toplevel>/.git` says, if it is a file. */
	readonly dotGit: string | undefined;
}

/** Where the definition puts the worktree in its container. */
export type ContainerLayout =
	| { readonly kind: "compose" }
	| { readonly kind: "single"; readonly containerToplevel: string };

/**
 * git's answer to `WORK_TREE_ARGUMENTS`, each path in the one spelling it is
 * compared with docker's in.
 */
export function worktreeFacts(
	output: string,
): Omit<WorktreeFacts, "dotGit"> | undefined {
	const place = readWorkTreeAnswer(output);
	return (
		place && {
			toplevel: tidyPath(place.toplevel),
			gitDir: tidyPath(place.gitDir),
			commonDir: tidyPath(place.commonDir),
		}
	);
}

/** The variables that name the folder on the machine stand for `folder`. */
export function withFolder(text: string, folder: string): string {
	return text
		.replaceAll("${localWorkspaceFolderBasename}", () => posix.basename(folder))
		.replaceAll("${localWorkspaceFolder}", () => folder);
}

/** Where the CLI puts a folder whose definition does not say. */
const defaultWorkspaceFolder = (folder: string): string =>
	posix.join("/workspaces", posix.basename(folder));

/** Each field as written: a comma in quotes parts none. */
const mountParts = (mount: string): readonly string[] =>
	mount.match(/(?:[^,"]|"[^"]*")+/gu) ?? [];

/**
 * Unquoted. Undefined for a `--mount`-style string that is no bind of a host
 * folder.
 */
function boundFolders(
	mount: string,
): { readonly source: string; readonly target: string } | undefined {
	const fields = new Map<string, string>();
	for (const part of mountParts(mount)) {
		const at = part.indexOf("=");
		if (at < 0) continue;
		fields.set(
			part.slice(0, at).trim().toLowerCase(),
			part
				.slice(at + 1)
				.trim()
				.replace(/^"(.*)"$/u, "$1"),
		);
	}
	const source = fields.get("source") ?? fields.get("src");
	const target =
		fields.get("target") ?? fields.get("destination") ?? fields.get("dst");
	return source !== undefined &&
		target !== undefined &&
		isAbsolutePath(source) &&
		isAbsolutePath(target)
		? { source, target }
		: undefined;
}

/** In a container that has `source` at `target`. */
function landsAt(folder: string, target: string, source: string): string {
	return posix.resolve(target, posix.relative(source, folder));
}

export const isCompose = (
	configuration: Readonly<Record<string, unknown>>,
): boolean => configuration["dockerComposeFile"] !== undefined;

/**
 * From `read-configuration`'s merged configuration and
 * `workspace.workspaceFolder`. `hostFolder` is the folder `devcontainer` was
 * given (normally the worktree's top level).
 *
 * In order: a `workspaceMount` whose source holds the top level; the CLI's
 * resolved `workspaceFolder`; the CLI's default.
 */
export function containerLayout(
	hostFolder: string,
	toplevel: string,
	configuration: Record<string, unknown>,
	workspaceFolder: string | undefined,
): ContainerLayout {
	if (isCompose(configuration)) {
		return { kind: "compose" };
	}
	const host = tidyPath(hostFolder);
	const stated = configuration["workspaceMount"];
	if (typeof stated === "string" && stated.trim().length > 0) {
		const bound = boundFolders(withFolder(stated, host));
		if (bound !== undefined) {
			const from = tidyPath(bound.source);
			if (isWithin(toplevel, from)) {
				return {
					kind: "single",
					containerToplevel: landsAt(toplevel, bound.target, from),
				};
			}
		}
	}
	if (workspaceFolder !== undefined && isAbsolutePath(workspaceFolder)) {
		return {
			kind: "single",
			containerToplevel: landsAt(toplevel, workspaceFolder, host),
		};
	}
	return {
		kind: "single",
		containerToplevel: defaultWorkspaceFolder(toplevel),
	};
}

/**
 * A hash of the host path, so two repositories of one name never share it. The
 * containers made before are mounted at it, so what it takes from a bare
 * repository's folder does not follow how a remote's name is read
 * (`withoutGitSuffix`).
 */
export function containerCommonDir(commonDir: string): string {
	const main = mainCheckout(commonDir);
	const repository =
		main !== undefined
			? posix.basename(main)
			: posix.basename(commonDir).replace(/\.git$/u, "");
	const safe = repository.replace(/[^A-Za-z0-9._-]/gu, "_") || "repository";
	const hash = sha256Hex(commonDir, 12);
	return `${CONTAINER_GIT_ROOT}/${safe}-${hash}.git`;
}

const REPOSITORY_GIT = "the repository's .git";

/** `directory`: a `git` one. */
const noGitInside = (directory: string) =>
	`${directory} is not mounted and git will not work inside the container.`;

/** `layout` is undefined when `read-configuration` could not say. */
export function planWorktreeMount(
	facts: WorktreeFacts | undefined,
	layout: ContainerLayout | undefined,
	workspace?: WorkspaceOverride | NotPlaced,
): WorktreeMount {
	if (facts === undefined || !isLinkedWorktree(facts)) {
		return { kind: "none" };
	}
	// No readable `.git` file: `--separate-git-dir`, a submodule. It is left
	// alone, as the CLI would leave it.
	if (facts.dotGit === undefined || gitdirLink(facts.dotGit) === undefined) {
		return { kind: "none" };
	}
	const { commonDir, gitDir } = facts;
	// The fixed path can name only a record at `<common>/worktrees/<name>`.
	if (commonDirOf(gitDir) !== commonDir) {
		return { kind: "none" };
	}
	const fixed = containerCommonDir(commonDir);
	const theGit = `${REPOSITORY_GIT} (${commonDir})`;
	const linkLine = `gitdir: ${fixed}/worktrees/${posix.basename(gitDir)}`;
	if (layout === undefined) {
		return {
			kind: "unsupported",
			commonDir,
			reason:
				`DevHub could not read where the definition puts the folder, so ` +
				noGitInside(theGit),
		};
	}
	if (layout.kind === "compose") {
		return {
			kind: "unsupported",
			commonDir,
			reason:
				`its definition uses Docker Compose, where DevHub does not add ` +
				`mounts to the service, so ${theGit} is ` +
				`not mounted and git will not work inside the container. Add two ` +
				`volumes to the service in the compose file: ${commonDir}:${fixed} ` +
				`and ${posix.join(gitDir, CONTAINER_DOT_GIT_FILE)}:<the worktree's ` +
				`folder in the container>/.git:ro, the second a file containing ` +
				`"${linkLine}".`,
		};
	}
	const overlay = {
		kind: "overlay",
		commonDir,
		containerCommonDir: fixed,
		dotGitFile: posix.join(gitDir, CONTAINER_DOT_GIT_FILE),
		dotGitContent: `${linkLine}\n`,
		containerDotGit: posix.join(layout.containerToplevel, ".git"),
		...(workspace === undefined
			? {}
			: "unsupported" in workspace
				? { note: workspace.unsupported }
				: { workspace }),
	} as const;
	const mounts = mountable(() => [
		quoted(facts.toplevel),
		...upArguments(overlay),
	]);
	return "unsupported" in mounts
		? {
				kind: "unsupported",
				commonDir,
				reason:
					`${mounts.unsupported} So ${noGitInside(theGit)} ` +
					`Take the " out of that path: rename the folder, or change the ` +
					`path in the definition if it is the container's.`,
			}
		: overlay;
}

class Unmountable extends Error {}

/**
 * In the comma-separated list a mount is written as, a path with a comma is in
 * quotes. Those quotes have no way to hold a `"`, which would end them and let
 * the rest of the path be read as more fields: such a path is refused.
 */
function quoted(path: string): string {
	if (path.includes('"'))
		throw new Unmountable(
			`${path} has a " in it, which cannot be written in a mount`,
		);
	return path.includes(",") ? `"${path}"` : path;
}

const sourceField = (source: string) => `source=${quoted(source)}`;

const bind = (source: string, target: string, ...options: string[]): string =>
	[
		"type=bind",
		sourceField(source),
		`target=${quoted(target)}`,
		...options,
	].join(",");

/** Of a worktree, or of a mount: why, as a sentence. */
export interface NotPlaced {
	readonly unsupported: string;
}

function mountable<T extends object>(make: () => T): T | NotPlaced {
	try {
		return make();
	} catch (failure: unknown) {
		if (failure instanceof Unmountable)
			return { unsupported: `${failure.message}.` };
		throw failure;
	}
}

export function upArguments(mount: WorktreeMount): readonly string[] {
	if (mount.kind !== "overlay") return [];
	return [
		...(mount.workspace?.mounts ?? []).flatMap((one) => ["--mount", one]),
		"--mount",
		bind(mount.commonDir, mount.containerCommonDir),
		"--mount",
		bind(mount.dotGitFile, mount.containerDotGit, "readonly"),
	];
}

export type WorktreeFiles = Pick<Runtime, "stat"> & SavingMachine;

/** As a sentence opens with it. */
const notWritten = (file: string, failure: unknown): string =>
	`DevHub could not write ${file} (${failureText(failure)})`;

/**
 * The container's `.git` file is written when it is not there yet, and never
 * again (the top of this file says why). The override definition is rewritten
 * every time, since the CLI reads it and it is never bound into a container.
 * `unwritten`: the sentence for the build log.
 */
export async function writeWorktreeFiles(
	files: WorktreeFiles,
	mount: WorktreeMount,
): Promise<{ readonly mount: WorktreeMount; readonly unwritten?: string }> {
	if (mount.kind !== "overlay") return { mount };
	let planned: WorktreeMount = mount;
	let unwritten: string | undefined;
	if (mount.workspace !== undefined) {
		try {
			await writeText(
				files,
				mount.workspace.file,
				mount.workspace.content,
				0o644,
			);
		} catch (failure: unknown) {
			unwritten = `${notWritten(mount.workspace.file, failure)}, so the worktree is not placed where its main checkout would be.`;
			const { workspace: _dropped, ...rest } = mount;
			planned = rest;
		}
	}
	try {
		if ((await files.stat(mount.dotGitFile)) === "absent") {
			await writeText(files, mount.dotGitFile, mount.dotGitContent, 0o644);
		}
	} catch (failure: unknown) {
		return {
			mount: { kind: "none" },
			unwritten: `${notWritten(mount.dotGitFile, failure)}, so ${noGitInside(REPOSITORY_GIT)}`,
		};
	}
	return unwritten === undefined
		? { mount: planned }
		: { mount: planned, unwritten };
}

/*
 * Where a worktree goes in its container.
 *
 * DevHub makes worktrees as siblings of the main checkout under another name
 * (`widget` and `widget_5`). Left to the CLI, everything a definition derives
 * from the folder follows that name, and paths a definition, its scripts or its
 * settings hard-code point at nothing in a worktree's container. So DevHub puts
 * the worktree where the main checkout would be, and hands the CLI the
 * definition with `workspaceMount` and `workspaceFolder` replaced, as
 * `--override-config` (the CLI still resolves relative paths against the
 * original file and still labels the container with the worktree's folder, so
 * each worktree keeps its own container):
 * - no `workspaceMount`: the worktree at `/workspaces/<main checkout's name>`;
 * - a mount of `${localWorkspaceFolder}` (any target): the same target, the
 *   worktree as its source;
 * - a mount of a folder above the main checkout (`${localWorkspaceFolder}/..`
 *   at `/workspace`): that mount as the main checkout would get it, and the
 *   worktree bound over the main checkout's place in it, so the siblings are
 *   there and the folder is the worktree.
 *
 * Other uses of `${localWorkspaceFolder}` (mounts, `initializeCommand`) keep
 * naming the worktree's host folder. Anything else (a volume, a source that is
 * not the checkout or above it, a bare repository with no main checkout) is
 * left as the definition says, and the build log says why.
 */

/** In a worktree's record, given to the CLI as `--override-config`. */
export const CONTAINER_OVERRIDE_FILE = "devhub-devcontainer.json";

export interface WorkspaceOverride {
	/** On the Docker machine. */
	readonly file: string;
	readonly content: string;
	/** `--mount` values beside the workspace mount. */
	readonly mounts: readonly string[];
	readonly containerToplevel: string;
}

/** `undefined` when it is no object. */
export function parseDevcontainerJson(
	text: string,
): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(plainJson(text));
		return asRecord(parsed);
	} catch {
		return undefined;
	}
}

function withSource(mount: string, source: string): string {
	return mountParts(mount)
		.map((part) =>
			/^\s*(source|src)\s*=/iu.test(part) ? sourceField(source) : part,
		)
		.join(",");
}

/**
 * `raw`: the definition as written. `hostFolder`: the folder `devcontainer` is
 * given. `main`: the main checkout.
 */
export function planWorkspace(
	...of: Parameters<typeof workspacePlan>
): ReturnType<typeof workspacePlan> {
	return mountable(() => workspacePlan(...of));
}

function workspacePlan(
	raw: Record<string, unknown>,
	hostFolder: string,
	{ toplevel, gitDir }: Pick<WorktreeFacts, "toplevel" | "gitDir">,
	main: string,
): WorkspaceOverride | NotPlaced {
	const sub = pathBelow(tidyPath(hostFolder), toplevel);
	if (sub === undefined) {
		return { unsupported: `${hostFolder} is not inside ${toplevel}.` };
	}
	const mainFolder = posix.join(main, sub);
	const asMain = (text: string): string => withFolder(text, mainFolder);
	const stated = raw["workspaceMount"];
	const folder = raw["workspaceFolder"];
	let workspaceMount: string;
	let containerToplevel: string;
	let mounts: string[] = [];
	if (stated === undefined || stated === null || stated === "") {
		containerToplevel = defaultWorkspaceFolder(main);
		workspaceMount = bind(toplevel, containerToplevel, "consistency=cached");
	} else if (typeof stated === "string") {
		// Its variables put the main checkout's path in the mount's text.
		quoted(mainFolder);
		const resolved = asMain(stated);
		const bound = boundFolders(resolved);
		if (bound === undefined) {
			return {
				unsupported:
					`its workspaceMount (${stated}) is not a bind of a host folder, so ` +
					`DevHub leaves it as written and paths derived from the folder ` +
					`name follow the worktree's (${posix.basename(toplevel)}).`,
			};
		}
		const { source, target } = bound;
		const from = tidyPath(source);
		if (!isWithin(main, from)) {
			return {
				unsupported:
					`its workspaceMount source (${source}) is neither the main ` +
					`checkout (${main}) nor a folder above it, so DevHub cannot tell ` +
					`where the worktree belongs and leaves it as written. Use ` +
					"${localWorkspaceFolder} or a folder above it as the source.",
			};
		}
		containerToplevel = landsAt(main, target, from);
		if (from === main) {
			workspaceMount = withSource(resolved, toplevel);
		} else {
			workspaceMount = resolved;
			mounts = [bind(toplevel, containerToplevel)];
		}
	} else {
		return { unsupported: "its workspaceMount is not a string." };
	}
	const workspaceFolder =
		typeof folder === "string"
			? asMain(folder)
			: posix.join(containerToplevel, sub);
	return {
		file: posix.join(gitDir, CONTAINER_OVERRIDE_FILE),
		content: `${JSON.stringify({ ...raw, workspaceMount, workspaceFolder }, null, "\t")}\n`,
		mounts,
		containerToplevel,
	};
}

/** For every `devcontainer` command, not `up` alone. */
export function configArguments(mount: WorktreeMount): readonly string[] {
	return mount.kind === "overlay" && mount.workspace !== undefined
		? ["--override-config", mount.workspace.file]
		: [];
}
