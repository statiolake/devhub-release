import { describe, expect, it } from "vitest";
import { workspaceWriteOf } from "./workspaceWrite.js";

const lines = (...messages: readonly object[]) =>
	messages.map((one) => `${JSON.stringify(one)}\n`).join("");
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
	it("is what its configuration comes to, in whichever order it answers", () => {
		const own = {
			writable_roots: ["/data/x"],
			network_access: true,
			exclude_tmpdir_env_var: false,
			exclude_slash_tmp: true,
		};
		expect(
			workspaceWriteOf(
				lines(greeted, profiles(":workspace", "devhub"), config(own)),
				"",
			),
		).toEqual({
			roots: ["/data/x"],
			network: true,
			withoutSlashTmp: true,
			withoutTmpdir: false,
		});
		expect(
			workspaceWriteOf(lines(greeted, config(null), profiles("devhub")), ""),
		).toEqual({
			roots: [],
			network: false,
			withoutSlashTmp: false,
			withoutTmpdir: false,
		});
	});

	it("is none for a Codex too old for permission profiles, or one that may not use DevHub's", () => {
		const unknown = {
			id: 3,
			error: { code: -32600, message: "Invalid request: unknown variant" },
		};
		expect(
			workspaceWriteOf(lines(greeted, unknown, config(null)), ""),
		).toBeUndefined();
		expect(
			workspaceWriteOf(
				lines(greeted, config(null), profiles(":read-only")),
				"",
			),
		).toBeUndefined();
	});

	it("throws, with what Codex said, when it did not answer", () => {
		expect(() => workspaceWriteOf(lines(greeted), "error: bad config")).toThrow(
			/サンドボックスの設定を読めませんでした.*bad config/u,
		);
	});
});
