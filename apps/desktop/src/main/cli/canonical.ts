/**
 * The one canonical spelling of a path, on the machine the path is on.
 *
 * Every workspace root in the model is a `realpath`, so every path compared
 * against one has to be a `realpath` too — two spellings of one folder is how
 * a workspace gets opened twice, and how a file inside a workspace gets
 * decided to be outside it.
 *
 * **On the machine the path is on.** A host's `/srv/app/src` has a host's
 * symlinks in it, and resolving it here answers about this disk: either a
 * refusal about a path that is perfectly fine over there, or — worse — a
 * different folder that happens to exist here under the same name. So the
 * filesystem this reaches is a `Runtime` (`../runtime/runtime.ts`), which is
 * the one seam that means "this machine" or "that one" without any caller
 * having to ask which.
 */

import { posix } from "node:path";
import type { DeepestExisting, FileKind, Runtime } from "../runtime/runtime.js";
import { Refusal } from "../../model/refusal.js";
import { selfAndAncestors, wholePath } from "../../model/pathNames.js";

export interface ResolvedPath {
	/** Canonical as far as the filesystem goes; see below for what that means. */
	readonly path: string;
	readonly kind: FileKind;
}

/**
 * As much of a machine as canonicalising needs, so that a test can answer it
 * by hand. Every `Runtime` satisfies it by construction.
 */
export type CanonicalMachine = Pick<
	Runtime,
	"stat" | "realpath" | "linkAt" | "deepestExisting"
>;

/** How many links to nothing are followed one after another before they are a loop (Linux's own bound). */
export const MAX_LINKS = 40;

/**
 * Canonicalise a path that may not exist yet.
 *
 * `realpath` refuses a path with a missing component, and a path DevHub is
 * being asked to *create* is exactly that. So the deepest existing ancestor is
 * resolved — that is where the symlinks are — and the missing tail is appended
 * to it unchanged. A path that exists is a plain `realpath`, which is what
 * every workspace root in the model already is. A component that is a link to
 * nothing is where it points, which is where a file written through it would
 * be: it is followed as one that leads somewhere is.
 *
 * `posix` and not `path`: every path that reaches this is an absolute POSIX
 * path, on this Mac as much as on a host, and the platform-dependent spelling
 * was never the right one for the half that is not this machine.
 */
export async function canonicalise(
	machine: CanonicalMachine,
	path: string,
): Promise<ResolvedPath> {
	let asked = path;
	for (let links = 0; links <= MAX_LINKS; links += 1) {
		const chain = selfAndAncestors(asked);
		const found = await deepestExisting(machine, chain);
		if (found === undefined) {
			throw new Refusal(`cannot resolve ${path}`, `${path} が見つかりません。`);
		}
		const missing = chain
			.slice(0, found.index)
			.reverse()
			.map((child) => posix.basename(child));
		if ("link" in found) {
			// Not normalised: a `..` after a link in it is the machine's to take.
			const at = wholePath(posix.dirname(chain[found.index]!), found.link);
			asked = [at, ...missing].join("/");
			continue;
		}
		return {
			path: posix.join(found.path, ...missing),
			// What a symlink points at is what the caller is about to open.
			kind:
				found.index > 0 ? "absent" : found.isDirectory ? "directory" : "file",
		};
	}
	throw new Refusal(
		`cannot resolve ${path}: its links lead round to themselves`,
		`${path} のリンクをたどると元に戻るため、どのファイルか分かりません。`,
	);
}

/** The first of `chain` (`selfAndAncestors`) that is there (`Runtime.deepestExisting`), whichever way the machine is asked. */
export function deepestExisting(
	machine: CanonicalMachine,
	chain: readonly string[],
): Promise<DeepestExisting | undefined> {
	return machine.deepestExisting === undefined
		? deepestByStep(machine, chain)
		: machine.deepestExisting(chain);
}

/** `Runtime.deepestExisting` on a machine asked one thing at a time. */
async function deepestByStep(
	machine: CanonicalMachine,
	chain: readonly string[],
): Promise<DeepestExisting | undefined> {
	for (const [index, path] of chain.entries()) {
		if ((await machine.stat(path)) !== "absent") {
			const real = await machine.realpath(path);
			return {
				index,
				path: real,
				isDirectory: (await machine.stat(real)) === "directory",
			};
		}
		const link = await machine.linkAt(path);
		if (link !== undefined) return { index, link };
	}
	return undefined;
}
