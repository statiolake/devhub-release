import { HOT_EXIT_DIRECTORY } from "../editorHost/hotExit.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../../model/sha256.js";

/** Files as an earlier DevHub wrote them, never edited: its README. */
export const WRITTEN = join(
	import.meta.dirname,
	"../../../test/fixtures/written",
);

/** A state file of an earlier DevHub: its own keys, never today's types. */
export type OldState = Record<string, unknown> & {
	workspaces: (Record<string, unknown> & {
		agents: Record<string, unknown>[];
	})[];
	navigation: Record<string, unknown>;
	sidebar: Record<string, unknown>;
	tmux: Record<string, unknown>;
};

/**
 * The state file a DevHub of version 16 wrote with nothing open, with
 * `populatedModel`'s Workspaces and Agent, or with every key it had: for a
 * test to change into the file of `version` it is about.
 */
export function oldState(
	of: "fresh" | "populated" | "whole",
	version = 16,
): OldState {
	const text = readFileSync(
		join(WRITTEN, `2026-12-22/state-${of}.json`),
		"utf8",
	);
	return { ...(JSON.parse(text) as OldState), schema_version: version };
}

/** Where a buffer's backup is kept: by its Workspace and its number (`hotExit.ts`). */
export function hotExitPlace(text: string): string {
	const { key, number } = JSON.parse(text.split("\n")[0] ?? "") as {
		key: string;
		number: number;
	};
	const folder = sha256Hex(key, 32);
	return join(HOT_EXIT_DIRECTORY, folder, `${String(number)}.backup`);
}
