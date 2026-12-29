/**
 * Which of a mason-registry package's builds a place runs: the place's OS,
 * architecture and C library, asked of the place itself (`uname` and Node's
 * `HOST_LIBC_PROBE`, over `exec`, so this Mac, an SSH host and a container
 * are asked alike), matched the way mason.nvim matches them
 * (`mason-core/platform.lua`, `installer/compiler/util.lua`):
 *
 * - A target is `os[_arch[_env]]`: `linux_x64_gnu`, `darwin_arm64`, `unix`.
 *   The OS must hold (`unix` holds on Linux and macOS), the architecture,
 *   when named, must be the place's, and the environment, when named, must
 *   be its C library (`gnu` glibc, `musl` musl; anything else never holds).
 * - Of a list of candidates the **first** whose target (or any of its
 *   targets) holds is taken, in the registry's order: ruff lists
 *   `linux_x64` before `linux_x64_musl`, and a musl host gets the first.
 */

import { PROBE_LIMITS } from "../runtime/remoteScript.js";
import { joined } from "../../model/japaneseSpacing.js";
import { machineScript, whyFailed } from "../runtime/machineScript.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	HOST_LIBC_PROBE,
	hostLibc,
	type HostLibc,
} from "../runtime/nodeBuild.js";
import { architectureName } from "../runtime/remoteShellRuntime.js";
import { type ToolchainRuntime } from "../runtime/runtime.js";
import { machinePrefix } from "../../model/machineName.js";
import { Refusal } from "../../model/refusal.js";

/** A place, as a package's targets are matched against it. */
export interface PlaceTarget {
	/** `linux`, `darwin`, or what `uname -s` said, in lower case. */
	readonly os: string;
	/** `x64`, `arm64`, or what `uname -m` said. */
	readonly arch: string;
	/** Linux only: `gnu`, `musl`, or `undefined` when the probe could not tell. */
	readonly libc: "gnu" | "musl" | undefined;
	/** What the probe said, for a sentence about it. */
	readonly libcSaid?: string;
	/** The C library's version when the probe said it (glibc `[2, 31]`, musl `[1, 2, 5]`): pip's platform tags. */
	readonly libcVersion?: readonly number[];
}

/** The most specific name of a place: `linux_x64_gnu`, `darwin_arm64`. */
export function placeTargetName(place: PlaceTarget): string {
	const base = `${place.os}_${place.arch}`;
	return place.libc === undefined ? base : `${base}_${place.libc}`;
}

/** Whether a mason target (`linux_x64_gnu`, `unix`, `darwin`) holds for `place`. */
export function targetHolds(target: string, place: PlaceTarget): boolean {
	const [os = "", arch, env] = target.split("_");
	const osHolds =
		os === place.os ||
		(os === "unix" && (place.os === "linux" || place.os === "darwin")) ||
		(os === "mac" && place.os === "darwin");
	if (!osHolds) return false;
	if (arch !== undefined && arch !== place.arch) return false;
	if (env !== undefined && env !== place.libc) return false;
	return true;
}

/** A registry candidate: an asset, a download, with its `target`. */
export interface Targeted {
	readonly target?: string | readonly string[];
}

export function anyHolds(
	targets: readonly string[],
	place: PlaceTarget,
): boolean {
	return targets.some((one) => targetHolds(one, place));
}

/**
 * The first candidate whose target holds (mason's `coalesce_by_target`), or
 * `undefined`. A single candidate that is not a list is taken as it is,
 * as mason takes it.
 */
export function coalesceByTarget<T extends Targeted>(
	candidates: T | readonly T[],
	place: PlaceTarget,
): T | undefined {
	if (!Array.isArray(candidates)) return candidates as T;
	return (candidates as readonly T[]).find((candidate) => {
		const target = candidate.target;
		if (target === undefined) return false;
		return anyHolds(typeof target === "string" ? [target] : target, place);
	});
}

/** Every target a list of candidates names, for a sentence. */
export function candidateTargets(
	candidates: Targeted | readonly Targeted[],
): string[] {
	const list: readonly Targeted[] = Array.isArray(candidates)
		? candidates
		: [candidates as Targeted];
	return list.flatMap((one) =>
		one.target === undefined
			? []
			: typeof one.target === "string"
				? [one.target]
				: [...one.target],
	);
}

/** Read what `probeTarget`'s script printed. */
export function readTarget(report: string): PlaceTarget {
	const [system = "", machine = "", ...rest] = report.split("\n");
	const os = system.trim().toLowerCase();
	const arch = architectureName(machine.trim());
	if (os !== "linux") return { os, arch, libc: undefined };
	const libc: HostLibc = hostLibc(rest.join("\n"));
	return {
		os,
		arch,
		libc:
			libc.kind === "glibc" ? "gnu" : libc.kind === "musl" ? "musl" : undefined,
		...(libc.kind === "unknown" ? { libcSaid: libc.said } : {}),
		...(libc.kind !== "unknown" && libc.version !== undefined
			? { libcVersion: [...libc.version] }
			: {}),
	};
}

const PROBE_TIMEOUT_MS = 30_000;

/** What a place is, asked of it: `uname -s`, `uname -m`, then its C library. */
export async function probeTarget(
	place: Pick<ToolchainRuntime, "exec" | "names">,
): Promise<PlaceTarget> {
	const script = [
		"uname -s",
		"uname -m",
		'if [ "$(uname -s)" = Linux ]; then',
		HOST_LIBC_PROBE.replaceAll("exit 0", "true"),
		"fi",
	].join("\n");
	const result = await place.exec({
		argv: machineScript(script),
		deadline: OperationDeadline.in(PROBE_TIMEOUT_MS),
		cancel: new CancellationToken(),
		limits: PROBE_LIMITS,
	});
	if (result.code !== 0) {
		const failed = `${joined("DevHub は", machinePrefix(place.names, "で"))}、どのシステムか (uname) を確かめられませんでした`;
		throw new Refusal(`${failed}: ${whyFailed(result)}`, `${failed}。`);
	}
	return readTarget(result.stdout.toString("utf8"));
}
