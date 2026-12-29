/**
 * What the Codex of a profile would let a workspace-write turn do, asked of
 * that Codex: the profile DevHub starts it on in its place
 * (`WORKSPACE_PROFILE`, `modes.ts`) has to give the same. Its configuration
 * has several layers (the person's, the machine's, the project's, the command
 * line's), and only Codex says what they come to.
 */

import { Place } from "../../../../model/place.js";
import { Refusal } from "../../../../model/refusal.js";
import type { ProfileOnMachine } from "../sessionReading.js";
import { askAppServer, granted } from "./askAppServer.js";
import {
	NOTHING_MORE,
	WORKSPACE_PROFILE,
	workspaceProfile,
	type WorkspaceWrite,
} from "./modes.js";
import { Reader } from "./reader.js";

/**
 * It, in `folder`. `trusted`: the project the start tells Codex is trusted,
 * whose configuration counts then; before the person's answer, none. Asked
 * of a Codex of its own, whose answer is kept nowhere: it holds the whole
 * configuration, an MCP server's keys too, and what the Agent's own Codex
 * says is in its journal.
 */
export async function codexWorkspaceWrite(
	at: ProfileOnMachine,
	folder: string,
	trusted?: string,
): Promise<WorkspaceWrite> {
	const [config] = await askAppServer(at, {
		...ASKED,
		questions: [configRead(folder)],
		args: trusting(trusted),
	});
	return configured(granted(config!));
}

/** The same, of a Codex to be started on `WORKSPACE_PROFILE`; undefined: it has no permission profiles a turn can name (before 0.134). */
export async function codexProfileWorkspace(
	at: ProfileOnMachine,
	folder: string,
	trusted?: string,
): Promise<WorkspaceWrite | undefined> {
	const [config, listed] = await askAppServer(at, {
		...ASKED,
		profiles: true,
		questions: [
			configRead(folder),
			{ method: "permissionProfile/list", params: { cwd: folder } },
		],
		args: [...workspaceProfile([], NOTHING_MORE), ...trusting(trusted)],
	});
	// It does not know the request.
	if ("refusal" in listed!) return undefined;
	const reader = new Reader(undefined);
	const profiles = reader.array(
		reader.fields(listed!.result, Place.of("permissionProfile/list")),
		"data",
		Place.of("permissionProfile/list"),
		(one) => reader.fields(one, Place.of("permissionProfile/list.data")),
	);
	return profiles.some(
		(one) => one["id"] === WORKSPACE_PROFILE && one["allowed"] !== false,
	)
		? configured(granted(config!))
		: undefined;
}

const ASKED = {
	what: "Codex のサンドボックスの設定を読めませんでした",
	failure: Refusal,
	tooLong: "codex's configuration was longer than expected",
};

const configRead = (folder: string) => ({
	method: "config/read",
	params: { cwd: folder, includeLayers: false },
});

/** Codex's arguments that have it take `project` as trusted for this run. */
export const trusting = (project: string | undefined): readonly string[] =>
	project === undefined
		? []
		: ["-c", `projects={${JSON.stringify(project)}={trust_level="trusted"}}`];

function configured(result: unknown): WorkspaceWrite {
	const reader = new Reader(undefined);
	const config = reader.fields(
		reader.fields(result, Place.of("config/read"))["config"],
		Place.of("config/read.config"),
	);
	const own = config["sandbox_workspace_write"];
	if (own === undefined || own === null) return NOTHING_MORE;
	const at = Place.of("sandbox_workspace_write");
	const set = reader.fields(own, at);
	return {
		writableRoots: reader.array(set, "writable_roots", at, (root, path) => {
			if (typeof root === "string") return root;
			return reader.fail(path, "a folder");
		}),
		networkAccess: set["network_access"] === true,
		excludeSlashTmp: set["exclude_slash_tmp"] === true,
		excludeTmpdirEnvVar: set["exclude_tmpdir_env_var"] === true,
	};
}
