/**
 * The host program on the place it runs (`docs/editor-extensions.md`, "Hosts
 * and the one RPC"): the app's own `out/extension-host/host.js` on this Mac,
 * and on an SSH host or in a container the same bytes written to
 * `~/<serverDataFolderName>/extension-host/<digest>/host.js`, as the `devhub`
 * command is delivered (`runtime/bundledTool.ts`): keyed by the build, so
 * two DevHubs of different builds on one host each find their own.
 *
 * The write goes through the place's `exec` alone — `sh`, the bytes on
 * stdin, a staging directory and a rename — so it is the same on a host
 * (`ssh`) and in a container (`docker exec`, CW2): no `kind` is asked.
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";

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
	/** The first 16 hex digits of `sha256`: its directory on a place. */
	readonly digest: string;
}

/** The app's host program, from its build directory (`out/extension-host`). */
export async function readHostScript(directory: string): Promise<HostScript> {
	const path = join(directory, "host.js");
	let bytes: Uint8Array;
	let packageJson: string;
	try {
		bytes = new Uint8Array(await readFile(path));
		packageJson = await readFile(join(directory, "package.json"), "utf8");
	} catch (failure: unknown) {
		throw new Error(
			`${path} or the package.json beside it is not there, so no extension host can start. It is ` +
				"produced by `pnpm --filter @devhub/desktop build` (the " +
				"build:extension-host step).",
			{ cause: failure },
		);
	}
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	return { path, bytes, packageJson, sha256, digest: sha256.slice(0, 16) };
}

/** The bundle is ~20 KB; the deadline is a slow link's, not the bytes'. */
const DELIVERY_TIMEOUT_MS = 60_000;

/**
 * Write `script` under `directory` (relative to the place's home, e.g.
 * `.devhub-server/extension-host`) unless it is there; resolves with
 * `host.js`'s path on the place.
 *
 * Presence is the check: the directory is the bytes' digest, and it gets
 * its name only by the rename that ends a whole write.
 */
export async function deliverHostScript(
	place: ToolchainRuntime,
	script: HostScript,
	directory: string,
): Promise<string> {
	const home = await place.home();
	const target = `${home}/${directory}/${script.digest}`;
	const program = `${target}/host.js`;
	if ((await place.stat(program)) === "file") return program;
	const written = await place.exec({
		argv: [
			"/bin/sh",
			"-c",
			[
				'target=$1; staging="$1.writing.$$"',
				'rm -rf -- "$staging" || exit 1',
				'mkdir -p -- "$staging" || exit 1',
				'cat > "$staging/host.js" || exit 1',
				'printf "%s" "$2" > "$staging/package.json" || exit 1',
				'rm -rf -- "$target" || exit 1',
				'exec mv -- "$staging" "$target"',
			].join("\n"),
			"deliver-extension-host",
			target,
			script.packageJson,
		],
		stdin: script.bytes,
		deadline: OperationDeadline.in(DELIVERY_TIMEOUT_MS),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 4096,
			stderrBytes: 4096,
			overflow: { kind: "truncate" },
		},
	});
	if (written.code !== 0) {
		const said = written.stderr.toString("utf8").trim();
		throw new Error(
			`DevHub could not write the extension host to ${target}${place.where}` +
				(said.length === 0
					? ` (sh exited ${String(written.code ?? written.signal)})`
					: `: ${said}`),
		);
	}
	return program;
}
