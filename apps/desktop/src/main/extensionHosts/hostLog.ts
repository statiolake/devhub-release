import type { HostLog } from "../../ipc/extensionHost.js";

/** One host's log, as main keeps it: its last `LOG_LINES` lines. */
export const LOG_LINES = 500;

export function keep(log: HostLog[], line: HostLog): void {
	log.push(line);
	if (log.length > LOG_LINES) log.splice(0, log.length - LOG_LINES);
}
