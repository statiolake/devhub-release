/**
 * The file kinds of extensions' manifests (`files`, `when`) on the wire
 * between main and a Workspace's machine host
 * (`docs/editor-extensions.md`, "As built (file kinds and `when`)").
 *
 * - Main tells the host which kinds to keep: `HostConfiguration.files` at its
 *   start, and `host/files/configure` when the extensions change.
 * - The host's tracker (`extensionHost/files/tracker.ts`) tells main the
 *   whole state, every kind it keeps, with `host/files`: after its first walk
 *   and after each batch of changes that moved a set. Level, not deltas, so
 *   one message lost or late is made good by the next.
 *
 * Pure, and free of `node:` imports, like `extensionHost.ts`.
 */

import type { ExtensionManifest, WhenManifest } from "./extensionManifest.js";

/** One kind to keep, from an enabled extension's manifest. */
export interface FileKindWire {
	readonly repository: string;
	readonly kind: string;
	readonly glob: readonly string[];
	readonly keys?: readonly string[];
}

/** The most paths `host/files` carries per kind; `count` is always whole. */
export const FILE_KIND_PATHS_SENT = 1000;

/** One kind's state: how many files match now, and (up to the cap) which. */
export interface FileKindState {
	readonly repository: string;
	readonly kind: string;
	readonly count: number;
	/** Relative to the Workspace's folder, `/`-separated, sorted; at most `FILE_KIND_PATHS_SENT`. */
	readonly paths: readonly string[];
}

/** `host/files`: every kind the host keeps. */
export interface HostFilesWire {
	readonly kinds: readonly FileKindState[];
}

/** `host/files/configure`: the kinds to keep from now on. */
export interface HostFilesConfigureWire {
	readonly kinds: readonly FileKindWire[];
}

/** The kinds the enabled extensions declare, as the host keeps them. */
export function fileKindsWire(
	extensions: readonly {
		readonly repository: string;
		readonly manifest: ExtensionManifest;
	}[],
): FileKindWire[] {
	return extensions.flatMap(({ repository, manifest }) =>
		Object.entries(manifest.files ?? {}).map(([kind, files]) => ({
			repository,
			kind,
			glob: [...files.glob],
			...(files.keys === undefined ? {} : { keys: [...files.keys] }),
		})),
	);
}

/**
 * What main knows of a Workspace's files: each kind's count, by
 * `<repository>` and kind. `undefined` (no report yet) is not known.
 */
export type WorkspaceFileFacts = ReadonlyMap<string, number>;

export function factKey(repository: string, kind: string): string {
	return `${repository}\u0000${kind}`;
}

export function factsOf(wire: HostFilesWire): WorkspaceFileFacts {
	return new Map(
		wire.kinds.map((one) => [factKey(one.repository, one.kind), one.count]),
	);
}

/**
 * Whether `when` holds for `repository` in a Workspace with `facts`. No
 * `when`: always. Facts not known yet (the host has not reported): not, so
 * the person sees nothing rather than a tab that comes and goes.
 */
export function whenHolds(
	repository: string,
	when: WhenManifest | undefined,
	facts: WorkspaceFileFacts | undefined,
): boolean {
	if (when === undefined) return true;
	return (facts?.get(factKey(repository, when.workspaceHas)) ?? 0) > 0;
}
