/**
 * An extension's files, delivered to a place that runs its parts: an SSH
 * host (its machine host, and its toolchain when no container is attached)
 * or a container (`docs/editor-extensions.md`, "Packaging, versions,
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

import { posix } from "node:path";
import { createHash } from "node:crypto";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { shellQuote } from "../runtime/quote.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";

/** What a place needs to be delivered to. */
export type DeliveryPlace = Pick<ToolchainRuntime, "where" | "home" | "exec">;

/** Under `$HOME`, as the other delivered things are (`serverDataFolderName`). */
export const EXTENSIONS_DIRECTORY = ".devhub-server/extensions";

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

/** In-flight and finished deliveries: one per place per digest. */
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
	const actual = createHash("sha256").update(tgz).digest("hex");
	if (actual !== sha256) {
		return Promise.reject(
			new Error(
				`the extension asset hashes to ${actual}, not ${sha256}: DevHub's copy is damaged`,
			),
		);
	}
	let byDigest = deliveries.get(place);
	if (byDigest === undefined) {
		byDigest = new Map();
		deliveries.set(place, byDigest);
	}
	const known = byDigest.get(sha256);
	if (known !== undefined) return known;
	const made = deliver(place, sha256, tgz);
	byDigest.set(sha256, made);
	made.catch(() => byDigest.delete(sha256));
	return made;
}

async function deliver(
	place: DeliveryPlace,
	sha256: string,
	tgz: Uint8Array,
): Promise<Delivered> {
	const home = await place.home();
	const root = posix.join(home, EXTENSIONS_DIRECTORY);
	const directory = posix.join(root, sha256);
	const staging = `${directory}.unpacking`;
	const script = [
		`if [ -f ${shellQuote(posix.join(directory, "manifest.json"))} ]; then echo present; exit 0; fi`,
		`rm -rf -- ${shellQuote(staging)} ${shellQuote(directory)}`,
		`mkdir -p -- ${shellQuote(staging)} || exit 1`,
		`tar xzf - -C ${shellQuote(staging)} || exit 1`,
		`[ -f ${shellQuote(posix.join(staging, "manifest.json"))} ] || { echo "no manifest.json in the asset" >&2; exit 1; }`,
		`mv -- ${shellQuote(staging)} ${shellQuote(directory)} || exit 1`,
		`echo wrote`,
	].join("\n");
	const result = await place.exec({
		argv: ["/bin/sh", "-c", script],
		stdin: tgz,
		deadline: OperationDeadline.in(UNPACK_TIMEOUT_MS),
		cancel: new CancellationToken(),
		limits: OUTPUT,
	});
	if (result.code !== 0) {
		const why = result.stderr.toString("utf8").trim().split("\n").pop() ?? "";
		throw new Error(
			`DevHub could not deliver the extension ${sha256.slice(0, 12)} into ` +
				`${directory}${place.where}: ${why || `exit ${String(result.code)}`}`,
		);
	}
	return {
		directory,
		wrote: result.stdout.toString("utf8").trim() === "wrote",
	};
}
