/**
 * What Codex may do without asking, as the choices of the mode picker, and
 * which of them a thread's approval policy and sandbox are.
 */

import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import type { SandboxPolicy } from "./protocol/v2/SandboxPolicy.js";
import type { AskForApproval } from "./protocol/v2/AskForApproval.js";
import type { ApprovalsReviewer } from "./protocol/v2/ApprovalsReviewer.js";
import { CODEX_MODES } from "../../../../model/cliDefaults.js";

/**
 * The permission profile DevHub gives a Codex it starts (`withProjectTrust`):
 * Codex's own `:workspace`, but for DevHub's own folders in the one it works
 * in, which stay read-only. A sandbox policy cannot leave out a folder of a
 * writable one.
 */
export const WORKSPACE_PROFILE = "devhub";

/** What the person's `[sandbox_workspace_write]` gives a workspace-write sandbox beside the folder. */
export interface WorkspaceWrite {
	/** Folders it may write in too. */
	readonly roots: readonly string[];
	readonly network: boolean;
	/** Without `/tmp`, and without `$TMPDIR`. */
	readonly withoutSlashTmp: boolean;
	readonly withoutTmpdir: boolean;
}

/** `-c` defining it, with `keepOut` read-only and all `workspace` says. */
export function workspaceProfile(
	keepOut: readonly string[],
	workspace: WorkspaceWrite,
): readonly string[] {
	const table = (entries: readonly (readonly [string, string])[]) =>
		`{${entries.map(([key, value]) => `${JSON.stringify(key)}=${value}`).join(",")}}`;
	const filesystem = [
		...(workspace.withoutSlashTmp ? [":slash_tmp"] : []),
		...(workspace.withoutTmpdir ? [":tmpdir"] : []),
		...keepOut,
	].map((path) => [path, '"read"'] as const);

	return [
		"-c",
		`permissions.${WORKSPACE_PROFILE}=${table([
			["extends", '":workspace"'],
			...(workspace.roots.length === 0
				? []
				: [
						[
							"workspace_roots",
							table(workspace.roots.map((root) => [root, "true"])),
						] as const,
					]),
			...(workspace.network
				? [["network", table([["enabled", "true"]])] as const]
				: []),
			...(filesystem.length === 0
				? []
				: [["filesystem", table(filesystem)] as const]),
		])}`,
	];
}

interface CodexMode {
	readonly id: string;
	readonly label: string;
	readonly approvalPolicy: AskForApproval;
	readonly approvalsReviewer: ApprovalsReviewer;
	readonly sandboxPolicy: SandboxPolicy;
}

/** The sandbox policy of each of Codex's sandbox modes, as `turn/start` takes it. */
const SANDBOX_POLICIES: Readonly<
	Record<(typeof CODEX_MODES)[number]["sandbox"], SandboxPolicy>
> = {
	"read-only": { type: "readOnly", networkAccess: false },
	"workspace-write": {
		type: "workspaceWrite",
		writableRoots: [],
		networkAccess: false,
		excludeTmpdirEnvVar: false,
		excludeSlashTmp: false,
	},
	"danger-full-access": { type: "dangerFullAccess" },
};

/** `CODEX_MODES`, as `turn/start` sets them: Auto's approvals go to the reviewer. */
export const MODE_TURNS: readonly CodexMode[] = CODEX_MODES.map((mode) => ({
	id: mode.id,
	label: mode.label,
	approvalPolicy: mode.approvalPolicy,
	approvalsReviewer: mode.id === "auto" ? "auto_review" : "user",
	sandboxPolicy: SANDBOX_POLICIES[mode.sandbox],
}));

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
