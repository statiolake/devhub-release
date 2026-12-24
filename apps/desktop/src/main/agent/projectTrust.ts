/**
 * What a CLI is told of the trust the person gave DevHub (`trust/folderTrust.ts`):
 * each keeps a trust of its own, and each turns a project's MCP server off for
 * one start in its own way.
 */

import { asRecord } from "../../model/record.js";
import { Refusal } from "../../model/refusal.js";
import { overrideValue, withoutOverride } from "../../model/cliDefaults.js";
import type { TrustOutcome } from "../trust/folderTrust.js";
import {
	WORKSPACE_PROFILE,
	workspaceProfile,
	type WorkspaceWrite,
} from "./conversation/codex/modes.js";

/** Codex's setting of its sandbox. */
const SANDBOX_MODE = "sandbox_mode";

/** The profile shape the start's arguments are made from. */
interface StartProfile {
	readonly kind: string;
	readonly args: readonly string[];
	readonly env: ReadonlyMap<string, string>;
	readonly secretEnv?: ReadonlyMap<string, string>;
	readonly bare?: boolean;
}

const OPENCODE_CONFIG = "OPENCODE_CONFIG_CONTENT";

/**
 * The configuration opencode is given in its environment, an empty one for
 * none; undefined: one a server cannot be turned off in, for it is no JSON
 * object, or a secret, which takes the place of what DevHub sets.
 */
function opencodeConfig({
	env,
	secretEnv,
}: StartProfile): Record<string, unknown> | undefined {
	if (secretEnv?.has(OPENCODE_CONFIG)) return undefined;
	const content = env.get(OPENCODE_CONFIG);
	return content === undefined ? {} : jsonObject(content);
}

/** Claude's `--settings` value in `args`, and where, if it has one. */
function claudeSettings(
	args: readonly string[],
):
	| { readonly at: number; readonly inline: boolean; readonly value: string }
	| undefined {
	for (let at = args.length - 1; at >= 0; at -= 1) {
		const word = args[at]!;
		if (word === "--settings" && at + 1 < args.length)
			return { at, inline: false, value: args[at + 1]! };
		if (word.startsWith("--settings="))
			return { at, inline: true, value: word.slice("--settings=".length) };
	}
	return undefined;
}

function jsonObject(text: string): Record<string, unknown> | undefined {
	try {
		const parsed = JSON.parse(text) as unknown;
		return asRecord(parsed);
	} catch {
		return undefined;
	}
}

/** The object `key` of `from` is, an empty one for anything else. */
function objectAt(
	from: Record<string, unknown>,
	key: string,
): Record<string, unknown> {
	const at = Object.hasOwn(from, key) ? from[key] : undefined;
	return typeof at === "object" && at !== null
		? (at as Record<string, unknown>)
		: {};
}

/**
 * Whether `profile`'s CLI can be started on only the servers trusted
 * (`withProjectTrust` says how): Claude, unless its arguments already name
 * a settings file (Claude keeps only the last `--settings`, and a file is not
 * DevHub's to rewrite); Codex; opencode, unless its environment already
 * carries an `OPENCODE_CONFIG_CONTENT` that is not a JSON object, or is a
 * secret. Cursor
 * cannot: it approves a project's servers all at once or not at all.
 */
export function canStartWithout(profile: StartProfile): boolean {
	switch (profile.kind) {
		case "claude": {
			const settings = claudeSettings(profile.args);
			return settings === undefined || jsonObject(settings.value) !== undefined;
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
 * its folder but in some of those below it: Codex by a permission profile
 * (`codex/modes.ts`), where its arguments name a `sandbox_mode` (Codex takes
 * no profiles beside a sandbox it was not told of). No other can: Claude's
 * deny rules do not bind a command it runs outside its sandbox, and the
 * others have none. A bare one is given nothing (`bare.ts`).
 */
export function canKeepOut(
	profile: Pick<StartProfile, "kind" | "args" | "bare">,
): boolean {
	return (
		profile.kind === "codex" &&
		profile.bare !== true &&
		overrideValue(profile.args, SANDBOX_MODE) !== undefined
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
		(profile.bare === true ||
			overrideValue(profile.args, SANDBOX_MODE) !== "workspace-write")
	);
}

/**
 * `args` starting Codex with `WORKSPACE_PROFILE`, `keepOut` read-only in it,
 * and on it from the first where they name the sandbox it stands for: Codex
 * takes a turn of its own (a goal's) before DevHub starts one.
 */
function onWorkspaceProfile(
	args: readonly string[],
	keepOut: readonly string[],
	workspace: WorkspaceWrite,
): readonly string[] {
	const defined = workspaceProfile(keepOut, workspace);
	if (overrideValue(args, SANDBOX_MODE) !== "workspace-write")
		return [...args, ...defined];
	return [
		...withoutOverride(args, SANDBOX_MODE),
		"-c",
		`default_permissions=${JSON.stringify(WORKSPACE_PROFILE)}`,
		...defined,
	];
}

/**
 * The profile of an Agent whose start the person has just trusted, with that
 * trust given to the CLI too:
 *
 * - DevHub's answer is the person's one answer, so a CLI that asks for its
 *   own before loading a project's configuration is told it: Codex's project
 *   is marked trusted for this run (`-c projects={…}`, keyed by the
 *   repository's top, as Codex keys it; one inline table, because `-c`
 *   splits a dotted key at every `.`), Cursor gets `--trust --approve-mcps`
 *   (only ever with every server trusted).
 * - The servers left out are turned off for this start only, the way each
 *   CLI documents (each checked on the CLI): Claude
 *   `--settings {"disabledMcpjsonServers":[…]}`, merged into a `--settings`
 *   object the profile already passes (`--strict-mcp-config` is not used: it
 *   drops the person's own user and local servers too); Codex
 *   `-c mcp_servers={"<name>"={enabled=false}}`; opencode
 *   `OPENCODE_CONFIG_CONTENT={"mcp":{"<name>":{"enabled":false}}}`, merged
 *   into one the profile already sets; and there the formatters and language
 *   servers of a folder above that is not trusted, `{"disabled":true}` each.
 */
export function withProjectTrust<T extends StartProfile>(
	profile: T,
	outcome: TrustOutcome,
	/** What Codex's sandbox gives (`codexWorkspaceWrite`), where there are folders to keep out of. */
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
					"-c",
					`projects={${JSON.stringify(outcome.projectRoot)}={trust_level="trusted"}}`,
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
				throw new Refusal(
					"Cursor のエージェントは、サーバーの一部を外して始めることはできません",
				);
			return {
				...profile,
				args: [...profile.args, "--trust", "--approve-mcps"],
			};
		case "claude": {
			if (names.length === 0) return profile;
			const settings = claudeSettings(profile.args);
			const before = settings === undefined ? {} : jsonObject(settings.value);
			if (before === undefined)
				throw new Refusal(
					"--settings がファイルの Claude エージェントは、サーバーの一部を外して始めることはできません",
				);
			const disabled = Array.isArray(before["disabledMcpjsonServers"])
				? (before["disabledMcpjsonServers"] as unknown[]).filter(
						(name): name is string => typeof name === "string",
					)
				: [];
			const value = JSON.stringify({
				...before,
				disabledMcpjsonServers: [...new Set([...disabled, ...names])],
			});
			const args = [...profile.args];
			if (settings === undefined) args.push("--settings", value);
			else if (settings.inline) args[settings.at] = `--settings=${value}`;
			else args[settings.at + 1] = value;
			return { ...profile, args };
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
					"OPENCODE_CONFIG_CONTENT が JSON オブジェクトでない、またはシークレットの opencode のエージェントは、サーバーやプログラムの一部を外して始めることはできません",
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
