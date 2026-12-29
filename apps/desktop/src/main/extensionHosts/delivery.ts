/**
 * The host program on the place it runs (`docs/extensions.md`, "Hosts
 * and the one RPC"): the app's own `out/extension-host/host.js` on this Mac,
 * and on an SSH host or in a container the same bytes written to
 * `~/.devhub-server/extension-host/<digest>/host.js`, as the `devhub`
 * command is delivered (`runtime/bundledTool.ts`): keyed by the build, so
 * two DevHubs of different builds on one host each find their own.
 *
 * The write goes through the place's `exec` alone — `sh`, the bytes on
 * stdin, a staging directory and a rename (`runtime/stagedFolder.ts`) — so it is the same on a host
 * (`ssh`) and in a container (`docker exec`): no `kind` is asked.
 */

import { buildStep } from "../runtime/appPrograms.js";
import { PROBE_LIMITS } from "../runtime/remoteScript.js";
import { sha256Hex } from "../../model/sha256.js";
import { machineScript, whyFailed } from "../runtime/machineScript.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { OperationDeadline } from "../terminal/command.js";
import {
	SAY_PRESENT,
	STAGED_FOLDER,
	saidPresent,
} from "../runtime/stagedFolder.js";
import { CancellationToken } from "../terminal/ports.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { machineWhere } from "../../model/machineName.js";

/** The bundle, read once from the app. */
export interface HostScript {
	/** Where it is on this Mac. */
	readonly path: string;
	readonly bytes: Uint8Array;
	/**
	 * The `package.json` the build put beside it, which goes beside it on a
	 * place too (`build-extension-host.mjs` says why).
	 */
	readonly packageJson: string;
	/** Its sha256 (hex): the build a host says it is (`HostIdentity.digest`). */
	readonly sha256: string;
	/** Its directory on a place (`hostScriptDigest`). */
	readonly digest: string;
}

/** A host's script as its directory on a place names it, and as it is called where its hash is said. */
export const hostScriptDigest = (sha256: string): string => sha256.slice(0, 16);

/** The host program in its build directory. */
export const hostProgram = (directory: string): string =>
	join(directory, "host.js");

/** The app's host program, from its build directory (`out/extension-host`). */
export async function readHostScript(directory: string): Promise<HostScript> {
	const path = hostProgram(directory);
	let bytes: Uint8Array;
	let packageJson: string;
	try {
		bytes = new Uint8Array(await readFile(path));
		packageJson = await readFile(join(directory, "package.json"), "utf8");
	} catch (failure: unknown) {
		throw new Error(
			`${path} or the package.json beside it is not there, so no extension host can start. It is ` +
				`produced by ${buildStep("build:extension-host")}.`,
			{ cause: failure },
		);
	}
	const sha256 = sha256Hex(bytes);
	return { path, bytes, packageJson, sha256, digest: hostScriptDigest(sha256) };
}

/** The bundle is ~20 KB; the deadline is a slow link's, not the bytes'. */
const DELIVERY_TIMEOUT_MS = 60_000;

/** `there`: whether the host of `$bytes` bytes is in `$directory`; said when it is, and the script is over. */
const THERE = [
	'there() { [ -f "$directory/package.json" ] && [ -f "$directory/host.js" ] && [ "$(($(wc -c < "$directory/host.js")))" -eq "$bytes" ]; }',
	`if there; then ${SAY_PRESENT}; exit 0; fi`,
].join("\n");

/**
 * Write `script` under `directory` (relative to the place's home, e.g.
 * `.devhub-server/extension-host`) unless it is there; resolves with
 * `host.js`'s path on the place.
 *
 * The directory is the bytes' digest, and gets its name only by the rename
 * that ends a whole write. One whose `host.js` is not of their length is not
 * one: it is written again.
 */
export async function deliverHostScript(
	place: ToolchainRuntime,
	script: HostScript,
	directory: string,
): Promise<string> {
	const home = await place.home();
	const target = `${home}/${directory}/${script.digest}`;
	const program = `${target}/host.js`;
	const size = String(script.bytes.byteLength);
	const run = (
		name: string,
		lines: readonly string[],
		stdin: Uint8Array | undefined,
	) =>
		place.exec({
			argv: machineScript(
				["directory=$1; bytes=$2; package=$3", THERE, ...lines].join("\n"),
				[target, size, script.packageJson],
				name,
			),
			...(stdin === undefined ? {} : { stdin }),
			deadline: OperationDeadline.in(DELIVERY_TIMEOUT_MS),
			cancel: new CancellationToken(),
			limits: PROBE_LIMITS,
		});
	// Asked first with no bytes: what is there is not sent again.
	const asked = await run("find-extension-host", ["exit 0"], undefined);
	if (saidPresent(asked)) return program;
	const written = await run(
		"deliver-extension-host",
		[
			STAGED_FOLDER,
			'whole "$staging/host.js" "$bytes"',
			'printf "%s" "$package" > "$staging/package.json" || give_up',
			// Another DevHub's came first: it is the same, and may be in use.
			'there && { rm -rf -- "$staging"; exit 0; }',
			'placed "$staging"',
		],
		script.bytes,
	);
	if (written.code !== 0) {
		throw new Error(
			`DevHub could not write the extension host to ${target}${machineWhere(place.names)}: ${whyFailed(written)}`,
		);
	}
	return program;
}
