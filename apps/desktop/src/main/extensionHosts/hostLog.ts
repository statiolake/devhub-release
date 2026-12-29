import type { HostLog } from "../../ipc/extensionHost.js";

/** One host's log, as main keeps it: its last `LOG_LINES` lines. */
export const LOG_LINES = 500;

/** Says a line in DevHub's own log and, as a warning, in the host's. */
export function warner(
	log: HostLog[],
	say: (line: string) => void,
): (line: string) => void {
	return (line) => {
		say(line);
		keep(log, { level: "warn", text: line });
	};
}

export function keep(log: HostLog[], line: HostLog): void {
	log.push(line);
	if (log.length > LOG_LINES) log.splice(0, log.length - LOG_LINES);
}
