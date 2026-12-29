/**
 * In a folder nobody trusted, no program its repository names is started by
 * DevHub's git. Every one named here only leaves a file behind.
 */

import { access, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { ExecRequest, Runtime } from "../runtime/runtime.js";
import { type GitCommand, type GitTrust, runGit } from "./git.js";
import { guardedArguments, heldFrom, readingOf } from "./gitGuard.js";
import {
	command,
	eachWithARepository,
	parent,
	repository,
} from "./gitRepository.testKit.js";
import { shellProgram } from "../../model/scratch.testKit.js";

eachWithARepository();

let marks: string;
const held: string[] = [];
const trusting = (trusted: boolean): GitTrust => ({
	trusted: () => Promise.resolve(trusted),
	held: (_folder, names) => {
		held.push(...names);
	},
});
const inTrusted: GitCommand = { ...command, trust: trusting(true) };
const inUntrusted: GitCommand = { ...command, trust: trusting(false) };

const set = (key: string, value: string) =>
	runGit(inTrusted, ["config", key, value], { cwd: repository });
/** A program that leaves `name` in `marks`, then does `then`. */
const leaves = (name: string, then = "cat") =>
	`touch '${join(marks, name)}'; ${then}`;
const started = async () => (await readdir(marks)).sort();

beforeEach(async () => {
	held.length = 0;
	marks = join(parent, "marks");
	await mkdir(marks);
	const upstream = join(parent, "upstream");
	await runGit(inTrusted, ["clone", "--bare", repository, upstream]);
	await set("remote.origin.url", upstream);
	await set("remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
	await writeFile(join(repository, "a.txt"), "one\n");
	await writeFile(
		join(repository, ".gitattributes"),
		"*.txt filter=f diff=d\n",
	);
	await runGit(inTrusted, ["add", "."], { cwd: repository });
	await runGit(inTrusted, ["commit", "-m", "second"], { cwd: repository });
	// All that follows is the repository's own word, in a file it includes.
	const included = join(repository, ".git", "more");
	await writeFile(included, "");
	await set("include.path", "more");
	const more = (key: string, value: string) =>
		runGit(inTrusted, ["config", "--file", included, key, value]);
	await more("filter.f.clean", leaves("clean"));
	await more("filter.f.smudge", leaves("smudge"));
	await more("filter.f.required", "true");
	await more("diff.d.textconv", leaves("textconv", "cat"));
	await more("core.fsmonitor", leaves("fsmonitor", "exit 1;"));
	await more(
		"remote.origin.uploadpack",
		leaves("uploadpack", "git-upload-pack"),
	);
	const hook = join(repository, ".git", "hooks", "post-checkout");
	await mkdir(join(repository, ".git", "hooks"), { recursive: true });
	shellProgram(hook, leaves("hook", "true"));
	// As long as it was, so that git has to read it to tell.
	await writeFile(join(repository, "a.txt"), "two\n");
});

/** What DevHub asks git for, and what the repository would have had started. */
const ASKED: readonly (readonly [string, () => readonly string[], string[]])[] =
	[
		["a status", () => ["status", "--porcelain"], ["clean", "fsmonitor"]],
		[
			"a status for a program to read",
			() => ["status", "--porcelain=v2", "-z"],
			["clean", "fsmonitor"],
		],
		["a diff", () => ["diff"], ["clean", "fsmonitor", "textconv"]],
		["a commit", () => ["show", "HEAD"], ["textconv"]],
		["a log with its changes", () => ["log", "-p"], ["textconv"]],
		[
			"a new worktree",
			() => ["worktree", "add", "-b", "x", join(parent, "x")],
			["hook", "smudge"],
		],
	];

describe("the programs a repository names", () => {
	it.each(ASKED)("%s starts none in a folder not trusted", async (_, args) => {
		await runGit(inUntrusted, args(), { cwd: repository });
		expect(await started()).toEqual([]);
		expect(held).not.toEqual([]);
	});

	it.each(ASKED)("%s starts them in a trusted one", async (_, args, all) => {
		await runGit(inTrusted, args(), { cwd: repository });
		expect(await started()).toEqual(expect.arrayContaining(all));
		expect(held).toEqual([]);
	});

	it("a switch leaves a submodule, whose own configuration was not read, as it is", async () => {
		const at = { cwd: repository };
		const sub = { cwd: join(repository, "s") };
		const git = (args: readonly string[], where = at) =>
			runGit(inTrusted, args, where);
		await git(["checkout", "--force", "HEAD"]);
		await git(["init", sub.cwd]);
		await writeFile(join(sub.cwd, ".gitattributes"), "*.txt filter=in\n");
		for (const text of ["one\n", "two\n"]) {
			await writeFile(join(sub.cwd, "b.txt"), text);
			await git(["add", "."], sub);
			await git(["commit", "-m", text], sub);
			await git(["add", "s"]);
			await git(["commit", "-m", text]);
			if (text === "one\n") await git(["branch", "before"]);
		}
		await writeFile(
			join(repository, ".gitmodules"),
			'[submodule "s"]\n\tpath = s\n\turl = ./s\n',
		);
		await git(["submodule", "init"]);
		await git(["submodule", "absorbgitdirs"]);
		await git(["config", "submodule.recurse", "true"]);
		await git(["config", "filter.in.smudge", leaves("inside")], sub);
		for (const mark of await started()) await rm(join(marks, mark));
		await runGit(inUntrusted, ["switch", "before"], at);
		expect(await started()).toEqual([]);
		await git(["switch", "main"]);
		await git(["submodule", "update"]);
		for (const mark of await started()) await rm(join(marks, mark));
		await git(["switch", "before"]);
		expect(await started()).toContain("inside");
	});

	it("what git answers without starting one is asked with nothing read before", async () => {
		const ran: (string | undefined)[] = [];
		const watched: GitCommand = {
			...inUntrusted,
			runtime: Object.assign(Object.create(command.runtime) as Runtime, {
				exec: (request: ExecRequest) => {
					ran.push(request.argv[0]);
					return command.runtime.exec(request);
				},
				environment: () => command.runtime.environment(),
			}),
		};
		const asked = [
			["rev-parse", "--show-toplevel"],
			["remote"],
			["remote", "get-url", "origin"],
			["worktree", "list", "--porcelain"],
			["branch", "--show-current"],
		];
		for (const args of asked) await runGit(watched, args, { cwd: repository });
		expect(ran).toEqual(asked.map(() => "git"));
		expect(await started()).toEqual([]);
	});

	it("a git too old to be told what to leave out is not run, saying so", async () => {
		const old = join(parent, "old-git");
		await writeFile(old, '#!/bin/sh\nunset GIT_CONFIG_COUNT\nexec git "$@"\n', {
			mode: 0o755,
		});
		await expect(
			runGit({ ...inUntrusted, git: old }, ["status", "--porcelain"], {
				cwd: repository,
			}),
		).rejects.toThrow(/2\.31 以降/u);
		expect(await started()).toEqual([]);
	});

	it("a remote's own program is not started: the fetch is refused, saying so", async () => {
		const fetch = ["fetch", "--quiet", "--", "origin"];
		for (const args of [fetch, ["remote", "show", "origin"]])
			await expect(
				runGit(inUntrusted, args, { cwd: repository }),
			).rejects.toThrow(
				/not allowed.*信頼されていないため.*remote\.origin\.uploadpack/su,
			);
		expect(await started()).toEqual([]);
		await runGit(inTrusted, fetch, { cwd: repository });
		expect(await started()).toContain("uploadpack");
	});

	it("a remote with no program of its own is fetched in a folder not trusted", async () => {
		const clone = join(parent, "clone");
		await runGit(command, ["clone", join(parent, "upstream"), clone]);
		await runGit(inUntrusted, ["fetch", "--quiet"], { cwd: clone });
		expect(held).toEqual([]);
	});

	it("none is started by a git nobody said the trust of", async () => {
		await runGit(command, ["status", "--porcelain"], { cwd: repository });
		expect(await started()).toEqual([]);
	});

	it("the answers are git's own: the change, the difference, the files", async () => {
		const at = { cwd: repository };
		expect(await runGit(inUntrusted, ["status", "--porcelain"], at)).toBe(
			" M a.txt\n",
		);
		expect(await runGit(inUntrusted, ["diff"], at)).toContain("+two");
		await runGit(
			inUntrusted,
			["worktree", "add", "-b", "x", join(parent, "x")],
			at,
		);
		await access(join(parent, "x", "a.txt"));
	});

	it("names what it did without, a new worktree's hook too", async () => {
		await runGit(
			inUntrusted,
			["worktree", "add", "-b", "x", join(parent, "x")],
			{ cwd: repository },
		);
		expect(held).toEqual(
			expect.arrayContaining([
				"hooks/post-checkout",
				"filter.f.smudge",
				"core.fsmonitor",
			]),
		);
	});

	it("a failure says what git ran without, and where to trust the folder", async () => {
		await expect(
			runGit(inUntrusted, ["checkout", "nowhere"], { cwd: repository }),
		).rejects.toThrow(
			/信頼されていないため.*filter\.f\.clean.*フォルダを信頼してから/su,
		);
	});

	it("a repository that names none is not spoken of", async () => {
		const plain = join(parent, "plain");
		await runGit(command, ["init", "--quiet", plain]);
		await runGit(inUntrusted, ["status", "--porcelain"], { cwd: plain });
		expect(held).toEqual([]);
	});
});

describe("what is the person's own", () => {
	/** Git with `lines` as the person's `~/.gitconfig`. */
	async function withOwn(lines: string): Promise<GitCommand> {
		const file = join(parent, "own.gitconfig");
		await writeFile(file, lines);
		return {
			...inUntrusted,
			addedEnvironment: {
				...command.addedEnvironment,
				GIT_CONFIG_GLOBAL: file,
			},
		};
	}

	/** What a git command run so reads for `key`, in order. */
	const reads = async (git: GitCommand, key: string) =>
		(
			await runGit(git, ["config", "--get-all", key], { cwd: repository })
		).split("\n");

	it("their credential helper answers, and the repository's does not", async () => {
		await set(
			"credential.helper",
			`!${leaves("credential", "echo password=theirs")}`,
		);
		const own = await withOwn(
			[
				'[credential "https://example.com"]',
				`\thelper = "!f() { echo username=me; echo password=mine; }; f"`,
			].join("\n"),
		);
		const answer = await runGit(own, ["credential", "fill"], {
			cwd: repository,
			stdin: "protocol=https\nhost=example.com\n\n",
		});
		expect(answer).toContain("password=mine");
		expect(await started()).toEqual([]);
		expect(held).toContain("credential.helper");
	});

	it("their ssh command, filter and folder of hooks are used", async () => {
		await set("core.sshCommand", leaves("ssh"));
		const hooks = join(parent, "own-hooks");
		await mkdir(hooks);
		await writeFile(
			join(hooks, "post-checkout"),
			`#!/bin/sh\n${leaves("own-hook", "true")}\n`,
			{ mode: 0o755 },
		);
		const own = await withOwn(
			[
				"[core]",
				"\tsshCommand = ssh -F /home/user/config",
				`\thooksPath = ${hooks}`,
				'[filter "f"]',
				`\tsmudge = sed s/one/1/`,
				"\tclean = sed s/1/one/",
				"\trequired = true",
			].join("\n"),
		);
		expect((await reads(own, "core.sshCommand")).at(-2)).toBe(
			"ssh -F /home/user/config",
		);
		await runGit(own, ["worktree", "add", "-b", "x", join(parent, "x")], {
			cwd: repository,
		});
		expect(await started()).toEqual(["own-hook"]);
		expect(
			await runGit(own, ["status", "--porcelain"], { cwd: join(parent, "x") }),
		).toBe("");
	});

	it("what they already say by the environment stays, ours after it", () => {
		const { environment } = heldFrom("", {
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "user.name",
			GIT_CONFIG_VALUE_0: "me",
			GIT_SSH: "/opt/my ssh",
		});
		expect(environment["GIT_CONFIG_KEY_0"]).toBeUndefined();
		expect(environment["GIT_CONFIG_KEY_1"]).toBe("core.fsmonitor");
		expect(Object.values(environment)).toContain("'/opt/my ssh'");
	});
});

describe("the keys git has", () => {
	/**
	 * Git's own list of what is configured, held against ours: a key that
	 * sounds as if it named a program is switched off, or is here with why it
	 * need not be.
	 */
	it("each that names a program is switched off, or known not to matter", async () => {
		const NOT_OURS =
			/^(?:advice|color|column|browser|man|instaweb|help|difftool|mergetool|guitool|sendemail|gitcvs|receive|fsck|notes|rebase|clean|commit|completion|uploadpackfilter|uploadarchive|pack|clone|http)\.|^diff\.(?:guitool|tool)|^merge\.(?:guitool|tool)|\.(?:wordRegex|xfuncname|binary|cachetextconv|name|recursive|proxy|proxyAuthMethod|useHttpPath)$/u;
		const keys = (await runGit(command, ["help", "--config"]))
			.split("\n")
			.filter((key) =>
				/(?:command|cmd|program|helper|hook|hooksPath|driver|uploadpack|receivepack|vcs|askPass|editor|pager|gitProxy|fsmonitor|external|textconv|clean|smudge|process)>?$/iu.test(
					key,
				),
			)
			.filter((key) => !NOT_OURS.test(key));
		// Git reads this one only from the person's or the machine's file.
		const known = new Set([
			"uploadpack.packObjectsHook",
			"gc.recentObjectsHook",
		]);
		const missing: string[] = [];
		for (const key of keys) {
			const one = key
				.replace("<format>", "openpgp")
				.replaceAll(/<[^>]+>/gu, "x");
			const [section, ...rest] = one.split(".");
			const spelled = [
				section,
				...rest.slice(0, -1),
				rest.at(-1)!.toLowerCase(),
			].join(".");
			const { names, environment } = heldFrom(
				`local\0${spelled}\nsome program\0`,
				{},
			);
			if (
				!names.includes(spelled) &&
				!Object.values(environment).includes(spelled) &&
				!known.has(key)
			)
				missing.push(key);
		}
		expect(keys.length).toBeGreaterThan(15);
		expect(missing).toEqual([]);
	});

	it("an answer that does not read is refused, not guessed at", () => {
		expect(() => heldFrom("local\0core.x", {})).toThrow(/cannot read/u);
	});

	it("the reading is asked with git and words apart, never in its text", () => {
		expect(readingOf("/opt/a b/git", ["worktree", "add"]).slice(3)).toEqual([
			"sh",
			"/opt/a b/git",
			"post-checkout",
		]);
		expect(guardedArguments(["rev-parse", "HEAD"])).toEqual([
			"rev-parse",
			"HEAD",
		]);
	});
});
