/**
 * An extension's files, delivered to a place that runs its parts: an SSH
 * host (its machine host, and its toolchain when no container is attached)
 * or a container (`docs/extensions.md`, "Packaging, versions,
 * updates"). They land in `~/.devhub-server/extensions/<sha256>/`, once per
 * place per sha256: the directory holding the manifest answers "delivered",
 * as `toolDelivery.ts`'s tools do. This Mac is not a place that needs it:
 * its parts run from `<userData>/extensions/…` itself.
 *
 * Only `Runtime`'s `home` and `exec` are used, so a machine's `Runtime` and
 * a container's `ToolchainRuntime` are delivered to alike. The bytes are
 * the asset as it was locked (its sha256 is the directory's name), sent to
 * the stdin of `tar` there; the archive was validated here
 * (`tgz.ts`) before it was ever locked.
 */

import { machineScript, whyFailed } from "../runtime/machineScript.js";
import { deliveredDirectory } from "../runtime/machineHome.js";
import { posix } from "node:path";
import { createHash } from "node:crypto";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { MANIFEST_FILE } from "../../model/extensions/manifest.js";
import { machineWhere } from "../../model/machineName.js";

/** What a place needs to be delivered to. */
export type DeliveryPlace = Pick<ToolchainRuntime, "names" | "home" | "exec">;

const UNPACK_TIMEOUT_MS = 120_000;
const OUTPUT = {
	stdoutBytes: 16 * 1024,
	stderrBytes: 16 * 1024,
	overflow: { kind: "truncate" },
} as const;

export interface Delivered {
	/** The extension's directory in that place. */
	readonly directory: string;
	/** False when the digest was already there. */
	readonly wrote: boolean;
}

/**
 * What is delivered by digest: an extension (`deliveredDirectory`,
 * `manifest.json`) or a language-server package
 * (`languageServers/deliver.ts`).
 */
export interface ArchiveKind {
	/** Under `$HOME`: the digest directories' parent. */
	readonly directory: string;
	/** A file every archive holds at its top, whose presence means delivered. */
	readonly sentinel: string;
	/** For a sentence: `the extension`, `the language server package x`. */
	readonly what: string;
}

const EXTENSION: ArchiveKind = {
	directory: deliveredDirectory("extensions"),
	sentinel: MANIFEST_FILE,
	what: "the extension",
};

/** In-flight and finished deliveries: one per place per directory and digest. */
const deliveries = new WeakMap<
	DeliveryPlace,
	Map<string, Promise<Delivered>>
>();

/**
 * Make sure `tgz` (whose sha256 is `sha256`) is at `place`. Idempotent;
 * concurrent callers share one delivery. A failure is not remembered: the
 * next call tries again.
 */
export function deliverExtension(
	place: DeliveryPlace,
	sha256: string,
	tgz: Uint8Array,
): Promise<Delivered> {
	return deliverArchive(place, EXTENSION, sha256, tgz);
}

/**
 * `deliverExtension` for any `ArchiveKind`: a gzipped tar unpacked at
 * `~/<kind.directory>/<sha256>/` through a staging directory.
 */
export function deliverArchive(
	place: DeliveryPlace,
	kind: ArchiveKind,
	sha256: string,
	tgz: Uint8Array,
): Promise<Delivered> {
	const actual = createHash("sha256").update(tgz).digest("hex");
	if (actual !== sha256) {
		return Promise.reject(
			new Error(
				`${kind.what} hashes to ${actual}, not ${sha256}: DevHub's copy is damaged`,
			),
		);
	}
	let byDigest = deliveries.get(place);
	if (byDigest === undefined) {
		byDigest = new Map();
		deliveries.set(place, byDigest);
	}
	const key = `${kind.directory}/${sha256}`;
	const known = byDigest.get(key);
	if (known !== undefined) return known;
	const made = deliver(place, kind, sha256, tgz);
	byDigest.set(key, made);
	made.catch(() => byDigest.delete(key));
	return made;
}

/**
 * The archive on stdin unpacked as `$1`, by way of `$2`, unless `$1` is
 * whole already; `$3` is the file a whole one has.
 */
const UNPACK_SCRIPT = [
	'if [ -f "$1/$3" ]; then echo present; exit 0; fi',
	'rm -rf -- "$2" "$1"',
	'mkdir -p -- "$2" || exit 1',
	'tar xzf - -C "$2" || exit 1',
	'[ -f "$2/$3" ] || { echo "no $3 in the archive" >&2; exit 1; }',
	'mv -- "$2" "$1" || exit 1',
	"echo wrote",
].join("\n");

async function deliver(
	place: DeliveryPlace,
	kind: ArchiveKind,
	sha256: string,
	tgz: Uint8Array,
): Promise<Delivered> {
	const home = await place.home();
	const root = posix.join(home, kind.directory);
	const directory = posix.join(root, sha256);
	const staging = `${directory}.unpacking`;
	// Asked first with no bytes: an archive already there is not sent again.
	const asked = await place.exec({
		argv: machineScript('[ -f "$1/$2" ] && echo present; exit 0', [
			directory,
			kind.sentinel,
		]),
		deadline: OperationDeadline.in(UNPACK_TIMEOUT_MS),
		cancel: new CancellationToken(),
		limits: OUTPUT,
	});
	if (asked.code === 0 && asked.stdout.toString("utf8").trim() === "present")
		return { directory, wrote: false };
	const result = await place.exec({
		argv: machineScript(UNPACK_SCRIPT, [directory, staging, kind.sentinel]),
		stdin: tgz,
		deadline: OperationDeadline.in(UNPACK_TIMEOUT_MS),
		cancel: new CancellationToken(),
		limits: OUTPUT,
	});
	if (result.code !== 0)
		throw new Error(
			`DevHub could not deliver ${kind.what} ${sha256.slice(0, 12)} into ` +
				`${directory}${machineWhere(place.names)}: ${whyFailed(result)}`,
		);
	return {
		directory,
		wrote: result.stdout.toString("utf8").trim() === "wrote",
	};
}
