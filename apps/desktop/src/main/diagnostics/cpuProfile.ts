/**
 * A CPU profile of main, on request: `devhub --tell debug cpu-profile
 * [seconds]`.
 *
 * Main's thread is DevHub's bottleneck (docs/process-model.md): when it is
 * saturated everything answers late, and only a profile says on what. This
 * records one with Node's own inspector (`inspector.Session`, in process: no
 * port is opened, nothing is sent anywhere) for a bounded time, writes it as
 * a `.cpuprofile` (Chrome DevTools' Performance panel, or speedscope, opens
 * it) into the log folder, and says where. Off until asked; one at a time;
 * the session is closed when the profile is written or fails.
 */

import { PRIVATE_FILE } from "../../model/atomicFile.js";
import { clamp } from "../../model/clamp.js";
import { fileTime } from "../../model/clockTime.js";
import { later } from "../../model/later.js";
import { mkdir, writeFile } from "node:fs/promises";
import { Session } from "node:inspector";
import { join } from "node:path";
import { CPU_PROFILE_MAX_SECONDS } from "../../model/verbCards.js";

/** Sampling interval, in microseconds: fine enough to see a handler, light enough to leave main its time. */
const SAMPLING_INTERVAL_US = 500;

export interface CpuProfileResult {
	readonly path: string;
	readonly seconds: number;
	readonly samples: number;
}

/** A capture is under way: a second one waits for nothing, it is refused. */
export class CpuProfileBusy extends Error {}

let running = false;

function post(
	session: Session,
	method: string,
	params?: object,
): Promise<unknown> {
	return new Promise((resolve, reject) => {
		session.post(method, params ?? {}, (error, result) => {
			if (error) reject(error);
			else resolve(result);
		});
	});
}

/** The file name of a capture started at `now`: sortable, no colons. */
export function cpuProfileName(now: Date): string {
	return `devhub-main-${fileTime(now)}.cpuprofile`;
}

/**
 * Profile main for `seconds` (clamped to 1..`CPU_PROFILE_MAX_SECONDS`) and
 * write the profile into `directory`.
 */
export async function captureCpuProfile(
	directory: string,
	seconds: number,
	wait: (ms: number) => Promise<void> = later,
): Promise<CpuProfileResult> {
	if (running) throw new CpuProfileBusy("a CPU profile is being taken already");
	running = true;
	const span = clamp(Math.round(seconds), 1, CPU_PROFILE_MAX_SECONDS);
	const session = new Session();
	try {
		session.connect();
		await post(session, "Profiler.enable");
		await post(session, "Profiler.setSamplingInterval", {
			interval: SAMPLING_INTERVAL_US,
		});
		await post(session, "Profiler.start");
		await wait(span * 1000);
		const { profile } = (await post(session, "Profiler.stop")) as {
			profile: { samples?: unknown[] };
		};
		await mkdir(directory, { recursive: true });
		const path = join(directory, cpuProfileName(new Date()));
		await writeFile(path, JSON.stringify(profile), { mode: PRIVATE_FILE });
		return { path, seconds: span, samples: profile.samples?.length ?? 0 };
	} finally {
		try {
			await post(session, "Profiler.disable");
		} catch {
			// the session is closed below either way
		}
		session.disconnect();
		running = false;
	}
}
