/**
 * What the Codex of a profile would let a workspace-write turn do, asked of
 * that Codex: the profile DevHub starts it on in its place
 * (`WORKSPACE_PROFILE`, `modes.ts`) has to give the same. Its configuration
 * has several layers (the person's, the machine's, the project's, the command
 * line's), and only Codex says what they come to.
 */

import { programWhy } from "../../../../model/programSaid.js";
import { Refusal } from "../../../../model/refusal.js";
import type { Runtime } from "../../../runtime/runtime.js";
import type { SessionProfile } from "../sessionReading.js";
import { askAppServer } from "./askAppServer.js";
import { decodeLine } from "./decode.js";
import { codexInitialize } from "./initialize.js";
import {
	WORKSPACE_PROFILE,
	workspaceProfile,
	type WorkspaceWrite,
} from "./modes.js";
import { Reader } from "./reader.js";

const NOTHING_MORE: WorkspaceWrite = {
	roots: [],
	network: false,
	withoutSlashTmp: false,
	withoutTmpdir: false,
};

const WHAT = "Codex のサンドボックスの設定を読めませんでした";

/**
 * It, in `folder`; undefined: this Codex has no permission profiles a turn
 * can name (before 0.134). `trusted`: the project the start tells Codex is
 * trusted, whose configuration counts then; before the person's answer, none.
 */
export async function codexWorkspaceWrite(
	runtime: Runtime,
	profile: SessionProfile,
	folder: string,
	trusted?: string,
): Promise<WorkspaceWrite | undefined> {
	const answer = await askAppServer(runtime, profile, {
		requests: [
			{ id: 1, method: "initialize", params: codexInitialize("0", true) },
			{ method: "initialized" },
			{
				id: 2,
				method: "config/read",
				params: { cwd: folder, includeLayers: false },
			},
			{ id: 3, method: "permissionProfile/list", params: { cwd: folder } },
		],
		answers: [2, 3],
		args: [
			...workspaceProfile([], NOTHING_MORE),
			...(trusted === undefined
				? []
				: [
						"-c",
						`projects={${JSON.stringify(trusted)}={trust_level="trusted"}}`,
					]),
		],
		what: WHAT,
		tooLong: "codex's configuration was longer than expected",
	});
	return workspaceWriteOf(
		answer.stdout.toString("utf8"),
		answer.stderr.toString("utf8"),
	);
}

/** app-server's lines, as that. Exported for its tests. */
export function workspaceWriteOf(
	stdout: string,
	stderr: string,
): WorkspaceWrite | undefined {
	const reader = new Reader(undefined);
	const answers = new Map<unknown, unknown>();
	for (const line of stdout.split("\n")) {
		if (line.trim() === "") continue;
		const message = decodeLine(reader, line);
		if (message.kind === "response") answers.set(message.id, message.result);
		if (message.kind !== "error") continue;
		// An app-server without the method.
		if (message.id === 3) return undefined;
		throw new Refusal(`${WHAT}: ${message.message} (${String(message.code)})`);
	}
	if (!answers.has(2) || !answers.has(3)) {
		const said = programWhy(stderr);
		throw new Refusal(
			`${WHAT}: codex app-server が答えずに終了しました${said ? `: ${said}` : "。"}`,
		);
	}
	const listed = reader.fields(answers.get(3), "permissionProfile/list");
	const profiles = reader.array(
		listed,
		"data",
		"permissionProfile/list",
		(one) => reader.fields(one, "permissionProfile/list.data"),
	);
	if (
		!profiles.some(
			(one) => one["id"] === WORKSPACE_PROFILE && one["allowed"] !== false,
		)
	)
		return undefined;
	const config = reader.fields(
		reader.fields(answers.get(2), "config/read")["config"],
		"config/read.config",
	);
	const own = config["sandbox_workspace_write"];
	if (own === undefined || own === null) return NOTHING_MORE;
	const at = "sandbox_workspace_write";
	const set = reader.fields(own, at);
	return {
		roots: reader.array(set, "writable_roots", at, (root, path) => {
			if (typeof root === "string") return root;
			return reader.fail(path, "a folder");
		}),
		network: set["network_access"] === true,
		withoutSlashTmp: set["exclude_slash_tmp"] === true,
		withoutTmpdir: set["exclude_tmpdir_env_var"] === true,
	};
}
