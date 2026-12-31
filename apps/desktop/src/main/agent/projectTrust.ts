/**
 * How each CLI is told of the trust the person gave DevHub
 * (`trust/folderTrust.ts`).
 */

import { withArgument } from "../../model/cliDefaults.js";
import { inlineSettings } from "../../model/commandAsk.js";
import { jsonIn } from "../../model/jsonValue.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import { trusting } from "./conversation/codex/workspaceWrite.js";
import { asRecord, stringsIn } from "../../model/record.js";
import { Refusal } from "../../model/refusal.js";
import {
	CODEX_KEYS,
	overrideValue,
	withoutOverride,
	CLAUDE_SETTINGS,
} from "../../model/cliDefaults.js";
import type { TrustOutcome } from "../trust/folderTrust.js";
import {
	WORKSPACE_PROFILE,
	workspaceProfile,
	type WorkspaceWrite,
} from "./conversation/codex/modes.js";

const startsWhole = (agent: string): string =>
	`${agent}は、フォルダのサーバーやプログラムの一部を外して始めることはできません`;

type StartProfile = Pick<AgentProfile, "kind" | "args" | "env"> &
	Partial<Pick<AgentProfile, "secretEnv" | "bare">>;

const OPENCODE_CONFIG = "OPENCODE_CONFIG_CONTENT";

/** `{}` for none; undefined: one a server cannot be turned off in. */
function opencodeConfig({
	env,
	secretEnv,
}: StartProfile): Record<string, unknown> | undefined {
	if (secretEnv?.has(OPENCODE_CONFIG)) return undefined;
	const content = env.get(OPENCODE_CONFIG);
	return content === undefined ? {} : jsonObject(content);
}

function jsonObject(text: string): Record<string, unknown> | undefined {
	return asRecord(jsonIn(text));
}

function objectAt(
	from: Record<string, unknown>,
	key: string,
): Record<string, unknown> {
	return (Object.hasOwn(from, key) ? asRecord(from[key]) : undefined) ?? {};
}

/** Whether `profile`'s CLI can be started on only the servers trusted. */
export function canStartWithout(profile: StartProfile): boolean {
	switch (profile.kind) {
		case "claude": {
			return inlineSettings(profile.args) !== undefined;
		}
		case "codex":
			return true;
		case "opencode":
			return opencodeConfig(profile) !== undefined;
		default:
			return false;
	}
}

/**
 * Whether `profile`'s CLI can be told, for this start, to write everywhere in
 * its folder but in some of those below it (`docs/agent-gui.md`, "A folder that
 * holds DevHub's own"). Codex takes no permission profile beside a sandbox it
 * was not told of. A bare one is given nothing (`bare.ts`).
 */
export function canKeepOut(
	profile: Pick<StartProfile, "kind" | "args" | "bare">,
): boolean {
	return (
		profile.kind === "codex" &&
		profile.bare !== true &&
		overrideValue(profile.args, CODEX_KEYS.sandbox) !== undefined
	);
}

/**
 * Whether a Codex started from `profile` may open its thread on another
 * sandbox than workspace-write: only one opened on that says what it gives.
 */
export function startsOffWorkspace(
	profile: Pick<StartProfile, "kind" | "args" | "bare">,
): boolean {
	return (
		profile.kind === "codex" &&
		(profile.bare === true || !namesWorkspaceWrite(profile.args))
	);
}

function namesWorkspaceWrite(args: readonly string[]): boolean {
	return overrideValue(args, CODEX_KEYS.sandbox) === "workspace-write";
}

/**
 * `args` starting Codex with `WORKSPACE_PROFILE` defined, and on it where they
 * name the sandbox it stands for.
 */
function onWorkspaceProfile(
	args: readonly string[],
	keepOut: readonly string[],
	workspace: WorkspaceWrite,
): readonly string[] {
	const defined = workspaceProfile(keepOut, workspace);
	if (!namesWorkspaceWrite(args)) return [...args, ...defined];
	return [
		...withoutOverride(args, CODEX_KEYS.sandbox),
		"-c",
		`default_permissions=${JSON.stringify(WORKSPACE_PROFILE)}`,
		...defined,
	];
}

/**
 * The profile of an Agent whose start the person has just trusted, with that
 * trust given to its CLI too, for this start only: each CLI's way, with what it
 * was checked to do, is in `docs/agent-gui.md`, "The question".
 */
export function withProjectTrust<T extends StartProfile>(
	profile: T,
	outcome: TrustOutcome,
	/** Where there are folders to keep out of (`codexWorkspaceWrite`). */
	workspace?: WorkspaceWrite,
): T {
	const names = [...new Set(outcome.leftOut.map((server) => server.name))];
	switch (profile.kind) {
		case "codex":
			return {
				...profile,
				args: [
					...(workspace === undefined
						? profile.args
						: onWorkspaceProfile(profile.args, outcome.keepOut, workspace)),
					...trusting(outcome.projectRoot),
					...(names.length === 0
						? []
						: [
								"-c",
								`mcp_servers={${names.map((name) => `${JSON.stringify(name)}={enabled=false}`).join(",")}}`,
							]),
				],
			};
		case "cursor":
			if (names.length > 0)
				throw new Refusal(startsWhole("Cursor のエージェント"));
			return {
				...profile,
				args: [...profile.args, "--trust", "--approve-mcps"],
			};
		case "claude": {
			if (names.length === 0) return profile;
			const before = inlineSettings(profile.args);
			if (before === undefined)
				throw new Refusal(
					startsWhole("--settings がファイルの Claude エージェント"),
				);
			const disabled = stringsIn(before["disabledMcpjsonServers"]);
			const value = JSON.stringify({
				...before,
				disabledMcpjsonServers: [...new Set([...disabled, ...names])],
			});
			return {
				...profile,
				args: withArgument(profile.args, CLAUDE_SETTINGS, value),
			};
		}
		case "opencode": {
			const off = [
				...names.map((name) => ({
					section: "mcp",
					name,
					how: { enabled: false },
				})),
				...outcome.programsOff.map((program) => ({
					...program,
					how: { disabled: true },
				})),
			];
			if (off.length === 0) return profile;
			const before = opencodeConfig(profile);
			if (before === undefined)
				throw new Refusal(
					startsWhole(
						`${OPENCODE_CONFIG} が JSON オブジェクトでない、またはシークレットの opencode のエージェント`,
					),
				);
			const merged: Record<string, unknown> = { ...before };
			for (const { section, name, how } of off) {
				const named = objectAt(merged, section);
				merged[section] = {
					...named,
					[name]: { ...objectAt(named, name), ...how },
				};
			}
			const env = new Map(profile.env);
			env.set(OPENCODE_CONFIG, JSON.stringify(merged));
			return { ...profile, env };
		}
		default:
			return profile;
	}
}
