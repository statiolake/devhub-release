/**
 * How the git DevHub runs is run, and what one that failed says.
 */

import { anExecResult } from "../runtime/runtime.testKit.js";
import { join } from "node:path";
import { TRUSTING } from "./gitRepository.testKit.js";
import { describe, expect, it } from "vitest";
import {
	errorWire,
	NamedFailure,
	workspaceFailure,
} from "../../model/failure.js";
import { localRuntime } from "../runtime/registry.js";
import type { ExecRequest, ExecResult, Runtime } from "../runtime/runtime.js";
import { PortFailure } from "../terminal/ports.js";
import { fetchOriginFirst } from "./gitCheckouts.js";
import { notAsAsked } from "./folderInGit.js";
import { runGit, saysNoRepository } from "./git.js";
import { TOO_OLD } from "./gitGuard.js";
import {
	command,
	repository,
	eachWithARepository,
} from "./gitRepository.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

eachWithARepository();

describe("a git whose folder has gone", () => {
	it("says which folder, and not that a program of DevHub's is missing", async () => {
		const gone = join(repository, "gone");
		const failure = await runGit(command, ["status"], { cwd: gone }).catch(
			(error: unknown) => error,
		);
		expect(errorWire(failure)).toMatchObject({
			code: "workspace_unavailable",
			summary: `フォルダ ${gone} が見つからないため、実行できませんでした。フォルダを元の場所に戻してから、もう一度試してください。`,
			technical: expect.stringContaining(`the folder ${gone} is not there`),
		});
	});
});

describe("a git that says there is no repository", () => {
	it("is git's not a git repository, at a mount point too", async () => {
		const at = " (local: git rev-parse --show-toplevel in /mnt/plain)";
		expect(
			saysNoRepository(
				workspaceFailure(
					`fatal: not a git repository (or any of the parent directories): .git${at}`,
				),
			),
		).toBe(true);
		// What git says at a mount point: the fact, and then where it stopped.
		const atMount = fakeOf<Runtime>("Runtime", {
			id: "local",
			names: {},
			environment: () => Promise.resolve({}),
			exec: () =>
				Promise.resolve(
					anExecResult({
						code: 128,
						stderr:
							"fatal: not a git repository (or any parent up to mount point /mnt)\nStopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).\n",
					}),
				),
			ptyPlan: undefined,
			deepestExisting: undefined,
			linkAt: () => Promise.resolve(undefined),
		});
		const failure = await runGit(
			{ runtime: atMount, git: "/usr/bin/git", trust: TRUSTING },
			["rev-parse", "--show-toplevel"],
			{ cwd: "/mnt/plain" },
		).catch((error: unknown) => error);
		expect(saysNoRepository(failure)).toBe(true);
		expect(
			saysNoRepository(
				workspaceFailure(
					`fatal: detected dubious ownership in repository at '/mnt/plain'${at}`,
				),
			),
		).toBe(false);
	});
});

describe("a git that fails", () => {
	it("throws git's own last line, not a sentence DevHub made up", async () => {
		await expect(
			runGit(command, ["checkout", "no-such-branch"], { cwd: repository }),
		).rejects.toThrow(/no-such-branch/u);
	});
});

describe("the environment git runs in", () => {
	/** A host with its own login environment, keeping what it is asked. */
	function host(
		answer: (request: ExecRequest) => ExecResult | Promise<ExecResult>,
	): { runtime: Runtime; seen: ExecRequest[] } {
		const seen: ExecRequest[] = [];
		const runtime = fakeOf<Runtime>("Runtime", {
			id: "ssh:example-host",
			names: { host: "example-host" },
			environment: () =>
				Promise.resolve({ HOME: "/home/u", PATH: "/usr/local/bin:/usr/bin" }),
			exec: async (request: ExecRequest) => {
				seen.push(request);
				return answer(request);
			},
			ptyPlan: undefined,
			deepestExisting: undefined,
			linkAt: () => Promise.resolve(undefined),
		});
		return { runtime, seen };
	}

	const ok = (stdout = ""): ExecResult =>
		anExecResult({ stdout: stdout, stderr: "" });
	const refused = (stderr: string): ExecResult =>
		anExecResult({
			code: 128,
			stdout: "",
			stderr: Buffer.from(stderr),
		});
	const NO_USERNAME =
		"fatal: could not read Username for 'https://github.com': No such device or address";

	it("is the host's in the refusal of a git too old for an untrusted folder, which names it", async () => {
		const { runtime, seen } = host(() => ({ ...ok(), code: TOO_OLD }));
		const untrusting = {
			runtime,
			git: "/usr/bin/git",
			trust: { ...TRUSTING, trusted: () => Promise.resolve(false) },
		};
		const failure = await runGit(untrusting, ["status"], {
			cwd: "/home/u/devhub",
		}).catch((error: unknown) => error);
		expect(errorWire(failure).summary).toMatch(
			/^example-host の Git が古いため、/u,
		);
		// The reading alone was asked: the command itself never ran.
		expect(seen).toHaveLength(1);
		expect(notAsAsked("", runtime, "/x").wire.summary).toContain(
			"example-host の Git を 2.31 以降に",
		);
	});

	it("is the host's own for a host's git, even one resolved to an absolute path", async () => {
		const { runtime, seen } = host(() => ok());
		await runGit({ runtime, git: "/usr/bin/git" }, ["fetch", "origin"]);
		expect(seen).toHaveLength(1);
		expect(seen[0]!.argv).toEqual(["/usr/bin/git", "fetch", "origin"]);
		// The host's HOME, so its ~/.gitconfig and credential helper are read.
		expect(seen[0]!.env).toEqual({
			HOME: "/home/u",
			PATH: "/usr/local/bin:/usr/bin",
		});
	});

	it("is this machine's own for git here", async () => {
		const runtime = localRuntime();
		const printed = await runGit({ runtime, git: "git" }, [
			"config",
			"--get",
			"--default",
			"none",
			"devhub.unset",
		]);
		expect(printed.trim()).toBe("none");
	});

	it("lays what a caller adds over the machine's own, and nothing else", async () => {
		const { runtime, seen } = host(() => ok());
		await runGit(
			{
				runtime,
				git: "/usr/bin/git",
				addedEnvironment: { GIT_TERMINAL_PROMPT: "0" },
			},
			["status"],
		);
		expect(seen[0]!.env).toEqual({
			HOME: "/home/u",
			PATH: "/usr/local/bin:/usr/bin",
			GIT_TERMINAL_PROMPT: "0",
		});
	});

	it("says, for a host's git that failed, which machine and what it ran", async () => {
		const { runtime } = host(() => refused(`${NO_USERNAME}\n`));
		await expect(
			runGit(
				{ runtime, git: "/usr/bin/git", trust: TRUSTING },
				["fetch", "origin"],
				{
					cwd: "/home/u/devhub",
				},
			),
		).rejects.toThrow(
			`${NO_USERNAME} (ssh:example-host: /usr/bin/git fetch origin in /home/u/devhub)`,
		);
	});

	it("quotes the line that says why, not what git says to try", async () => {
		const { runtime } = host(() =>
			refused(
				"ERROR: Repository not found.\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n",
			),
		);
		await expect(
			runGit(
				{ runtime, git: "/usr/bin/git", trust: TRUSTING },
				["fetch", "origin"],
				{
					cwd: "/home/u/devhub",
				},
			),
		).rejects.toThrow(
			"ERROR: Repository not found. (ssh:example-host: /usr/bin/git fetch origin in /home/u/devhub)",
		);
	});

	it("names what was added, never its value", async () => {
		const { runtime } = host(() => refused("fatal: nope\n"));
		const failure = await runGit(
			{
				runtime,
				git: "/usr/bin/git",
				addedEnvironment: { GIT_ASKPASS: "/secret/path" },
			},
			["fetch"],
		).catch((error: unknown) => error as NamedFailure);
		expect((failure as NamedFailure).wire.summary).toBe(
			"fatal: nope (ssh:example-host: /usr/bin/git fetch, with GIT_ASKPASS added)",
		);
		expect(JSON.stringify((failure as NamedFailure).wire)).not.toContain(
			"/secret/path",
		);
	});

	it("says which machine for git here too", async () => {
		const runtime = fakeOf<Runtime>("Runtime", {
			id: "local",
			names: {},
			environment: () => Promise.resolve({}),
			exec: () => Promise.resolve(refused("fatal: Repository not found\n")),
			ptyPlan: undefined,
			deepestExisting: undefined,
			linkAt: () => Promise.resolve(undefined),
		});
		await expect(
			runGit(
				{ runtime, git: "/usr/bin/git", trust: TRUSTING },
				["fetch", "origin"],
				{
					cwd: "/Users/u/devhub",
				},
			),
		).rejects.toThrow(
			"fatal: Repository not found (local: /usr/bin/git fetch origin in /Users/u/devhub)",
		);
	});

	it("says which machine for a git that never answered", async () => {
		const { runtime } = host(() => {
			throw new PortFailure("timed_out");
		});
		await expect(
			runGit(
				{ runtime, git: "/usr/bin/git", trust: TRUSTING },
				["fetch", "origin"],
				{
					cwd: "/home/u/devhub",
					timeoutMs: 5000,
				},
			),
		).rejects.toThrow(
			"git fetch が 5 秒以内に応答しませんでした。 (ssh:example-host: /usr/bin/git fetch origin in /home/u/devhub)",
		);
	});

	it("puts the machine and command in a failed fetch's question, as git_fetch_failed", async () => {
		const { runtime, seen } = host((request) =>
			request.argv[1] === "remote"
				? ok("origin\n")
				: request.argv[1] === "rev-parse"
					? ok("\n/home/u/devhub/.git\n/home/u/devhub/.git\nfalse\n")
					: refused(`${NO_USERNAME}\n`),
		);
		const failure = await fetchOriginFirst(
			{ runtime, git: "/usr/bin/git", trust: TRUSTING },
			"/home/u/devhub",
		).catch((error: unknown) => error as NamedFailure);
		expect(failure).toBeInstanceOf(NamedFailure);
		expect((failure as NamedFailure).wire).toMatchObject({
			code: "git_fetch_failed",
			summary: `最新の変更を取得できませんでした: ${NO_USERNAME} (ssh:example-host: /usr/bin/git fetch --quiet -- origin in /home/u/devhub)`,
		});
		// Every git of the fetch ran in the host's environment.
		for (const request of seen) expect(request.env?.["HOME"]).toBe("/home/u");
	});
});
