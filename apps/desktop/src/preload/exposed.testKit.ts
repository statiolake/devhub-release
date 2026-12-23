/**
 * What a preload gives its page: the preload run against a fake `electron`,
 * and the names of what it exposed. A bridge is read as it is made, never
 * by searching its source.
 */

import { isRecord } from "../model/record.js";
import { expect } from "vitest";

/** What a preload hands `contextBridge.exposeInMainWorld`, by world key. */
export const exposed = new Map<string, unknown>();

/**
 * Enough of Electron's renderer side for a preload to run to its end.
 * `sendSync`: what main answers a preload that asks before it returns.
 */
export function fakeElectron(sendSync: () => unknown = () => undefined) {
	return {
		contextBridge: {
			exposeInMainWorld: (key: string, api: unknown) => {
				exposed.set(key, api);
			},
		},
		ipcRenderer: {
			on: () => undefined,
			removeListener: () => undefined,
			send: () => undefined,
			invoke: () => new Promise(() => undefined),
			sendSync,
		},
		webFrame: { getZoomFactor: () => 1, setZoomFactor: () => undefined },
		webUtils: { getPathForFile: () => "" },
	};
}

/**
 * Every name a bridge spells: its own keys, and a nested plain object's
 * (`frames`) as `frames.register`. Functions are leaves.
 */
export function names(api: unknown, prefix = ""): string[] {
	if (typeof api !== "object" || api === null) return [];
	return Object.entries(api)
		.flatMap(([key, value]) =>
			isRecord(value) ? names(value, `${prefix}${key}.`) : [`${prefix}${key}`],
		)
		.sort();
}

/** What a bridge's `part` member (`editor`, `pageHost`) answers for an instance. */
export function partOf(api: unknown, part: string): unknown {
	const made = (api as Record<string, unknown>)[part];
	expect(typeof made, `the bridge has no ${part}(instance)`).toBe("function");
	return (made as (instance: number) => unknown)(1);
}
