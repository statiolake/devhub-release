/** Against real repositories (git) and real links. */
import { anExecResult } from "../runtime/runtime.testKit.js";
import { command } from "../shell/gitRepository.testKit.js";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localRuntime } from "../runtime/registry.js";
import { pathMapFromMounts } from "../runtime/pathMap.js";
import type { ExecResult, Runtime } from "../runtime/runtime.js";
import { runGit } from "../shell/git.js";
import { readFolderIdentity, readWorkTree } from "./folderIdentity.js";
import { FolderTrust } from "./folderTrust.js";
import { ASKER, aTrustStart, trustsAll } from "./folderTrust.testKit.js";
import { grantedPlaces, programPlacesFrom } from "./programPlaces.js";
import { settingsPath } from "../../model/menuPath.js";
import type { McpProbe } from "./mcpIdentity.js";
import { Refusal } from "../../model/refusal.js";
import { makeTempDir } from "../../model/temp.testKit.js";

function loadTrust(
	path: Parameters<typeof FolderTrust.load>[0],
	given: Partial<Parameters<typeof FolderTrust.load>[1]> &
		Pick<Parameters<typeof FolderTrust.load>[1], "ask" | "workTree">,
) {
	return FolderTrust.load(path, {
		ownFolders: () => Promise.resolve([]),
		identify: (_runtime, folder) => readFolderIdentity(command, folder),
		probe: () => ({}) as McpProbe,
		...given,
	});
}

const TRUST = settingsPath("Trust");

let root: string;
/** Untrusted: a Workspace's folder in most cases. */
let work: string;
/** A monorepo, its Workspace a subfolder of it. */
let mono: string;
/** Another clone, never trusted. */
let other: string;
/** A clone that is trusted. */
let mine: string;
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
	root = makeTempDir("devhub-programs-");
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

/** Over a scratch file, with real git. */
function trust(): FolderTrust {
	return loadTrust(join(root, `trust-${String(Math.random())}.json`), {
		ask: trustsAll,
		workTree: (_runtime, directory) => readWorkTree(command, directory),
	}).trust;
}

/** As an Agent's start would grant it. */
async function granted(folder: string): Promise<FolderTrust> {
	const one = trust();
	await one.check(localRuntime(), folder, ASKER, aTrustStart());
	expect(await one.trustOf(localRuntime(), folder)).toMatchObject({
		trusted: true,
	});
	return one;
}

const covered = (
	folderTrust: FolderTrust,
	folder: string | undefined,
	targets: readonly string[],
	runtime: Runtime = localRuntime(),
) => folderTrust.programsCovered(runtime, folder, targets);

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
		const inFolder = `ワークスペースのフォルダ ${work} の中にあり、そのフォルダは信頼されていません（${TRUST}）`;
		expect(answers.slice(0, 6)).toEqual([
			inFolder,
			inFolder,
			inFolder,
			inFolder,
			// Its last name is a link of the folder's own.
			inFolder,
			inFolder,
		]);
		expect(answers.slice(6)).toEqual([undefined, undefined, undefined]);
	});

	it("counts every program as untrusted when the folder is not a directory there", async () => {
		const answers = await covered(trust(), join(plain, "bin", "ruff"), [
			"/usr/bin/env",
		]);
		expect(answers[0]).toMatch(
			/^場所を調べられなかったため.*はフォルダではありません/u,
		);
	});

	it("counts a program whose links cannot be followed as untrusted, wherever it is", async () => {
		expect(await covered(trust(), work, [join(plain, "loop")])).toEqual([
			`${join(plain, "loop")} のリンクをたどれませんでした。信頼されていないフォルダにあるものとして扱います`,
		]);
	});

	it("refuses a program elsewhere in an untrusted monorepo, or in another untrusted clone", async () => {
		const answers = await covered(trust(), join(mono, "app"), [
			join(mono, "tools", "ruff"), // ../tools/ruff from the Workspace
			join(other, "ruff"),
			join(plain, "bin", "ruff"),
		]);
		expect(answers).toEqual([
			`リポジトリ ${mono} の中にあり、そのリポジトリは信頼されていません。${mono} を信頼すると（${TRUST}、親フォルダとして）実行できます`,
			`リポジトリ ${other} の中にあり、そのリポジトリは信頼されていません。${other} を信頼すると（${TRUST}、親フォルダとして）実行できます`,
			undefined,
		]);
	});

	it("judges a program DevHub delivered only for being in the Workspace's folder: taken in another repository (a dotfiles home), refused in an untrusted folder that holds it", async () => {
		const answers = await trust().programsCovered(
			localRuntime(),
			join(mono, "app"),
			[join(other, "ruff"), join(mono, "app", "ruff"), join(other, "ruff")],
			undefined,
			[true, true, false],
		);
		expect(answers).toEqual([
			undefined,
			`ワークスペースのフォルダ ${join(mono, "app")} の中にあり、そのフォルダは信頼されていません（${TRUST}）`,
			`リポジトリ ${other} の中にあり、そのリポジトリは信頼されていません。${other} を信頼すると（${TRUST}、親フォルダとして）実行できます`,
		]);
	});

	it("takes a trusted folder's programs and a trusted clone's, but not an untrusted clone inside it", async () => {
		const folderTrust = await granted(work);
		await folderTrust.check(localRuntime(), mine, ASKER, aTrustStart());
		const answers = await covered(folderTrust, work, [
			join(work, ".venv", "bin", "python"),
			join(work, "ruff"),
			join(mine, "ruff"),
			join(work, "vendor", "evil", "ruff"),
		]);
		expect(answers).toEqual([
			undefined,
			undefined,
			undefined,
			`リポジトリ ${join(work, "vendor", "evil")} の中にあり、そのリポジトリは信頼されていません（${TRUST}）`,
		]);
	});

	it("tells how a folder a server would start for stands: trusted with the Workspace's own tree and the machine's own, else what trusting it trusts, which is enough", async () => {
		const folderTrust = await granted(work);
		const at = (folder: string) =>
			folderTrust.trustOfRoot(localRuntime(), work, folder);
		for (const folder of [work, join(work, "src"), join(work, ".venv"), plain])
			expect(await at(folder)).toEqual({ trusted: true });
		// Tracked by its repository, and not: another unit is offered for each.
		await mkdir(join(other, "untracked"), { recursive: true });
		for (const [folder, kind] of [
			[other, "repository"],
			[join(work, "vendor", "evil"), "repository"],
			[join(other, "untracked"), "folder"],
		] as const) {
			const fresh = await granted(work);
			const there = () => fresh.trustOfRoot(localRuntime(), work, folder);
			const standing = await there();
			if (standing.trusted) throw new Error(`${folder} is trusted`);
			expect(standing).toMatchObject({ unit: { kind }, realFolder: folder });
			fresh.trustUnit(standing.unit);
			expect(await there()).toMatchObject({ trusted: true });
		}
	});

	it("takes the folder's repository only when its git directory is the folder's too", async () => {
		const folderTrust = await granted(work);
		const program = join(work, "src", "main.py");
		const elsewhere = loadTrust(
			join(root, `trust-${String(Math.random())}.json`),
			{
				ask: trustsAll,
				// The same top, another git directory: not the folder's repository.
				workTree: async (_runtime, directory) => {
					const tree = await readWorkTree(command, directory);
					return directory === join(work, "src") && tree.kind === "repository"
						? { ...tree, commonDir: join(other, ".git") }
						: tree;
				},
			},
		).trust;
		await elsewhere.check(localRuntime(), work, ASKER, aTrustStart());
		expect(await covered(folderTrust, work, [program])).toEqual([undefined]);
		expect(await covered(elsewhere, work, [program])).toEqual([
			`リポジトリ ${work} の中にあり、そのリポジトリは信頼されていません（${TRUST}）`,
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
			`リポジトリ ${work} の中にあり、そのリポジトリは信頼されていません。${work} を信頼すると（${TRUST}、親フォルダとして）実行できます`,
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
			[failing(new Refusal("connection reset")), /connection reset/u],
			[
				failing({ code: 1, stderr: Buffer.from("no sh") }),
				/DevHub の中で問題が起きた/u,
			],
			// Cut short: no `end`, a field missing.
			[
				failing({ stdout: Buffer.from(`${plain}/bin\u00000\u0000`) }),
				/DevHub の中で問題が起きた/u,
			],
			[failing({ stdout: Buffer.from("") }), /DevHub の中で問題が起きた/u],
		] as const) {
			const answers = await covered(trust(), work, targets, runtime);
			expect(answers).toHaveLength(2);
			for (const answer of answers)
				expect(answer).toMatch(
					/^場所を調べられなかったため、信頼されていないフォルダにあるものとして扱います/u,
				);
			expect(answers[0]).toMatch(why);
		}
	});

	it("counts a directory git cannot place as untrusted, and one with no git outside the folder", async () => {
		const failingGit = loadTrust(join(root, "trust-git.json"), {
			ask: () => Promise.reject(new Error("not asked")),
			identify: () =>
				Promise.resolve({ kind: "none", reason: "git-unavailable" }),
			workTree: (_runtime, directory) =>
				directory === plain + "/bin"
					? Promise.reject(new Refusal("git crashed"))
					: Promise.resolve({ kind: "none", reason: "git-unavailable" }),
		}).trust;
		const answers = await covered(failingGit, undefined, [
			join(plain, "bin", "ruff"),
			"/usr/bin/env",
		]);
		expect(answers[0]).toMatch(/判断できなかったため.*git crashed/u);
		expect(answers[1]).toMatch(/git がないため/u);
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
			names: { container: "box" },
			realpath: (path: string) => Promise.resolve(path),
			exec: () =>
				Promise.resolve(
					anExecResult({
						stdout: `${fields.map(([dir, flag]) => `${dir}\u0000${flag}\u0000`.repeat(3)).join("")}end\u0000`,
					}),
				),
		});
		const answers = await folderTrust.programsCovered(
			localRuntime(),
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
			`リポジトリ ${join(work, "vendor", "evil")} の中にあり、そのリポジトリは信頼されていません（${TRUST}）`,
			undefined,
			"/ws/node_modules/.bin はコンテナのマウントの下にありますが、マシンのフォルダではないため、どこのものか判断できません",
		]);
		// Untrusted, the folder as the container sees it is the folder.
		const untrusted = await trust().programsCovered(
			localRuntime(),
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
		expect(untrusted[0]).toMatch(/ワークスペースのフォルダ .* の中にあり/u);
	});

	it("counts a path as in the folder when a link it passes stands there, wherever it ends", async () => {
		const out = join(plain, "out");
		await mkdir(out);
		// To the folder's own link and out again: whole, in the middle, by a
		// relative target, and by a link to a link.
		await symlink(join(work, "outbin"), join(out, "bin"));
		await symlink("../../work/outbin/ruff", join(out, "ruff"));
		await symlink(join(out, "bin"), join(out, "twice"));
		// Links with none of the folder's.
		await symlink(join(plain, "bin"), join(out, "apart"));
		const through = [
			join(out, "bin", "ruff"),
			join(out, "ruff"),
			join(out, "twice", "ruff"),
			join(out, "twice", "gone", "ruff"),
		];
		const refused = `ワークスペースのフォルダ ${work} の中にあり、そのフォルダは信頼されていません（${TRUST}）`;
		expect(
			await covered(trust(), work, [
				...through,
				join(out, "apart", "ruff"),
				// A `..` after a link is from where it leads.
				`${out}/apart/../bin/ruff`,
			]),
		).toEqual([...through.map(() => refused), undefined, undefined]);
		// Trusted, it is as any other.
		expect(await covered(await granted(work), work, through)).toEqual(
			through.map(() => undefined),
		);
		const places = await grantedPlaces(localRuntime(), work, [
			join(out, "bin"),
			join(out, "apart"),
			join(plain, "venv"),
			join(plain, "gone"),
		]);
		expect(places).toEqual([
			{ inFolder: true, at: join(plain, "bin") },
			{ inFolder: false, at: join(plain, "bin") },
			{ inFolder: true, at: join(work, ".venv") },
			{ inFolder: false },
		]);
		await expect(
			grantedPlaces(localRuntime(), work, [join(plain, "loop")]),
		).rejects.toThrow(/リンクをたどれませんでした/u);
	});

	it("takes a container's path by a parent folder's trust only where it really is under it", async () => {
		const folderTrust = await granted(work);
		await folderTrust.trustParent(localRuntime(), plain);
		await symlink(other, join(plain, "other"));
		// A mount as Docker spells it, its source a link out of the trusted folder.
		const at = (directory: string, written = directory) => ({
			runtime: {
				names: { container: "box" },
				realpath: (path: string) => Promise.resolve(path),
				exec: () =>
					Promise.resolve(
						anExecResult({
							stdout: `${[written, directory, directory].map((one) => `${one}\u00000\u0000`).join("")}end\u0000`,
						}),
					),
			},
			folder: "/ws",
			paths: pathMapFromMounts([
				{ type: "bind", source: plain, destination: "/plain" },
				{ type: "bind", source: join(plain, "other"), destination: "/other" },
			]),
		});
		const judge = async (
			toolchain: ReturnType<typeof at>,
			runtime = localRuntime(),
		) =>
			(
				await folderTrust.programsCovered(
					runtime,
					work,
					["/any/program"],
					toolchain,
				)
			)[0];
		expect(await judge(at("/plain/bin"))).toBeUndefined();
		// Written through a link only the container follows.
		expect(await judge(at("/usr/bin", "/plain/there"))).toBeUndefined();
		expect(await judge(at("/other"))).toMatch(
			/そのリポジトリは信頼されていません/u,
		);
		expect(await judge(at("/plain/gone"))).toMatch(/判断できなかった/u);
		// Where it really is cannot be told, which is not that it is not there.
		const unread = Object.assign(Object.create(localRuntime()) as Runtime, {
			realpath: () => Promise.reject(new Error("connection reset")),
		});
		expect(await judge(at("/usr/bin", "/plain/there"), unread)).toMatch(
			/判断できなかった/u,
		);
	});

	it("tells how a folder in a container stands by where the container's own links lead", async () => {
		const folderTrust = await granted(work);
		await folderTrust.trustParent(localRuntime(), mine);
		const names = { container: "box" };
		const standing = await folderTrust.trustOfRoot(
			localRuntime(),
			work,
			"/mine/link",
			{
				runtime: {
					names,
					realpath: () => Promise.resolve("/other"),
					exec: () =>
						Promise.resolve(
							anExecResult({
								stdout: `${"/other\u00000\u0000".repeat(3)}end\u0000`,
							}),
						),
				},
				folder: "/ws",
				paths: pathMapFromMounts([
					{ type: "bind", source: mine, destination: "/mine" },
					{ type: "bind", source: other, destination: "/other" },
				]),
			},
		);
		expect(standing).toMatchObject({ trusted: false, realFolder: other });
	});

	it("cannot tell how a folder in a container's volume stands", async () => {
		const folderTrust = await granted(work);
		await expect(
			folderTrust.trustOfRoot(localRuntime(), work, "/ws/node_modules/x", {
				runtime: {
					names: { container: "box" },
					realpath: (path) => Promise.resolve(path),
					exec: () =>
						Promise.resolve(
							anExecResult({
								stdout: `${"/ws/node_modules/x\u00001\u0000".repeat(3)}end\u0000`,
							}),
						),
				},
				folder: "/ws",
				paths: pathMapFromMounts([
					{ type: "bind", source: work, destination: "/ws" },
					{ type: "volume", source: "nm", destination: "/ws/node_modules" },
				]),
			}),
		).rejects.toThrow(/どこのものか判断できません/u);
	});

	it("reads no answer that does not say that it ended", () => {
		const places = "/a\u00000\u0000".repeat(3);
		expect(programPlacesFrom(`${places}end\u0000`, 1)).toHaveLength(1);
		expect(() => programPlacesFrom(`${places}en\u0000`, 1)).toThrow(
			/not to its end/u,
		);
	});
});
