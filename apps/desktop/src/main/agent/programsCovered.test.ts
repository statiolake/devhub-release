/**
 * `FolderTrust.programsCovered`: which programs a Workspace's settings name
 * may run, against real repositories (git) and real links. The rule
 * (`docs/editor-extensions.md`, "A program in the folder"): no program in a
 * folder or repository that is not trusted runs, by whatever path it is
 * named, and what cannot be told counts as not trusted.
 */
import {
	mkdir,
	mkdtemp,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localRuntime } from "../runtime/registry.js";
import { pathMapFromMounts } from "../runtime/pathMap.js";
import type { ExecResult, Runtime } from "../runtime/runtime.js";
import { runGit, type GitCommand } from "../shell/git.js";
import { readFolderIdentity, readWorkTree } from "./folderIdentity.js";
import { FolderTrust } from "./folderTrust.js";
import type { McpProbe } from "./mcpIdentity.js";

const command: GitCommand = {
	runtime: localRuntime(),
	git: "git",
	addedEnvironment: {
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_SYSTEM: "/dev/null",
		GIT_AUTHOR_NAME: "DevHub Test",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "DevHub Test",
		GIT_COMMITTER_EMAIL: "test@example.com",
	},
};

let root: string;
/** An untrusted repository, a Workspace's folder in most cases. */
let work: string;
/** A monorepo, its Workspace a subfolder of it. */
let mono: string;
/** Another clone, never trusted. */
let other: string;
/** A clone that is trusted. */
let mine: string;
/** A folder in no repository. */
let plain: string;

async function repository(path: string, files: readonly string[]) {
	await mkdir(path, { recursive: true });
	for (const file of files) {
		await mkdir(join(path, file, ".."), { recursive: true });
		await writeFile(join(path, file), "");
	}
	await runGit(command, ["init", "-q", "-b", "main"], { cwd: path });
	await runGit(command, ["add", "."], { cwd: path });
	await runGit(command, ["commit", "-q", "-m", "first"], { cwd: path });
}

beforeAll(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), "devhub-programs-")));
	work = join(root, "work");
	mono = join(root, "mono");
	other = join(root, "other");
	mine = join(root, "mine");
	plain = join(root, "plain");
	await repository(work, ["src/main.py", ".gitignore"]);
	await writeFile(join(work, ".gitignore"), ".venv\n");
	await mkdir(join(work, ".venv", "bin"), { recursive: true });
	await writeFile(join(work, "ruff"), "");
	// The venv's python links out, as `python -m venv` makes it.
	await symlink("/usr/bin/env", join(work, ".venv", "bin", "python"));
	// A clone inside the folder, its own repository.
	await repository(join(work, "vendor", "evil"), ["ruff"]);
	await repository(mono, ["app/main.py", "tools/ruff"]);
	await repository(other, ["ruff"]);
	await repository(mine, ["ruff"]);
	await mkdir(join(plain, "bin"), { recursive: true });
	await writeFile(join(plain, "bin", "ruff"), "");
	// Into the folder from outside: as a program, and as a directory.
	await symlink(join(work, "ruff"), join(plain, "bin", "into"));
	await symlink(join(work, ".venv"), join(plain, "venv"));
	// A link that cannot be followed: it leads to itself.
	await symlink(join(plain, "loop"), join(plain, "loop"));
	// Out of the folder to a directory elsewhere.
	await symlink(join(plain, "bin"), join(work, "outbin"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** Trust as the app keeps it, over a scratch file, with real git. */
function trust(): FolderTrust {
	return FolderTrust.load(join(root, `trust-${String(Math.random())}.json`), {
		ask: (request) =>
			Promise.resolve(request.items.map(() => ({ trusted: true }))),
		identify: (_runtime, _machine, folder) =>
			readFolderIdentity(command, folder),
		workTree: (_runtime, _machine, directory) =>
			readWorkTree(command, directory),
		probe: () => ({}) as McpProbe,
	}).trust;
}

/** `folder` granted as an Agent's start would grant it (its repository, or itself). */
async function granted(folder: string): Promise<FolderTrust> {
	const one = trust();
	await one.check(localRuntime(), "local", folder, "a test", {
		cli: "claude",
		partial: true,
	});
	expect(await one.trusted(localRuntime(), "local", folder)).toBe(true);
	return one;
}

const covered = (
	folderTrust: FolderTrust,
	folder: string | undefined,
	targets: readonly string[],
	runtime: Runtime = localRuntime(),
) => folderTrust.programsCovered(runtime, "local", folder, targets);

describe("FolderTrust.programsCovered", () => {
	it("refuses a program in an untrusted folder, by any path to it, and takes one in no repository", async () => {
		const answers = await covered(trust(), work, [
			join(work, ".venv", "bin", "python"), // ignored by git, a link out
			join(work, "ruff"),
			join(work, "missing", "a", "b"), // no such directories
			join(plain, "bin", "into"), // a link in
			join(plain, "venv", "bin", "python"), // through a linked directory
			join(work, "outbin", "ruff"), // as written, in the folder
			join(plain, "bin", "ruff"),
			join(plain, "missing", "ruff"),
			"/usr/bin/env",
		]);
		const inFolder = `it is in the Workspace's folder ${work}, which is not trusted (Settings ▸ Trust)`;
		expect(answers.slice(0, 6)).toEqual([
			inFolder,
			inFolder,
			inFolder,
			inFolder,
			// Its directory as written is not the folder; git places it there.
			`it is in the repository at ${work}, which is not trusted: trusting ${work} (Settings ▸ Trust, a parent folder) runs it`,
			inFolder,
		]);
		expect(answers.slice(6)).toEqual([undefined, undefined, undefined]);
	});

	it("counts every program as untrusted when the folder is not a directory there", async () => {
		const answers = await covered(trust(), join(plain, "bin", "ruff"), [
			"/usr/bin/env",
		]);
		expect(answers[0]).toMatch(
			/^where it is could not be looked at.*is not a directory here/u,
		);
	});

	it("counts a program whose links cannot be followed as untrusted, wherever it is", async () => {
		expect(await covered(trust(), work, [join(plain, "loop")])).toEqual([
			`the links of ${join(plain, "loop")} could not be followed, so it counts as in an untrusted folder`,
		]);
	});

	it("refuses a program elsewhere in an untrusted monorepo, or in another untrusted clone", async () => {
		const answers = await covered(trust(), join(mono, "app"), [
			join(mono, "tools", "ruff"), // ../tools/ruff from the Workspace
			join(other, "ruff"),
			join(plain, "bin", "ruff"),
		]);
		expect(answers).toEqual([
			`it is in the repository at ${mono}, which is not trusted: trusting ${mono} (Settings ▸ Trust, a parent folder) runs it`,
			`it is in the repository at ${other}, which is not trusted: trusting ${other} (Settings ▸ Trust, a parent folder) runs it`,
			undefined,
		]);
	});

	it("judges a program DevHub delivered only for being in the Workspace's folder: taken in another repository (a dotfiles home), refused in an untrusted folder that holds it", async () => {
		const answers = await trust().programsCovered(
			localRuntime(),
			"local",
			join(mono, "app"),
			[join(other, "ruff"), join(mono, "app", "ruff"), join(other, "ruff")],
			undefined,
			[true, true, false],
		);
		expect(answers).toEqual([
			undefined,
			`it is in the Workspace's folder ${join(mono, "app")}, which is not trusted (Settings ▸ Trust)`,
			`it is in the repository at ${other}, which is not trusted: trusting ${other} (Settings ▸ Trust, a parent folder) runs it`,
		]);
	});

	it("takes a trusted folder's programs and a trusted clone's, but not an untrusted clone inside it", async () => {
		const folderTrust = await granted(work);
		await folderTrust.check(localRuntime(), "local", mine, "a test", {
			cli: "claude",
			partial: true,
		});
		const answers = await covered(folderTrust, work, [
			join(work, ".venv", "bin", "python"),
			join(work, "ruff"),
			join(mine, "ruff"),
			join(work, "vendor", "evil", "ruff"),
			join(other, "ruff"),
		]);
		expect(answers).toEqual([
			undefined,
			undefined,
			undefined,
			`it is in the repository at ${join(work, "vendor", "evil")}, which is not trusted (Settings ▸ Trust)`,
			`it is in the repository at ${other}, which is not trusted: trusting ${other} (Settings ▸ Trust, a parent folder) runs it`,
		]);
	});

	it("takes the folder's repository only when its git directory is the folder's too", async () => {
		const folderTrust = await granted(work);
		const program = join(work, "src", "main.py");
		const elsewhere = FolderTrust.load(
			join(root, `trust-${String(Math.random())}.json`),
			{
				ask: (request) =>
					Promise.resolve(request.items.map(() => ({ trusted: true }))),
				identify: (_runtime, _machine, folder) =>
					readFolderIdentity(command, folder),
				// The same top, another git directory: not the folder's repository.
				workTree: async (_runtime, _machine, directory) => {
					const tree = await readWorkTree(command, directory);
					return directory === join(work, "src") && tree.kind === "repository"
						? { ...tree, commonDir: join(other, ".git") }
						: tree;
				},
				probe: () => ({}) as McpProbe,
			},
		).trust;
		await elsewhere.check(localRuntime(), "local", work, "a test", {
			cli: "claude",
			partial: true,
		});
		expect(await covered(folderTrust, work, [program])).toEqual([undefined]);
		expect(await covered(elsewhere, work, [program])).toEqual([
			`it is in the repository at ${work}, which is not trusted (Settings ▸ Trust)`,
		]);
	});

	it("takes the rest of a monorepo whose Workspace is trusted, it being the same repository", async () => {
		const answers = await covered(
			await granted(join(mono, "app")),
			join(mono, "app"),
			[join(mono, "tools", "ruff")],
		);
		expect(answers).toEqual([undefined]);
	});

	it("judges what has no Workspace by the repositories alone", async () => {
		expect(
			await covered(trust(), undefined, [
				join(work, "ruff"),
				join(plain, "bin", "ruff"),
			]),
		).toEqual([
			`it is in the repository at ${work}, which is not trusted: trusting ${work} (Settings ▸ Trust, a parent folder) runs it`,
			undefined,
		]);
	});

	it("counts every program as untrusted when where they are cannot be looked at, or is answered short", async () => {
		const failing = (result: Partial<ExecResult> | Error): Runtime =>
			Object.assign(Object.create(localRuntime()) as Runtime, {
				exec: () =>
					result instanceof Error
						? Promise.reject(result)
						: Promise.resolve({
								code: 0,
								signal: null,
								stdout: Buffer.from(""),
								stderr: Buffer.from(""),
								...result,
							}),
			});
		const targets = [join(plain, "bin", "ruff"), "/usr/bin/env"];
		for (const [runtime, why] of [
			[failing(new Error("connection reset")), /connection reset/u],
			[failing({ code: 1, stderr: Buffer.from("no sh") }), /code 1: no sh/u],
			// Cut short: no `end`, a field missing.
			[
				failing({ stdout: Buffer.from(`${plain}/bin\u00000\u0000`) }),
				/fields/u,
			],
			[failing({ stdout: Buffer.from("") }), /fields/u],
		] as const) {
			const answers = await covered(trust(), work, targets, runtime);
			expect(answers).toHaveLength(2);
			for (const answer of answers)
				expect(answer).toMatch(
					/^where it is could not be looked at.*counts as in an untrusted folder/u,
				);
			expect(answers[0]).toMatch(why);
		}
	});

	it("counts a directory git cannot place as untrusted, and one with no git outside the folder", async () => {
		const failingGit = FolderTrust.load(join(root, "trust-git.json"), {
			ask: () => Promise.reject(new Error("not asked")),
			identify: () =>
				Promise.resolve({ kind: "none", reason: "git-unavailable" }),
			workTree: (_runtime, _machine, directory) =>
				directory === plain + "/bin"
					? Promise.reject(new Error("git crashed"))
					: Promise.resolve({ kind: "none", reason: "git-unavailable" }),
			probe: () => ({}) as McpProbe,
		}).trust;
		const answers = await covered(failingGit, undefined, [
			join(plain, "bin", "ruff"),
			"/usr/bin/env",
		]);
		expect(answers[0]).toMatch(/could not be told.*git crashed/u);
		expect(answers[1]).toMatch(/git is not there/u);
	});

	it("looks in a container where its servers run, taking each path to the machine through its binds", async () => {
		const folderTrust = await granted(work);
		// What the script answers in the container (its folder /ws).
		const fields = [
			["/ws/.venv/bin", "1"],
			["/ws/vendor/evil", "1"],
			["/usr/bin", "0"],
			["/ws/node_modules/.bin", "1"],
		] as const;
		const container = (fields: readonly (readonly [string, string])[]) => ({
			where: " in the container",
			exec: () =>
				Promise.resolve({
					code: 0,
					signal: null,
					stdout: Buffer.from(
						`${fields.map(([dir, flag]) => `${dir}\u0000${flag}\u0000`.repeat(3)).join("")}end\u0000`,
					),
					stderr: Buffer.from(""),
				}),
		});
		const answers = await folderTrust.programsCovered(
			localRuntime(),
			"local",
			work,
			[
				"/ws/.venv/bin/python",
				"/ws/vendor/evil/ruff",
				"/usr/bin/ruff",
				"/ws/node_modules/.bin/x",
			],
			{
				runtime: container(fields),
				folder: "/ws",
				paths: pathMapFromMounts([
					{ type: "bind", source: work, destination: "/ws" },
					{ type: "volume", source: "nm", destination: "/ws/node_modules" },
				]),
			},
		);
		expect(answers).toEqual([
			undefined,
			`it is in the repository at ${join(work, "vendor", "evil")}, which is not trusted (Settings ▸ Trust)`,
			undefined,
			"/ws/node_modules/.bin is under a mount of the container that is not a folder of the machine, so whose it is cannot be told",
		]);
		// Untrusted, the folder as the container sees it is the folder.
		const untrusted = await trust().programsCovered(
			localRuntime(),
			"local",
			work,
			["/ws/.venv/bin/python"],
			{
				runtime: container([["/ws/.venv/bin", "1"]]),
				folder: "/ws",
				paths: pathMapFromMounts([
					{ type: "bind", source: work, destination: "/ws" },
				]),
			},
		);
		expect(untrusted[0]).toMatch(/in the Workspace's folder/u);
	});
});
