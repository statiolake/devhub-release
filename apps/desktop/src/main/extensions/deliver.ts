/**
 * An extension's files, and a language-server package's, delivered to the place
 * that runs them (`docs/extensions.md`, "Packaging, versions, updates"). An
 * extension's archive is not looked into there: it was validated (`tgz.ts`)
 * before it was locked.
 */

import { briefly } from "../runtime/briefly.js";
import { sha256Hex } from "../../model/sha256.js";
import { machineScript, whyFailed } from "../runtime/machineScript.js";
import { deliveredDirectory } from "../runtime/machineHome.js";
import {
	SAY_PRESENT,
	STAGED_FOLDER,
	saidPresent,
} from "../runtime/stagedFolder.js";
import { posix } from "node:path";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { MANIFEST_FILE } from "../../model/extensions/manifest.js";
import { machineWhere } from "../../model/machineName.js";
import { keptUnlessFailed } from "../../model/keptUnlessFailed.js";
import { succeeded } from "../../model/endedWords.js";

export type DeliveryPlace = Pick<ToolchainRuntime, "names" | "home" | "exec">;

const UNPACK_TIMEOUT_MS = 120_000;

export interface Delivered {
	readonly directory: string;
	/** False when the digest was already there. */
	readonly wrote: boolean;
}

/**
 * What is delivered by digest: an extension (`deliveredDirectory`,
 * `manifest.json`) or a language-server package
 * (`languageServers/packages.ts`, `python.ts`).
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

const deliveries = new WeakMap<
	DeliveryPlace,
	Map<string, Promise<Delivered>>
>();

export function deliverExtension(
	place: DeliveryPlace,
	sha256: string,
	tgz: Uint8Array,
): Promise<Delivered> {
	return deliverArchive(place, EXTENSION, sha256, tgz);
}

export function deliverArchive(
	place: DeliveryPlace,
	kind: ArchiveKind,
	sha256: string,
	tgz: Uint8Array,
): Promise<Delivered> {
	const actual = sha256Hex(tgz);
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
	return keptUnlessFailed(byDigest, `${kind.directory}/${sha256}`, () =>
		deliver(place, kind, sha256, tgz),
	);
}

/** The archive on stdin unpacked as `$1`, unless that is whole already; `$2` is the file a whole one has. */
const UNPACK_SCRIPT = [
	"directory=$1; sentinel=$2",
	`if [ -f "$directory/$sentinel" ]; then ${SAY_PRESENT}; exit 0; fi`,
	STAGED_FOLDER,
	'tar xzf - -C "$staging" || give_up',
	'[ -f "$staging/$sentinel" ] || give_up "no $sentinel in the archive"',
	'placed "$staging"',
	`if [ -n "$wrote" ]; then echo wrote; else ${SAY_PRESENT}; fi`,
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
	const asked = await place.exec({
		argv: machineScript(`[ -f "$1/$2" ] && ${SAY_PRESENT}; exit 0`, [
			directory,
			kind.sentinel,
		]),
		...briefly(UNPACK_TIMEOUT_MS),
	});
	if (saidPresent(asked)) return { directory, wrote: false };
	const result = await place.exec({
		argv: machineScript(UNPACK_SCRIPT, [directory, kind.sentinel]),
		stdin: tgz,
		...briefly(UNPACK_TIMEOUT_MS),
	});
	if (!succeeded(result))
		throw new Error(
			`DevHub could not deliver ${kind.what} ${sha256.slice(0, 12)} into ` +
				`${directory}${machineWhere(place.names)}: ${whyFailed(result)}`,
		);
	return {
		directory,
		wrote: result.stdout.toString("utf8").trim() === "wrote",
	};
}
