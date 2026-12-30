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

/** What a test runs on that is about neither. */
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
