import { readFileSync } from "node:fs";
import { join } from "node:path";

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
