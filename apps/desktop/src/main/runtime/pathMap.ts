/**
 * Which path on the machine is which path in the container, and back
 * (`docs/container-workspaces.md`, "Path mapping").
 *
 * The one rule: **a path maps only if it maps back.**
 */

import type { ContainerMount } from "./dockerJson.js";
import { pathBelow } from "../../model/pathWithin.js";
import { joinPath, tidyPath, isAbsolutePath } from "../../model/pathNames.js";

/**
 * Both methods take an absolute path and answer an absolute path, or
 * `undefined` when the path is not on the other side.
 */
export interface PathMap {
	/** The mounts it was made from; `undefined` for the identity. */
	readonly mounts: readonly ContainerMount[] | undefined;
	/** Those of them that are a folder of the machine; `undefined` for the identity. */
	readonly binds: readonly ContainerMount[] | undefined;
	toToolchain(machinePath: string): string | undefined;
	toMachine(toolchainPath: string): string | undefined;
}

/**
 * A relative path is refused, as by a container's map, so that a caller tested
 * without a container cannot come to rely on one being let through.
 */
export const IDENTITY_PATH_MAP: PathMap = Object.freeze({
	mounts: undefined,
	binds: undefined,
	toToolchain: (path: string) => normalised(path),
	toMachine: (path: string) => normalised(path),
});

function normalised(path: string): string | undefined {
	if (!isAbsolutePath(path)) return undefined;
	return tidyPath(path);
}

export const isBind = (mount: ContainerMount): boolean => mount.type === "bind";

function joined(base: string, rest: string): string {
	return rest === "" ? base : joinPath(base, rest);
}

interface MountHolding {
	readonly mount: ContainerMount;
	readonly rest: string;
}

function deepest(
	mounts: readonly ContainerMount[],
	path: string,
	pick: (mount: ContainerMount) => string,
): MountHolding | undefined {
	let best: MountHolding | undefined;
	for (const mount of mounts) {
		const rest = pathBelow(path, pick(mount));
		if (rest === undefined) continue;
		// Strictly longer: of two mounts with the same side, the first in `docker
		// inspect`'s order wins.
		if (best === undefined || pick(mount).length > pick(best.mount).length) {
			best = { mount, rest };
		}
	}
	return best;
}

class MountPathMap implements PathMap {
	readonly mounts: readonly ContainerMount[];
	readonly binds: readonly ContainerMount[];

	constructor(mounts: readonly ContainerMount[]) {
		this.mounts = mounts;
		this.binds = mounts.filter(isBind);
	}

	toToolchain(machinePath: string): string | undefined {
		const path = normalised(machinePath);
		if (path === undefined) return undefined;
		const found = deepest(this.binds, path, (mount) => mount.source);
		if (found === undefined) return undefined;
		const mapped = joined(found.mount.destination, found.rest);
		return this.outOf(mapped) === path ? mapped : undefined;
	}

	toMachine(toolchainPath: string): string | undefined {
		const path = normalised(toolchainPath);
		if (path === undefined) return undefined;
		// The bind it went out through holds the answer, so the answer maps in.
		return this.outOf(path);
	}

	private outOf(path: string): string | undefined {
		const found = deepest(this.mounts, path, (mount) => mount.destination);
		if (found === undefined || !isBind(found.mount)) return undefined;
		return joined(found.mount.source, found.rest);
	}
}

/**
 * A mount whose `Source` or `Destination` is not absolute is refused by name,
 * rather than read as a prefix of nothing.
 */
export function pathMapFromMounts(mounts: readonly ContainerMount[]): PathMap {
	const clean = mounts.map((mount) => {
		const destination = normalised(mount.destination);
		const source = isBind(mount) ? normalised(mount.source) : mount.source;
		if (destination === undefined || source === undefined) {
			throw new Error(
				`a ${mount.type} mount of ${JSON.stringify(mount.source)} at ` +
					`${JSON.stringify(mount.destination)} is not between absolute paths`,
			);
		}
		return { type: mount.type, source, destination };
	});
	return new MountPathMap(clean);
}
