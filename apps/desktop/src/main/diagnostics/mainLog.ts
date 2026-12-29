/**
 * DevHub main's console, kept in a file as well.
 *
 * Everything main says — every `[devhub] …` line, every warning and every
 * stack — goes to stdout and stderr, which nobody sees in a packaged app
 * launched from the Dock. So the same lines are appended, with a timestamp and
 * a level, to `devhub-main.log` in the log folder (`<userData>/logs`, the one
 * Settings' log button opens), and `DevHub: Open Log` opens it.
 *
 * The file is kept small by one rotation: past `MAIN_LOG_MAX_BYTES` it becomes
 * `devhub-main.log.1`, replacing the one before, and a fresh file starts. A
 * line is written synchronously, as `console` itself writes, so a line said
 * just before a crash is in the file after it. Nothing here may break the
 * console it wraps: a file that cannot be written is said once on the real
 * stderr, and tried again a minute later (a disk that was full), each time
 * until it can: what it has not then is said in it (`RotatingLog.write`).
 *
 * What is said is masked first (`secrets/handedOut.ts`), as the text it is
 * printed as: a line about a failure is read, and sent on, by people.
 */

import {
	appendFileSync,
	chmodSync,
	closeSync,
	fchmodSync,
	fstatSync,
	mkdirSync,
	openSync,
	renameSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { format } from "node:util";
import { failureText } from "../../model/failure.js";
import { handedOut } from "../secrets/handedOut.js";
import { PRIVATE_FILE } from "../../model/atomicFile.js";

export const MAIN_LOG_FILE = "devhub-main.log";

/** Past this, the file is rotated. */
export const MAIN_LOG_MAX_BYTES = 5 * 1024 * 1024;

/** How long a file that could not be written is left alone. */
const TRY_AGAIN_MS = 60_000;

/** The folder DevHub's logs are in, given the app's user-data directory. */
export function logDirectoryFor(userDataPath: string): string {
	return join(userDataPath, "logs");
}

/** Where main's log is, given the app's user-data directory. */
export function mainLogPath(userDataPath: string): string {
	return join(logDirectoryFor(userDataPath), MAIN_LOG_FILE);
}

/**
 * One file, appended to, rotated once past `maxBytes`. It is the person's
 * alone (0600): what main says names their folders, machines and accounts.
 */
export class RotatingLog {
	private fd: number | undefined;
	private size = 0;
	/** Since a write failed: when, how many writes the file has not, and when it is tried again. */
	private broken:
		| { readonly since: Date; readonly why: string; lost: number; until: Date }
		| undefined;

	constructor(
		readonly path: string,
		private readonly maxBytes = MAIN_LOG_MAX_BYTES,
		private readonly complain: (message: string) => void = () => undefined,
		private readonly now: () => Date = () => new Date(),
	) {}

	/**
	 * Append `text`; false while the file cannot be written. The first write
	 * after such a while says before it what the file has not.
	 */
	write(text: string): boolean {
		const { broken } = this;
		const now = this.now();
		if (broken !== undefined && now < broken.until) {
			broken.lost += 1;
			return false;
		}
		try {
			if (broken !== undefined) {
				const said = logLine(
					"warn",
					now,
					`[devhub] log: ${String(broken.lost)} line(s) since ${broken.since.toISOString()} are not in this file, which could not be written: ${broken.why}`,
				);
				this.append(said);
				this.broken = undefined;
			}
			this.append(text);
			return true;
		} catch (error: unknown) {
			this.close();
			const why = failureText(error);
			const lost = (this.broken?.lost ?? 0) + 1;
			const until = new Date(now.getTime() + TRY_AGAIN_MS);
			if (this.broken === undefined)
				this.complain(
					`[devhub] log: ${this.path} cannot be written, logging to the console only until it can: ${why}`,
				);
			this.broken = { since: this.broken?.since ?? now, why, lost, until };
			return false;
		}
	}

	private append(text: string): void {
		const bytes = Buffer.byteLength(text);
		if (
			this.fd !== undefined &&
			this.size > 0 &&
			this.size + bytes > this.maxBytes
		) {
			this.rotate();
		}
		// The whole of it: on a disk nearly full one write may take a part.
		appendFileSync(this.open(), text);
		this.size += bytes;
	}

	close(): void {
		if (this.fd === undefined) return;
		try {
			closeSync(this.fd);
		} catch {
			// Closing is tidying; there is nothing left to lose.
		}
		this.fd = undefined;
	}

	private open(): number {
		if (this.fd !== undefined) return this.fd;
		mkdirSync(dirname(this.path), { recursive: true });
		try {
			chmodSync(`${this.path}.1`, PRIVATE_FILE);
		} catch {
			// None was moved aside yet.
		}
		let fd = openPrivate(this.path);
		let size = fstatSync(fd).size;
		// A file already past the limit from an earlier run starts fresh.
		if (size >= this.maxBytes) {
			closeSync(fd);
			this.moveAside();
			fd = openPrivate(this.path);
			size = fstatSync(fd).size;
		}
		this.fd = fd;
		this.size = size;
		return fd;
	}

	private rotate(): void {
		this.close();
		this.moveAside();
	}

	/** The current file becomes `.1`; one that has gone is nothing to move. */
	private moveAside(): void {
		try {
			renameSync(this.path, `${this.path}.1`);
		} catch {
			// Deleted from under DevHub, most likely: appending recreates it.
		}
	}
}

/** `path`, to append to, 0600 whatever an earlier run left it as. */
function openPrivate(path: string): number {
	const fd = openSync(path, "a", PRIVATE_FILE);
	try {
		fchmodSync(fd, PRIVATE_FILE);
	} catch {
		// A disk without modes: the log is worth more than its mode.
	}
	return fd;
}

const LEVELS = ["log", "info", "warn", "error", "debug"] as const;
type Level = (typeof LEVELS)[number];

/** `2026-10-25T09:41:07.123Z INFO  [devhub] …`, one line per call. */
export function logLine(level: Level, when: Date, said: string): string {
	const name = level === "log" ? "INFO" : level.toUpperCase();
	return `${when.toISOString()} ${name.padEnd(5)} ${said}\n`;
}

/**
 * Tee `console.log/info/warn/error/debug` into the log file. Answers with
 * the file's path and a way to put the console back (for tests).
 */
export function installMainLog(
	logPath: string,
	options: {
		readonly target?: Console;
		readonly maxBytes?: number;
		readonly now?: () => Date;
	} = {},
): { readonly path: string; uninstall(): void } {
	const target = options.target ?? console;
	const now = options.now ?? (() => new Date());
	const originals = new Map<Level, (...args: unknown[]) => void>();
	const original = (level: Level) =>
		originals.get(level) ?? ((): void => undefined);
	for (const level of LEVELS) {
		originals.set(level, target[level].bind(target));
	}
	const file = new RotatingLog(
		logPath,
		options.maxBytes,
		(message) => {
			original("error")(message);
		},
		now,
	);
	for (const level of LEVELS) {
		target[level] = (...args: unknown[]) => {
			const said = handedOut.masked(format(...args));
			original(level)(said);
			file.write(logLine(level, now(), said));
		};
	}
	return {
		path: logPath,
		uninstall: () => {
			for (const level of LEVELS) target[level] = original(level);
			file.close();
		},
	};
}
