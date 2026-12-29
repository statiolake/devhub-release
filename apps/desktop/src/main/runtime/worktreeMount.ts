/**
 * What a git worktree needs from its dev container to still be a repository
 * (`docs/container-workspaces.md`, "Attaching and creating").
 *
 * Git itself runs on the machine (the Workspace's runtime), so DevHub's own
 * git never needs this. A toolchain that runs git does: a build script that
 * stamps a commit, a language server that reads history, `devhub toolchain --
 * git status`. So `devcontainer up` is given these mounts.
 *
 * A linked worktree is a checkout without a repository of its own: its `.git`
 * is a one-line file, `gitdir: <path>`, naming its record inside the main
 * repository's `.git/worktrees/<name>`, and every object, ref and config it
 * reads is in that main `.git` — git calls it the *common dir*. `devcontainer
 * up` mounts the worktree's folder and nothing beside it, so inside the
 * container the link points at a folder that is not there and git answers
 * "not a git repository" for every command.
 *
 * The link can be relative (`../widget/.git/worktrees/x`, what `--relative-paths`
 * writes) or absolute, and the worktree can sit anywhere in the container — a
 * definition's own `workspaceMount` puts it at `/workspace`, the CLI's default
 * at `/workspaces/<name>`. Resolving the host link from there can land on a
 * path that cannot be mounted (above `/`, or inside the worktree itself): the
 * field failure was `/workspace/../vscode-pahcer-ui/.git/...`, with nothing
 * there. So DevHub does not follow the link at all. It makes git's view in
 * the container independent of the layout, with two mounts:
 *
 * 1. the common dir, read-write (commits write objects and refs), at a fixed
 *    path, `/opt/devhub/git/<repo>-<hash of its host path>.git`;
 * 2. a one-line file, `gitdir: <that path>/worktrees/<name>`, read-only, over
 *    the worktree's `.git` inside the workspace mount — a file over a file.
 *
 * The host's own `.git` file is untouched; only the container sees the
 * replacement. The file lives on the Docker machine in the worktree's own
 * record, `<common>/worktrees/<name>/devhub-container-gitdir` (git ignores
 * files it does not know there, and removing the worktree removes it), is
 * written once before `up` and never rewritten: Docker Desktop binds a single
 * file by inode, so a file replaced by rename would leave the container on the
 * old one, and a file that is not there when the container is created becomes
 * a directory. Its content depends only on the repository's path and the
 * worktree's name, so it never needs to change.
 *
 * The CLI's `--mount-git-worktree-common-dir` is no longer used: it only acts
 * on the CLI's default workspace mount, only for relative links, and moves the
 * workspace folder; the two mounts work for every case it covers and the ones
 * it does not.
 *
 * What does not work inside: the record's back-pointer
 * (`<common>/worktrees/<name>/gitdir`) names the worktree's host path, which is
 * not there, so `git worktree prune` run in the container would delete the
 * worktree's record. DevHub locks the worktrees it creates (`git worktree lock`,
 * which prune respects) and unlocks them before removing; a worktree made by
 * hand should not be pruned from inside its container. `status`, `commit`,
 * `fetch`, `log`, `branch`, `push` only need the forward link.
 *
 * Docker Compose: `--mount` is not something DevHub can rely on reaching a
 * Compose service, so nothing is added and the person is told which volumes
 * the compose file needs. Nor is anything added for a path with a `"` in it,
 * which a mount has no way to write (`quoted`), and the reason is said.
 *
 * A mount is fixed when a container is created. A container made without
 * these mounts (one built before, or by hand) keeps working, without git in
 * it: it has to be removed and built again. DevHub does not check a container
 * it finds for them.
 */

import { sha256Hex } from "../../model/sha256.js";
import { mainCheckout } from "../../model/worktrees.js";
import { asRecord } from "../../model/record.js";
import { readWorkTreeAnswer } from "../shell/folderInGit.js";
import { type SavingMachine, writeText } from "./wholeText.js";
import { posix } from "node:path";
import { failureText } from "../../model/failure.js";
import type { Runtime } from "./runtime.js";
import { isWithin, pathBelow } from "../../model/pathWithin.js";
import { plainJson } from "../../model/jsonc.js";
import { gitdirLink } from "../../model/gitdirLink.js";

/** Where common dirs are mounted in a container. */
export const CONTAINER_GIT_ROOT = "/opt/devhub/git";

/** The file, in a worktree's record, that the container sees as its `.git`. */
export const CONTAINER_DOT_GIT_FILE = "devhub-container-gitdir";

/** What this folder's container needs for git to work in it. */
export type WorktreeMount =
	/** Not a linked worktree (the main checkout, or not a repository). */
	| { readonly kind: "none" }
	/** The common dir at a fixed path, and a `.git` file over the worktree's. */
	| {
			readonly kind: "overlay";
			readonly commonDir: string;
			/** Where the common dir is mounted in the container. */
			readonly containerCommonDir: string;
			/** The file on the Docker machine that becomes the container's `.git`. */
			readonly dotGitFile: string;
			/** What that file says. */
			readonly dotGitContent: string;
			/** The worktree's `.git` in the container. */
			readonly containerDotGit: string;
			/**
			 * Where the worktree goes in the container, as the main checkout
			 * would; absent when DevHub could not tell (see `planWorkspace`).
			 */
			readonly workspace?: WorkspaceOverride;
			/** Why `workspace` is absent, for the build log. */
			readonly note?: string;
	  }
	/** Nothing DevHub can add (Docker Compose, unknown layout). Said, not fixed. */
	| {
			readonly kind: "unsupported";
			readonly commonDir: string;
			readonly reason: string;
	  };

/**
 * Whether the folder is in a linked worktree: it has a git dir of its own
 * (`.git/worktrees/<name>`) beside the common one, which is the main
 * checkout's.
 */
export function isLinkedWorktree(
	facts: Pick<WorktreeFacts, "gitDir" | "commonDir">,
): boolean {
	return facts.gitDir !== facts.commonDir;
}

/** Where the folder is in git (`shell/folderInGit.ts`), and its link. */
export interface WorktreeFacts {
	readonly toplevel: string;
	readonly gitDir: string;
	readonly commonDir: string;
	/** The contents of `<toplevel>/.git`, if it is a file. */
	readonly dotGit: string | undefined;
}

/**
 * Where the definition puts the worktree in its container, from
 * `read-configuration` (see `containerLayout`).
 */
export type ContainerLayout =
	| { readonly kind: "compose" }
	| { readonly kind: "single"; readonly containerToplevel: string };

/**
 * git's answer to `WORK_TREE_ARGUMENTS`, each path in the one spelling it is
 * compared with docker's in; undefined for any other answer.
 */
export function worktreeFacts(
	output: string,
): Omit<WorktreeFacts, "dotGit"> | undefined {
	const place = readWorkTreeAnswer(output);
	return (
		place && {
			toplevel: canonicalPath(place.toplevel),
			gitDir: canonicalPath(place.gitDir),
			commonDir: canonicalPath(place.commonDir),
		}
	);
}

/**
 * One spelling of an absolute path, so git's answer and docker's compare:
 * `rev-parse` can print the common dir with a trailing slash and `docker
 * inspect` never does.
 */
export function canonicalPath(path: string): string {
	return posix.resolve("/", path);
}

/**
 * `text` of a definition with the variables that name the folder on the
 * machine standing for `folder`.
 */
export function withFolder(text: string, folder: string): string {
	return text
		.replaceAll("${localWorkspaceFolderBasename}", () => posix.basename(folder))
		.replaceAll("${localWorkspaceFolder}", () => folder);
}

/** Where the CLI puts a folder whose definition does not say: by its name. */
const defaultWorkspaceFolder = (folder: string): string =>
	posix.join("/workspaces", posix.basename(folder));

/** The fields of a `--mount`-style string, each as written: a comma in quotes parts none. */
const mountParts = (mount: string): readonly string[] =>
	mount.match(/(?:[^,"]|"[^"]*")+/gu) ?? [];

/** `source` and `target` of a `--mount`-style string, unquoted. */
function mountFields(mount: string): { source?: string; target?: string } {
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
	return {
		source: fields.get("source") ?? fields.get("src"),
		target:
			fields.get("target") ?? fields.get("destination") ?? fields.get("dst"),
	};
}

/**
 * Where the worktree lands in its container, from `read-configuration`'s
 * merged configuration and `workspace.workspaceFolder`.
 *
 * `hostFolder` is the folder `devcontainer` was given (normally the worktree's
 * top level). In order: a `workspaceMount` whose source holds the top level
 * (its target, plus the rest of the path); the CLI's resolved
 * `workspaceFolder`; the CLI's default, `/workspaces/<name>`.
 */
export function containerLayout(
	hostFolder: string,
	toplevel: string,
	configuration: Record<string, unknown>,
	workspaceFolder: string | undefined,
): ContainerLayout {
	if (configuration["dockerComposeFile"] !== undefined) {
		return { kind: "compose" };
	}
	const host = canonicalPath(hostFolder);
	const stated = configuration["workspaceMount"];
	if (typeof stated === "string" && stated.trim().length > 0) {
		const { source, target } = mountFields(withFolder(stated, host));
		if (source?.startsWith("/") === true && target?.startsWith("/") === true) {
			const from = canonicalPath(source);
			if (isWithin(toplevel, from)) {
				return {
					kind: "single",
					containerToplevel: posix.resolve(
						target,
						posix.relative(from, toplevel),
					),
				};
			}
		}
	}
	if (workspaceFolder?.startsWith("/") === true) {
		return {
			kind: "single",
			containerToplevel: posix.resolve(
				workspaceFolder,
				posix.relative(host, toplevel),
			),
		};
	}
	return {
		kind: "single",
		containerToplevel: defaultWorkspaceFolder(toplevel),
	};
}

/**
 * The fixed container path for a common dir: the repository's folder name,
 * made safe, and a hash of the host path so two repositories of one name
 * never share it. The containers made before are mounted at it, so what it
 * takes from a bare repository's folder does not follow how a remote's name
 * is read (`withoutGitSuffix`).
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

/** What it is to have no `git` directory mounted. */
const noGitInside = (directory: string) =>
	`${directory} is not mounted and git will not work inside the container.`;

/**
 * The mount a folder needs, from what git said about it and where the
 * definition puts it (`undefined` when `read-configuration` could not say).
 *
 * Pure, so the whole decision is tested without a repository or a CLI.
 */
export function planWorktreeMount(
	facts: WorktreeFacts | undefined,
	layout: ContainerLayout | undefined,
	workspace?: WorkspaceOverride | { readonly unsupported: string },
): WorktreeMount {
	if (facts === undefined || !isLinkedWorktree(facts)) {
		return { kind: "none" };
	}
	// No readable `.git` file: a worktree laid out some way DevHub does not
	// know (`--separate-git-dir`, a submodule). Leaving it alone is what
	// happened before, and is never worse.
	if (facts.dotGit === undefined || gitdirLink(facts.dotGit) === undefined) {
		return { kind: "none" };
	}
	const { commonDir, gitDir } = facts;
	// The record must be `<common>/worktrees/<name>` for the fixed path to
	// name it; anything else is a layout DevHub leaves alone.
	if (posix.dirname(gitDir) !== posix.join(commonDir, "worktrees")) {
		return { kind: "none" };
	}
	const fixed = containerCommonDir(commonDir);
	const name = posix.basename(gitDir);
	if (layout === undefined) {
		return {
			kind: "unsupported",
			commonDir,
			reason:
				`DevHub could not read where the definition puts the folder, so ` +
				noGitInside(`the repository's .git (${commonDir})`),
		};
	}
	if (layout.kind === "compose") {
		return {
			kind: "unsupported",
			commonDir,
			reason:
				`its definition uses Docker Compose, where DevHub does not add ` +
				`mounts to the service, so the repository's .git (${commonDir}) is ` +
				`not mounted and git will not work inside the container. Add two ` +
				`volumes to the service in the compose file: ${commonDir}:${fixed} ` +
				`and ${posix.join(gitDir, CONTAINER_DOT_GIT_FILE)}:<the worktree's ` +
				`folder in the container>/.git:ro, the second a file containing ` +
				`"gitdir: ${fixed}/worktrees/${name}".`,
		};
	}
	const overlay = {
		kind: "overlay",
		commonDir,
		containerCommonDir: fixed,
		dotGitFile: posix.join(gitDir, CONTAINER_DOT_GIT_FILE),
		dotGitContent: `gitdir: ${fixed}/worktrees/${name}\n`,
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
					`${mounts.unsupported} So ${noGitInside(`the repository's .git (${commonDir})`)} ` +
					`Take the " out of that path: rename the folder, or change the ` +
					`path in the definition if it is the container's.`,
			}
		: overlay;
}

/** A path that cannot be in a mount, and why. */
class Unmountable extends Error {}

/**
 * `path` as a field of the comma-separated list a mount is written as: one
 * with a comma in quotes. Those quotes have no way to hold a `"`, which would
 * end them and let the rest of the path be read as more fields: such a path
 * is refused.
 */
function quoted(path: string): string {
	if (path.includes('"'))
		throw new Unmountable(
			`${path} has a " in it, which cannot be written in a mount`,
		);
	return path.includes(",") ? `"${path}"` : path;
}

/** The `--mount` value that binds `source` at `target`, `options` as it writes them. */
const bind = (source: string, target: string, ...options: string[]): string =>
	[
		"type=bind",
		`source=${quoted(source)}`,
		`target=${quoted(target)}`,
		...options,
	].join(",");

/** What `make` makes, or why it cannot: a path of it cannot be in a mount. */
function mountable<T extends object>(
	make: () => T,
): T | { readonly unsupported: string } {
	try {
		return make();
	} catch (failure: unknown) {
		if (failure instanceof Unmountable)
			return { unsupported: `${failure.message}.` };
		throw failure;
	}
}

/**
 * What `devcontainer up` is given for the mount.
 *
 * A source or target with a comma in it is quoted the way the CLI quotes its
 * own mount strings, because `--mount` is a comma-separated list and an
 * unquoted comma would be read as the start of the next field.
 */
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

/** The machine's files, as much of its runtime as the plan writes with. */
export type WorktreeFiles = Pick<Runtime, "stat"> & SavingMachine;

/** A file of the plan that could not be written, as a sentence opens with it. */
const notWritten = (file: string, failure: unknown): string =>
	`DevHub could not write ${file} (${failureText(failure)})`;

/**
 * Write the files the plan needs on the machine before `up`: the container's
 * `.git` file when it is not there yet (never a rewrite: see the top of this
 * file), and the override definition, rewritten every time since it is read by
 * the CLI and never bound into a container. Answers the sentence for what
 * could not be written, or `undefined`; the caller drops the mount it was for
 * and puts the sentence in the build log.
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
			unwritten: `${notWritten(mount.dotGitFile, failure)}, so ${noGitInside("the repository's .git")}`,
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
 * (`vscode-pahcer-ui` and `vscode-pahcer-ui_5`). Left to the CLI, everything a
 * definition derives from the folder follows that name: the default
 * `/workspaces/<name>`, a `workspaceFolder` of
 * `/workspace/${localWorkspaceFolderBasename}`, a `workspaceMount` of
 * `${localWorkspaceFolder}/..` that brings the siblings in. Paths a definition,
 * its scripts or its settings hard-code then point at nothing in a worktree's
 * container. So for a linked worktree DevHub resolves `workspaceMount` and
 * `workspaceFolder` as they would be for the *main checkout*, puts the
 * worktree where the main checkout would be, and hands the CLI the result as
 * `--override-config` (the definition's own content with those two keys
 * replaced; the CLI still resolves relative paths against the original file
 * and still labels the container with the worktree's folder, so each worktree
 * keeps its own container):
 *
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

/** The file, in a worktree's record, given to the CLI as `--override-config`. */
export const CONTAINER_OVERRIDE_FILE = "devhub-devcontainer.json";

/** What `planWorkspace` decided, written for `--override-config`. */
export interface WorkspaceOverride {
	/** The override file on the Docker machine. */
	readonly file: string;
	/** Its content: the definition with `workspaceMount`/`workspaceFolder` set. */
	readonly content: string;
	/** `--mount` values beside the workspace mount. */
	readonly mounts: readonly string[];
	/** The worktree's top level in the container. */
	readonly containerToplevel: string;
}

/**
 * A `devcontainer.json` (JSON with comments and trailing commas) as an
 * object, or `undefined` when it is not one.
 */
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

/** `mount` with its source field replaced. */
function withSource(mount: string, source: string): string {
	return mountParts(mount)
		.map((part) =>
			/^\s*(source|src)\s*=/iu.test(part) ? `source=${quoted(source)}` : part,
		)
		.join(",");
}

/**
 * Where the worktree goes in its container, from the definition as written
 * (`raw`), the folder `devcontainer` is given, the worktree's top level, the
 * main checkout and the worktree's record. Pure; see the comment above.
 */
export function planWorkspace(
	raw: Record<string, unknown>,
	hostFolder: string,
	toplevel: string,
	main: string,
	gitDir: string,
): WorkspaceOverride | { readonly unsupported: string } {
	return mountable(() =>
		workspacePlan(raw, hostFolder, toplevel, main, gitDir),
	);
}

function workspacePlan(
	raw: Record<string, unknown>,
	hostFolder: string,
	toplevel: string,
	main: string,
	gitDir: string,
): WorkspaceOverride | { readonly unsupported: string } {
	const sub = pathBelow(canonicalPath(hostFolder), toplevel);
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
		// The CLI's default: the git root at /workspaces/<its name>.
		containerToplevel = defaultWorkspaceFolder(main);
		workspaceMount = bind(toplevel, containerToplevel, "consistency=cached");
	} else if (typeof stated === "string") {
		// Its variables put the main checkout's path in the mount's text.
		quoted(mainFolder);
		const resolved = asMain(stated);
		const { source, target } = mountFields(resolved);
		if (source?.startsWith("/") !== true || target?.startsWith("/") !== true) {
			return {
				unsupported:
					`its workspaceMount (${stated}) is not a bind of a host folder, so ` +
					`DevHub leaves it as written and paths derived from the folder ` +
					`name follow the worktree's (${posix.basename(toplevel)}).`,
			};
		}
		const from = canonicalPath(source);
		if (!isWithin(main, from)) {
			return {
				unsupported:
					`its workspaceMount source (${source}) is neither the main ` +
					`checkout (${main}) nor a folder above it, so DevHub cannot tell ` +
					`where the worktree belongs and leaves it as written. Use ` +
					"${localWorkspaceFolder} or a folder above it as the source.",
			};
		}
		containerToplevel = posix.resolve(target, posix.relative(from, main));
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

/** `--override-config` for every `devcontainer` command, when there is one. */
export function configArguments(mount: WorktreeMount): readonly string[] {
	return mount.kind === "overlay" && mount.workspace !== undefined
		? ["--override-config", mount.workspace.file]
		: [];
}
