/**
 * What the person's `gh` says, or that it says nothing.
 *
 * These run a real `gh` off a real PATH rather than a mock, because the whole
 * distinction lives in how the process fails: a spawn that never starts and a
 * process that starts and exits non-zero are different events, and a stub that
 * resolves a value tests neither.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readGitHubLogin, readGitHubToken } from "./ghCli.js";
import { shellProgram } from "../../model/scratch.testKit.js";

let directory: string;

/** A `gh` on PATH that behaves however this test needs it to. */
function fakeGh(script: string): void {
	shellProgram(join(directory, "gh"), script);
}

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "devhub-gh-"));
});

afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

/**
 * "There is no token" used to cover both a `gh` that is not installed and a
 * `gh` that is installed and logged out. One answer meant one sentence, and the
 * sentence told a person with no GitHub CLI at all to run `gh auth login` —
 * advice that cannot work, for a reason that was never the reason.
 */
describe("reading the GitHub token", () => {
	it("is the token when `gh` is holding one", async () => {
		fakeGh('echo "gho_example"');
		const result = await readGitHubToken({ PATH: directory });
		expect(result).toEqual({ kind: "token", token: "gho_example" });
	});

	it("is `unauthenticated` when `gh` runs and declines", async () => {
		// The logged-out case: `gh` is installed and exits non-zero. The fix is
		// `gh auth login`, and this is the only outcome for which that is true.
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
		// Not a logged-out `gh`: no `gh`. Telling this person to log in is the bug
		// this outcome exists to prevent.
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

/**
 * Who `gh` says this machine is.
 *
 * Two answers here rather than three: a page that wanted an owner and did not
 * get one has the same thing to do — say so, and ask for `owner/name` — whether
 * `gh` is missing or logged out. The *reason* still differs, because the reason
 * is what a person acts on, so it is carried rather than collapsed.
 */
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
