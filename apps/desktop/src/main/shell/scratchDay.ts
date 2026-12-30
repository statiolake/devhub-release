/**
 * Today's daily folder, on disk, and the moments that can change which it is
 * (`model/scratchDay.ts` says what it is called).
 *
 * It is made when it is first needed, not when somebody first looks at it:
 * Scratch is a Workspace, and a Workspace is a folder that is there. One that
 * cannot be made neither stops the start nor is hidden: the Workspace comes
 * back with the path as the setting spells it, for the caller to mark
 * unavailable with `failure`.
 */

import { mkdir, realpath, stat } from "node:fs/promises";
import { mintId, type WorkspaceId } from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { expandHome } from "../../model/homePath.js";
import { nextLocalMidnight, scratchDailyPath } from "../../model/scratchDay.js";
import { failureReason } from "../failureReason.js";
import { privacyRefusals } from "./privacyRefusals.js";

export interface ScratchDay {
	readonly workspace: Workspace;
	readonly failure: string | undefined;
}

export async function scratchDay(
	daily: string,
	now: Date,
	home: string,
): Promise<ScratchDay> {
	const id = mintId<WorkspaceId>();
	const at = (path: string): Workspace =>
		new Workspace(id, workspaceLocation({ kind: "local", path }));
	const path = expandHome(scratchDailyPath(daily, now), home);
	let canonical: string;
	try {
		await mkdir(path, { recursive: true });
		canonical = await realpath(path);
		if (!(await stat(canonical)).isDirectory()) {
			throw new Error(`${canonical} is not a folder`);
		}
	} catch (error) {
		// One macOS refuses is said besides (`privacyRefusals.ts`).
		privacyRefusals.saw("scratch", error, path);
		return {
			workspace: at(path),
			failure: `今日の Scratch のフォルダ ${path} を作れませんでした: ${failureReason(error, `today's Scratch folder ${path} was not made`)}`,
		};
	}
	return { workspace: at(canonical), failure: undefined };
}

/**
 * Keeps Scratch on today's folder under the `daily` DevHub is running on, from
 * the launch's on (`startingState`). Each moment that can change the answer
 * works it out again and hands it to `adopt`: adopting the same folder twice is
 * a no-op, so asking too often costs nothing, and asking too rarely is the only
 * way to be wrong.
 */
export class ScratchFollower {
	#daily: string;
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		daily: string,
		private readonly options: {
			readonly home: string;
			readonly adopt: (day: ScratchDay) => Promise<void>;
			readonly clock?: () => Date;
		},
	) {
		this.#daily = daily;
	}

	start(): void {
		this.arm();
	}

	settingsAccepted(daily: string): Promise<void> {
		if (daily === this.#daily) return Promise.resolve();
		this.#daily = daily;
		return this.catchUp();
	}

	/**
	 * A Mac asleep across midnight wakes to a timer aimed at a moment that has
	 * passed, or at one in a timezone it has left.
	 */
	resumed(): Promise<void> {
		return this.catchUp();
	}

	stop(): void {
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	/** Aims at the next midnight from the clock as it is. */
	private catchUp(): Promise<void> {
		this.arm();
		return this.followToday();
	}

	private arm(): void {
		this.stop();
		const now = this.now();
		const delay = Math.max(0, nextLocalMidnight(now).getTime() - now.getTime());
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			this.arm();
			// Not caught: a failure nothing can recover from goes to the main process's
			// root (`mainFailureRoot.ts`).
			void this.followToday();
		}, delay);
	}

	/** Counts the looks: an older one still making its folder is let go. */
	#look = 0;

	private async followToday(): Promise<void> {
		const look = ++this.#look;
		const day = await scratchDay(this.#daily, this.now(), this.options.home);
		if (look !== this.#look) return;
		await this.options.adopt(day);
	}

	private now(): Date {
		return (this.options.clock ?? (() => new Date()))();
	}
}
