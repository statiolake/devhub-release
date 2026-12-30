/**
 * The machine's memory, as the Task Manager's header states it
 * (`docs/task-manager.md`, "System memory and pressure").
 */

import { procBytes } from "./procKib.js";
import type {
	MemoryBreakdownWire as MemoryBreakdown,
	MemoryPressureWire as MemoryPressure,
	SystemMemoryWire as SystemMemory,
} from "../../ipc/taskManager.js";

export type { MemoryBreakdown, MemoryPressure, SystemMemory };

/** In the order `parseDarwinSysctl` reads them. */
export const DARWIN_SYSCTL_ARGUMENTS: readonly string[] = [
	"-n",
	"hw.memsize",
	"vm.swapusage",
	"kern.memorystatus_vm_pressure_level",
];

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
 * A `vm_stat` without the anonymous count (older macOS) counts active pages as
 * the app's. Free is what is left of `totalBytes`, so the five parts add up.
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

export function usedOf(breakdown: MemoryBreakdown): number {
	return breakdown.appBytes + breakdown.wiredBytes + breakdown.compressedBytes;
}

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

type PressureRead = Pick<SystemMemory, "pressure" | "pressureSource">;

/**
 * PSI's memory line, as a level. `some avg10` is the share of the last ten
 * seconds in which at least one task stalled on memory; `full avg10` the share
 * in which every task did. No file is an old kernel, or PSI off.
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

export interface SystemMemorySources {
	readonly platform: NodeJS.Platform;
	run(file: string, args: readonly string[]): Promise<string>;
	read(path: string): Promise<string | undefined>;
}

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
