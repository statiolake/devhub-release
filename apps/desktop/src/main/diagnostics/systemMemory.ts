/**
 * The machine's memory, as the Task Manager's header states it: how much
 * there is, how much is used, how much is in swap, and how hard the kernel
 * says it is pressed.
 *
 * Read from what the OS already keeps, one or two cheap reads per refresh:
 *
 * - **macOS.** `sysctl -n hw.memsize vm.swapusage
 *   kern.memorystatus_vm_pressure_level` — the size, the swap line and the
 *   level the kernel's memory status uses itself (1 normal, 2 warning,
 *   4 critical: what Activity Monitor's pressure graph colours by) — and
 *   `vm_stat` for where it is, broken down the way Activity Monitor does
 *   (`parseVmStatBreakdown`): app memory (anonymous pages less purgeable
 *   ones), wired, what the compressor occupies (and what it stores), cached
 *   files (file-backed and purgeable) and the rest free. "Used" is app, wired
 *   and compressed, Activity Monitor's "Memory Used".
 * - **Linux.** `/proc/meminfo` (used is `MemTotal − MemAvailable`, the parts
 *   `parseMeminfo` says) and PSI's `/proc/pressure/memory`, read into the
 *   same three levels (`psiLevel`).
 *
 * Every parser is a pure function of the text, so each is tested on what the
 * real command prints.
 */

import { procBytes } from "./procKib.js";
import type {
	MemoryBreakdownWire as MemoryBreakdown,
	MemoryPressureWire as MemoryPressure,
	SystemMemoryWire as SystemMemory,
} from "../../ipc/taskManager.js";

export type { MemoryBreakdown, MemoryPressure, SystemMemory };

/** The arguments to `sysctl`, in the order `parseDarwinSysctl` reads them. */
export const DARWIN_SYSCTL_ARGUMENTS: readonly string[] = [
	"-n",
	"hw.memsize",
	"vm.swapusage",
	"kern.memorystatus_vm_pressure_level",
];

/** `kern.memorystatus_vm_pressure_level`, as a level. */
export function darwinPressureLevel(value: string): MemoryPressure {
	switch (value.trim()) {
		case "1":
			return "normal";
		case "2":
			return "warning";
		case "4":
			return "critical";
		default:
			return "unknown";
	}
}

const SIZE_UNITS: Readonly<Record<string, number>> = {
	K: 1024,
	M: 1024 ** 2,
	G: 1024 ** 3,
	T: 1024 ** 4,
};

type SwapUsage = Pick<SystemMemory, "swapTotalBytes" | "swapUsedBytes">;

/** `total = 2048.00M  used = 1235.25M  free = 812.75M  (encrypted)`. */
export function parseDarwinSwapUsage(line: string): SwapUsage {
	const size = (name: string): number => {
		const match = new RegExp(`${name}\\s*=\\s*([\\d.]+)([KMGT])`, "u").exec(
			line,
		);
		return match ? Number(match[1]) * (SIZE_UNITS[match[2]!] ?? 1) : 0;
	};
	return { swapTotalBytes: size("total"), swapUsedBytes: size("used") };
}

/** The three lines `sysctl -n` prints for `DARWIN_SYSCTL_ARGUMENTS`. */
export function parseDarwinSysctl(
	stdout: string,
): SwapUsage & Pick<SystemMemory, "totalBytes" | "pressure"> {
	const [memsize = "", swapusage = "", level = ""] = stdout
		.split("\n")
		.map((line) => line.trim());
	return {
		totalBytes: Number(memsize) || 0,
		...parseDarwinSwapUsage(swapusage),
		pressure: darwinPressureLevel(level),
	};
}

/**
 * Where `vm_stat` says the memory is, in bytes, as Activity Monitor breaks it
 * down: app (anonymous less purgeable), wired, compressed (the RAM the
 * compressor occupies; `compressorStoredBytes` is what it holds), cached
 * files (file-backed and purgeable), and free — the rest of `totalBytes`, so
 * the five add up. A `vm_stat` without the anonymous count (older macOS)
 * counts active pages as the app's.
 */
export function parseVmStatBreakdown(
	stdout: string,
	totalBytes: number,
): MemoryBreakdown {
	const pageSize = Number(/page size of (\d+) bytes/u.exec(stdout)?.[1]) || 0;
	const pages = (label: string): number | undefined => {
		const match = new RegExp(`^${label}:\\s+(\\d+)\\.?$`, "mu").exec(stdout);
		return match ? Number(match[1]) : undefined;
	};
	const anonymous = pages("Anonymous pages");
	const purgeable = pages("Pages purgeable") ?? 0;
	const app =
		anonymous === undefined
			? (pages("Pages active") ?? 0)
			: Math.max(0, anonymous - purgeable);
	const wired = pages("Pages wired down") ?? 0;
	const compressed = pages("Pages occupied by compressor") ?? 0;
	const cached = (pages("File-backed pages") ?? 0) + purgeable;
	const appBytes = app * pageSize;
	const wiredBytes = wired * pageSize;
	const compressedBytes = compressed * pageSize;
	const cachedBytes = cached * pageSize;
	return {
		appBytes,
		wiredBytes,
		compressedBytes,
		compressorStoredBytes:
			(pages("Pages stored in compressor") ?? 0) * pageSize,
		cachedBytes,
		freeBytes: Math.max(
			0,
			totalBytes - appBytes - wiredBytes - compressedBytes - cachedBytes,
		),
	};
}

/** App, wired and compressed: Activity Monitor's "Memory Used". */
export function usedOf(breakdown: MemoryBreakdown): number {
	return breakdown.appBytes + breakdown.wiredBytes + breakdown.compressedBytes;
}

/**
 * `/proc/meminfo`'s totals, in bytes, and the same five parts: app is
 * `AnonPages`, wired the kernel's own (`SUnreclaim`, `KernelStack`,
 * `PageTables`), compressed zswap's pool (`Zswap`, storing `Zswapped`),
 * cached `Buffers + Cached + SReclaimable`, free `MemFree`.
 */
export function parseMeminfo(
	text: string,
): Omit<SystemMemory, keyof PressureRead> {
	const kib = (name: string): number => procBytes(text, name) ?? 0;
	const total = kib("MemTotal");
	const swapTotal = kib("SwapTotal");
	return {
		totalBytes: total,
		usedBytes: Math.max(0, total - kib("MemAvailable")),
		breakdown: {
			appBytes: kib("AnonPages"),
			wiredBytes: kib("SUnreclaim") + kib("KernelStack") + kib("PageTables"),
			compressedBytes: kib("Zswap"),
			compressorStoredBytes: kib("Zswapped"),
			cachedBytes: kib("Buffers") + kib("Cached") + kib("SReclaimable"),
			freeBytes: kib("MemFree"),
		},
		swapTotalBytes: swapTotal,
		swapUsedBytes: Math.max(0, swapTotal - kib("SwapFree")),
	};
}

/** How hard the memory is pressed, and what says so. */
type PressureRead = Pick<SystemMemory, "pressure" | "pressureSource">;

/**
 * PSI's memory line, as a level.
 *
 * `some avg10` is the share of the last ten seconds in which at least one
 * task stalled on memory; `full avg10` the share in which every task did.
 * Any stall that is sustained is a warning (≥ 10% some); a machine where
 * everything waits for a tenth of the time, or something waits for most of
 * it, is critical. No file (an old kernel, PSI off) is unknown.
 */
export function psiLevel(text: string | undefined): PressureRead {
	const avg = (kind: "some" | "full"): number | undefined => {
		const match = new RegExp(`^${kind} avg10=([\\d.]+)`, "mu").exec(text ?? "");
		return match ? Number(match[1]) : undefined;
	};
	const some = avg("some");
	if (some === undefined) {
		return {
			pressure: "unknown",
			pressureSource: "/proc/pressure/memory is absent",
		};
	}
	const full = avg("full") ?? 0;
	const pressureSource = `PSI memory: some ${String(some)}%, full ${String(full)}% (10 s)`;
	if (full >= 10 || some >= 40) return { pressure: "critical", pressureSource };
	if (some >= 10) return { pressure: "warning", pressureSource };
	return { pressure: "normal", pressureSource };
}

/** How the reader reaches the OS; the Task Manager's are `programOutput` and `readFile`. */
export interface SystemMemorySources {
	readonly platform: NodeJS.Platform;
	run(file: string, args: readonly string[]): Promise<string>;
	read(path: string): Promise<string | undefined>;
}

/** The machine's memory now. */
export async function readSystemMemory(
	sources: SystemMemorySources,
): Promise<SystemMemory> {
	if (sources.platform === "darwin") {
		const [sysctl, vmStat] = await Promise.all([
			sources.run("/usr/sbin/sysctl", DARWIN_SYSCTL_ARGUMENTS),
			sources.run("/usr/bin/vm_stat", []),
		]);
		const kept = parseDarwinSysctl(sysctl);
		const { totalBytes } = kept;
		const breakdown = parseVmStatBreakdown(vmStat, totalBytes);
		return {
			...kept,
			usedBytes: Math.min(totalBytes, usedOf(breakdown)),
			breakdown,
			pressureSource: "kern.memorystatus_vm_pressure_level",
		};
	}
	const [meminfo, psi] = await Promise.all([
		sources.read("/proc/meminfo"),
		sources.read("/proc/pressure/memory"),
	]);
	return { ...parseMeminfo(meminfo ?? ""), ...psiLevel(psi) };
}
