/**
 * Which path on the machine is which path in the container, and back.
 *
 * A Workspace's files are on its machine, and a container attached to it sees
 * them through bind mounts (`docs/container-workspaces.md`, "Path mapping").
 * The Editor's buffers are machine paths; a language server in the container
 * names the container's paths. This is the table between the two, made from
 * `docker inspect`'s `Mounts` and nothing else, so it is pure: no realpath, no
 * Docker Desktop prefix stripped. The caller (the container toolchain, CW2)
 * canonicalises each bind's `Source` through the machine runtime before it
 * builds the map, because a Workspace's root is canonical and Docker's
 * `Source` is the spelling the container was created with.
 *
 * The one rule: **a path maps only if it maps back.** A machine path is taken
 * in through the bind with the longest `Source` that contains it; a container
 * path is taken out through the mount with the longest `Destination` that
 * contains it. A mapping counts only when the other direction gives the
 * original path again, and that one check refuses both ways a mount can hide
 * another:
 *
 * - a machine file under an outer bind whose place in the container is covered
 *   by a deeper mount (`node_modules` as a volume): the container does not see
 *   the machine's file there;
 * - a container path inside a volume, a tmpfs, or anything that is not a bind:
 *   it is not on the machine at all.
 *
 * A path that maps nowhere is `undefined`, never a guess. The caller says so
 * (a container file, `container-workspaces.md`), it does not fall back to the
 * same string on the other side.
 *
 * Without a container the map is the identity (`IDENTITY_PATH_MAP`): the
 * machine is the toolchain, and every path is its own.
 */

import { posix } from "node:path";

/** One entry of `docker inspect`'s `Mounts`, as much of it as the map reads. */
export interface ContainerMount {
	/**
	 * Docker's `Type`: `bind` is a machine directory or file; anything else
	 * (`volume`, `tmpfs`, `image`, …) is the container's own and only hides
	 * what is beneath its destination.
	 */
	readonly type: string;
	/** Absolute, on the machine; read for a `bind` alone. */
	readonly source: string;
	/** Absolute, in the container. */
	readonly destination: string;
}

/**
 * The table between a Workspace's machine and its toolchain.
 *
 * Both methods take an absolute path and answer an absolute path, or
 * `undefined` when the path is not on the other side (above).
 */
export interface PathMap {
	/** The mounts it was made from; `undefined` for the identity. */
	readonly mounts: readonly ContainerMount[] | undefined;
	/** A machine path as the toolchain names it. */
	toToolchain(machinePath: string): string | undefined;
	/** A toolchain path as the machine names it. */
	toMachine(toolchainPath: string): string | undefined;
}

/**
 * The machine as its own toolchain: every absolute path is itself.
 *
 * A relative path is still refused, as it is by a container's map, so that a
 * caller tested without a container cannot come to rely on one being let
 * through.
 */
export const IDENTITY_PATH_MAP: PathMap = Object.freeze({
	mounts: undefined,
	toToolchain: (path: string) => normalised(path),
	toMachine: (path: string) => normalised(path),
});

/** An absolute path without `.`, `..`, doubled or trailing slashes; else `undefined`. */
function normalised(path: string): string | undefined {
	if (!path.startsWith("/")) return undefined;
	const clean = posix.normalize(path);
	return clean.length > 1 && clean.endsWith("/") ? clean.slice(0, -1) : clean;
}

/** `path` with `prefix` taken off, by whole components; `undefined` when it is not under it. */
function under(path: string, prefix: string): string | undefined {
	if (path === prefix) return "";
	if (prefix === "/") return path.slice(1);
	return path.startsWith(`${prefix}/`)
		? path.slice(prefix.length + 1)
		: undefined;
}

function joined(base: string, rest: string): string {
	if (rest === "") return base;
	return base === "/" ? `/${rest}` : `${base}/${rest}`;
}

/** The mount whose `pick`ed side holds `path` most deeply, and the rest of the path. */
function deepest(
	mounts: readonly ContainerMount[],
	path: string,
	pick: (mount: ContainerMount) => string,
): { readonly mount: ContainerMount; readonly rest: string } | undefined {
	let best: { mount: ContainerMount; rest: string } | undefined;
	for (const mount of mounts) {
		const rest = under(path, pick(mount));
		if (rest === undefined) continue;
		// Strictly longer: of two mounts with the same side, the first one in
		// `docker inspect`'s order wins, so the answer does not depend on luck.
		if (best === undefined || pick(mount).length > pick(best.mount).length) {
			best = { mount, rest };
		}
	}
	return best;
}

class MountPathMap implements PathMap {
	/** Every mount, by destination, for what the container sees. */
	readonly mounts: readonly ContainerMount[];
	/** The binds alone, for what the machine has. */
	private readonly binds: readonly ContainerMount[];

	constructor(mounts: readonly ContainerMount[]) {
		this.mounts = mounts;
		this.binds = mounts.filter((mount) => mount.type === "bind");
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
		// Out through the deepest mount is already the round trip's other half:
		// the bind it went through holds the answer, so the answer maps in. A
		// machine directory bound at two destinations maps out from both, and
		// in through the first (`deepest`).
		return this.outOf(path);
	}

	/** Through the deepest mount by destination, refusing a non-bind. */
	private outOf(path: string): string | undefined {
		const found = deepest(this.mounts, path, (mount) => mount.destination);
		if (found === undefined || found.mount.type !== "bind") return undefined;
		return joined(found.mount.source, found.rest);
	}
}

/**
 * The map a container's mounts make.
 *
 * Every `Source` and `Destination` must be absolute; a mount that is not is
 * refused here, by name, rather than read as a prefix of nothing.
 */
export function pathMapFromMounts(mounts: readonly ContainerMount[]): PathMap {
	const clean = mounts.map((mount) => {
		const destination = normalised(mount.destination);
		const source =
			mount.type === "bind" ? normalised(mount.source) : mount.source;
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

/**
 * `docker inspect`'s `Mounts` as `ContainerMount`s: the value of
 * `docker inspect --format '{{json .Mounts}}' <id>`, parsed.
 *
 * `null` is no mounts (Docker writes `null` for an empty list). Anything else
 * that is not a list of objects with a string `Type` and `Destination` is
 * refused, naming what was wrong: an answer DevHub does not understand is not
 * a container with no mounts.
 */
export function mountsFromInspect(value: unknown): ContainerMount[] {
	if (value === null) return [];
	if (!Array.isArray(value)) {
		throw new Error("docker inspect's Mounts is not a list");
	}
	return value.map((entry: unknown, index) => {
		if (typeof entry !== "object" || entry === null) {
			throw new Error(`docker inspect's Mounts[${index}] is not an object`);
		}
		const record = entry as Record<string, unknown>;
		const type = record["Type"];
		const source = record["Source"] ?? "";
		const destination = record["Destination"];
		if (
			typeof type !== "string" ||
			typeof source !== "string" ||
			typeof destination !== "string"
		) {
			throw new Error(
				`docker inspect's Mounts[${index}] has no Type, Source or Destination`,
			);
		}
		return { type, source, destination };
	});
}
