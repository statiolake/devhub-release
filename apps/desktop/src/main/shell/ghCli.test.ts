/**
 * These run a real `gh` off a real PATH: a spawn that never starts and a
 * process that starts and exits non-zero are different events, and a stub that
 * resolves a value tests neither.
 */

import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { readGitHubLogin, readGitHubToken } from "./ghCli.js";
import { shellProgram } from "../../model/scratch.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

let directory: string;

function fakeGh(script: string): void {
	shellProgram(join(directory, "gh"), script);
}

beforeEach(async () => {
	directory = makeTempDir("devhub-gh-");
});

describe("reading the GitHub token", () => {
	it("is the token when `gh` is holding one", async () => {
		fakeGh('echo "gho_example"');
		const result = await readGitHubToken({ PATH: directory });
		expect(result).toEqual({ kind: "token", token: "gho_example" });
	});

	it("is `unauthenticated` when `gh` runs and declines", async () => {
		fakeGh("exit 1");
		const result = await readGitHubToken({ PATH: directory });
		expect(result).toEqual({ kind: "unauthenticated" });
	});

	it("is `unauthenticated` when `gh` succeeds but says nothing", async () => {
		fakeGh("exit 0");
		const result = await readGitHubToken({ PATH: directory });
		expect(result).toEqual({ kind: "unauthenticated" });
	});

	it("is `unrunnable`, naming PATH, when there is no `gh` to run", async () => {
		const result = await readGitHubToken({ PATH: directory });
		expect(result).toEqual({
			kind: "unrunnable",
			reason: {
				message: "there is no `gh` on DevHub's PATH",
				shown: expect.stringContaining("インストール") as string,
			},
		});
	});
});

describe("reading who GitHub says this machine is", () => {
	it("is the login when `gh` answers with one", async () => {
		fakeGh('echo "octocat"');
		const result = await readGitHubLogin({ PATH: directory });
		expect(result).toEqual({ kind: "login", login: "octocat" });
	});

	it("says what `gh` said of a question GitHub did not answer, which is no sign-in", async () => {
		fakeGh('echo "error connecting to api.github.com" >&2; exit 1');
		const result = await readGitHubLogin({ PATH: directory });
		expect(result).toEqual({
			kind: "unknown",
			reason:
				"gh が GitHub のユーザー名を答えませんでした（error connecting to api.github.com）。",
		});
	});

	it("says to log in when `gh` is not signed in", async () => {
		fakeGh("exit 4");
		const result = await readGitHubLogin({ PATH: directory });
		expect(result).toEqual({
			kind: "unknown",
			reason: expect.stringContaining("`gh auth login`") as string,
		});
	});

	it("names PATH, not the login, when there is no `gh` to run", async () => {
		const result = await readGitHubLogin({ PATH: directory });
		expect(result).toEqual({
			kind: "unknown",
			reason: expect.stringMatching(
				/^(?!.*gh auth login).*インストール/u,
			) as string,
		});
	});
});
