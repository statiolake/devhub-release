import { describe, expect, it } from "vitest";
import { CODEX, fakeRuntime, programSaying } from "../sessions.testKit.js";
import {
	codexProfileWorkspace,
	codexWorkspaceWrite,
} from "./workspaceWrite.js";

const lines = (...messages: readonly object[]) =>
	messages.map((one) => `${JSON.stringify(one)}\n`).join("");
const machine = (stdout: string, stderr = "") =>
	programSaying(fakeRuntime("/home/user"), stdout, stderr);
const workspaceWriteOf = (stdout: string) =>
	codexWorkspaceWrite({ runtime: machine(stdout), profile: CODEX }, "/work");
const profileWorkspaceOf = (stdout: string, stderr?: string) =>
	codexProfileWorkspace(
		{ runtime: machine(stdout, stderr), profile: CODEX },
		"/work",
	);
const greeted = { id: 1, result: { userAgent: "devhub/0.180.0" } };
const config = (own: object | null) => ({
	id: 2,
	result: { config: { sandbox_workspace_write: own }, origins: {} },
});
const profiles = (...ids: readonly string[]) => ({
	id: 3,
	result: { data: ids.map((id) => ({ id, allowed: true })), nextCursor: null },
});

describe("what a Codex's workspace-write sandbox gives", () => {
	it("is what its configuration comes to, in whichever order it answers", async () => {
		const own = {
			writable_roots: ["/data/x"],
			network_access: true,
			exclude_tmpdir_env_var: false,
			exclude_slash_tmp: true,
		};
		await expect(
			profileWorkspaceOf(
				lines(greeted, profiles(":workspace", "devhub"), config(own)),
			),
		).resolves.toEqual({
			writableRoots: ["/data/x"],
			networkAccess: true,
			excludeSlashTmp: true,
			excludeTmpdirEnvVar: false,
		});
		await expect(
			profileWorkspaceOf(lines(greeted, config(null), profiles("devhub"))),
		).resolves.toEqual({
			writableRoots: [],
			networkAccess: false,
			excludeSlashTmp: false,
			excludeTmpdirEnvVar: false,
		});
	});

	it("is asked without the profiles where none is wanted, and a Codex that does not say is refused", async () => {
		await expect(
			workspaceWriteOf(lines(greeted, config({ writable_roots: ["/data/x"] }))),
		).resolves.toEqual({
			writableRoots: ["/data/x"],
			networkAccess: false,
			excludeSlashTmp: false,
			excludeTmpdirEnvVar: false,
		});
		await expect(
			workspaceWriteOf(
				lines(greeted, {
					id: 2,
					error: { code: -32603, message: "no config" },
				}),
			),
		).rejects.toThrow("no config");
	});

	it("is none for a Codex too old for permission profiles, or one that may not use DevHub's", async () => {
		const unknown = {
			id: 3,
			error: { code: -32600, message: "Invalid request: unknown variant" },
		};
		await expect(
			profileWorkspaceOf(lines(greeted, unknown, config(null))),
		).resolves.toBeUndefined();
		await expect(
			profileWorkspaceOf(lines(greeted, config(null), profiles(":read-only"))),
		).resolves.toBeUndefined();
	});

	it("throws, with what Codex said, when it did not answer", async () => {
		await expect(
			profileWorkspaceOf(lines(greeted), "error: bad config"),
		).rejects.toThrow(/サンドボックスの設定を読めませんでした.*bad config/u);
	});
});
