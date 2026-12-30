/**
 * What Codex may do without asking, as the choices of the mode picker, and
 * which of them a thread's approval policy and sandbox are.
 */

import { stringsIn } from "../../../../model/record.js";
import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import type { SandboxPolicy } from "./protocol/v2/SandboxPolicy.js";
import type { TurnStartParams } from "./protocol/v2/TurnStartParams.js";
import { CODEX_MODES } from "../../../../model/cliDefaults.js";

/**
 * The permission profile DevHub gives a Codex it starts (`withProjectTrust`):
 * `docs/agent-gui.md` says when, and what is in it.
 */
export const WORKSPACE_PROFILE = "devhub";

/** What the person's `[sandbox_workspace_write]` gives a workspace-write sandbox beside the folder. */
export type WorkspaceWrite = Readonly<
	Omit<Extract<SandboxPolicy, { type: "workspaceWrite" }>, "type">
>;

export const NOTHING_MORE: WorkspaceWrite = {
	writableRoots: [],
	networkAccess: false,
	excludeSlashTmp: false,
	excludeTmpdirEnvVar: false,
};

/** `-c` defining `WORKSPACE_PROFILE`. */
export function workspaceProfile(
	keepOut: readonly string[],
	workspace: WorkspaceWrite,
): readonly string[] {
	const table = (entries: readonly (readonly [string, string])[]) =>
		`{${entries.map(([key, value]) => `${JSON.stringify(key)}=${value}`).join(",")}}`;
	const filesystem = [
		...(workspace.excludeSlashTmp ? [":slash_tmp"] : []),
		...(workspace.excludeTmpdirEnvVar ? [":tmpdir"] : []),
		...keepOut,
	].map((path) => [path, '"read"'] as const);

	return [
		"-c",
		`permissions.${WORKSPACE_PROFILE}=${table([
			["extends", '":workspace"'],
			...(workspace.writableRoots.length === 0
				? []
				: [
						[
							"workspace_roots",
							table(workspace.writableRoots.map((root) => [root, "true"])),
						] as const,
					]),
			...(workspace.networkAccess
				? [["network", table([["enabled", "true"]])] as const]
				: []),
			...(filesystem.length === 0
				? []
				: [["filesystem", table(filesystem)] as const]),
		])}`,
	];
}

type CodexMode = Pick<(typeof CODEX_MODES)[number], "id" | "label"> & {
	readonly [K in
		| "approvalPolicy"
		| "approvalsReviewer"
		| "sandboxPolicy"]: NonNullable<TurnStartParams[K]>;
};

export function withWorkspace(
	policy: SandboxPolicy,
	workspace: WorkspaceWrite,
): SandboxPolicy {
	if (policy.type !== "workspaceWrite") return policy;
	return { type: "workspaceWrite", ...workspace };
}

const SANDBOX_POLICIES: Readonly<
	Record<(typeof CODEX_MODES)[number]["sandbox"], SandboxPolicy>
> = {
	"read-only": { type: "readOnly", networkAccess: false },
	"workspace-write": {
		type: "workspaceWrite",
		...NOTHING_MORE,
	},
	"danger-full-access": { type: "dangerFullAccess" },
};

/** Undefined: the person. */
export const reviewerOf = (mode: string | undefined) =>
	mode === "auto" ? ("auto_review" as const) : undefined;

export const MODE_TURNS: readonly CodexMode[] = CODEX_MODES.map((mode) => ({
	id: mode.id,
	label: mode.label,
	approvalPolicy: mode.approvalPolicy,
	approvalsReviewer: reviewerOf(mode.id) ?? "user",
	sandboxPolicy: SANDBOX_POLICIES[mode.sandbox],
}));

export function workspaceOf(sandbox: JsonValue): WorkspaceWrite | undefined {
	if (!isJsonObject(sandbox) || sandbox.type !== "workspaceWrite")
		return undefined;
	return {
		writableRoots: [...stringsIn(sandbox.writableRoots)],
		networkAccess: sandbox.networkAccess === true,
		excludeSlashTmp: sandbox.excludeSlashTmp === true,
		excludeTmpdirEnvVar: sandbox.excludeTmpdirEnvVar === true,
	};
}

/** The preset a thread's policy pair is, if it is one; a hand-written config may be none. */
export function modeOf(
	approvalPolicy: JsonValue,
	sandbox: JsonValue,
): string | undefined {
	const sandboxType = isJsonObject(sandbox) ? sandbox.type : undefined;
	return MODE_TURNS.find(
		(mode) =>
			mode.approvalPolicy === approvalPolicy &&
			mode.sandboxPolicy.type === sandboxType,
	)?.id;
}
