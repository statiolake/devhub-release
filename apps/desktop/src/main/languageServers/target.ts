/**
 * Which of a mason-registry package's builds a place runs
 * (`docs/language-servers.md`, "The target").
 */

import { briefly } from "../runtime/briefly.js";
import { joined } from "../../model/japaneseSpacing.js";
import { machineScript, whyFailed } from "../runtime/machineScript.js";
import {
	HOST_LIBC_PROBE,
	hostLibc,
	type HostLibc,
} from "../runtime/nodeBuild.js";
import { architectureName } from "../runtime/remoteShellRuntime.js";
import { type ToolchainRuntime } from "../runtime/runtime.js";
import { machinePrefix } from "../../model/machineName.js";
import { Refusal } from "../../model/refusal.js";
import { succeeded } from "../../model/endedWords.js";

export interface PlaceTarget {
	/** `linux`, `darwin`, or what `uname -s` said, in lower case. */
	readonly os: string;
	/** `x64`, `arm64`, or what `uname -m` said. */
	readonly arch: string;
	/** Linux only: `gnu`, `musl`, or `undefined` when the probe could not tell. */
	readonly libc: "gnu" | "musl" | undefined;
	/** What the probe said, when it could not tell. */
	readonly libcSaid?: string;
	/**
	 * The C library's version, when the probe said it (glibc `[2, 31]`, musl `[1,
	 * 2, 5]`).
	 */
	readonly libcVersion?: readonly number[];
}

export function placeTargetName(place: PlaceTarget): string {
	const base = `${place.os}_${place.arch}`;
	return place.libc === undefined ? base : `${base}_${place.libc}`;
}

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

/** An asset or a download. */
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
 * mason's `coalesce_by_target`. A single candidate that is not a list is taken
 * as it is, as mason takes it.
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
		...briefly(PROBE_TIMEOUT_MS),
	});
	if (!succeeded(result)) {
		const failed = `${joined("DevHub は", machinePrefix(place.names, "で"))}、どのシステムか (uname) を確かめられませんでした`;
		throw new Refusal(`${failed}: ${whyFailed(result)}`, `${failed}。`);
	}
	return readTarget(result.stdout.toString("utf8"));
}
