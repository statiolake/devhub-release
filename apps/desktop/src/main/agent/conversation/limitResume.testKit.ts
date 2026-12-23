/**
 * What a test gives a conversation for going on after a usage limit
 * (`limitResume.ts`): the settings, and a clock the test turns by hand. And
 * records kept per Agent, as the files of `agentRecords.ts` keep them.
 */

import type { Clock } from "../../../model/clock.js";
import { defaultConfig, type Config } from "../../../model/config.js";
import type { AgentRecordStore } from "./agentRecords.js";
import type { LimitResumeSettings } from "./limitResume.js";

export const RESUME_ON: LimitResumeSettings = {
	enabled: true,
	message: "続けて",
};

export const RESUME_OFF: LimitResumeSettings = {
	enabled: false,
	message: "続けて",
};

/**
 * Settings, as the Agents wiring asks them (`SettingsReader`), with
 * `[agents]`' going on after a limit and compacting before the cache expires
 * both off: what a test that is not about either runs on.
 */
export const AGENTS_OFF: { readonly config: Config } = {
	config: {
		...defaultConfig(),
		agents: {
			...defaultConfig().agents,
			resume_after_limit: false,
			auto_compact_before_cache_expiry: false,
		},
	},
};

/** Records kept in memory, per Agent, as the file would keep them. */
export function memoryRecords<T>(): AgentRecordStore<T> & {
	readonly records: Map<string, T>;
} {
	const records = new Map<string, T>();
	return {
		records,
		get: (agentId) => records.get(agentId),
		set: (agentId, record) => {
			if (record === undefined) records.delete(agentId);
			else records.set(agentId, record);
		},
	};
}

/** A clock that moves only when the test says. */
export class HandClock implements Clock {
	#now: number;
	#timers: { at: number; then: () => void; off: boolean }[] = [];

	constructor(now: number) {
		this.#now = now;
	}

	now(): number {
		return this.#now;
	}

	after(ms: number, then: () => void): () => void {
		const timer = { at: this.#now + ms, then, off: false };
		this.#timers.push(timer);
		return () => {
			timer.off = true;
		};
	}

	/** The timers set and not called off. */
	get pending(): number {
		return this.#timers.filter((each) => !each.off).length;
	}

	/** Move on by `ms`, calling every timer that comes due, in order. */
	advance(ms: number): void {
		this.#now += ms;
		for (;;) {
			const due = this.#timers
				.filter((each) => !each.off && each.at <= this.#now)
				.sort((a, b) => a.at - b.at)[0];
			if (due === undefined) return;
			due.off = true;
			due.then();
		}
	}
}
