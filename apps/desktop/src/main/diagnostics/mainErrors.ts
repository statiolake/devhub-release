/**
 * What main did not catch, written down — without changing what happens.
 *
 * An exception nothing in main caught is Electron's: it shows "A JavaScript
 * error occurred in the main process" with the stack, and main goes on. That
 * dialog is the only place the stack went, so a person who saw it while
 * quitting had nothing to send, and a test that quit the app had nothing to
 * read. This listens with `uncaughtExceptionMonitor`, which Node calls before
 * the `uncaughtException` listeners and which does not count as one: Electron
 * still decides, exactly as before, and the dialog still appears. Taking
 * `uncaughtException` instead would hide the dialog, which is the thing this
 * file must not do (`mainFailureRoot.ts`, "Only rejections").
 *
 * Every uncaught exception goes to main's log, with where in DevHub's life it
 * happened (running, or quitting — `lifecycle.ts`). In a test the harness also
 * names a file, `DEVHUB_TEST_MAIN_ERRORS`, and each one is a JSON line there,
 * as is every unhandled rejection the failure root is handed: the quit test
 * (`test/app/quit-fuzz.mjs`) fails on any line in it.
 */

import { appendFileSync } from "node:fs";

/** The file a test reads; unset outside a test. */
export const MAIN_ERRORS_FILE_VARIABLE = "DEVHUB_TEST_MAIN_ERRORS";

export type MainErrorKind =
	| "uncaught"
	| "unhandled-rejection"
	/** A step of the shutdown that failed (`shell/lifecycle.ts`). */
	| "shutdown-step";

export interface MainErrorRecord {
	readonly kind: MainErrorKind;
	/** Where DevHub was: `running`, `stopping` or `stopped`. */
	readonly phase: string;
	readonly message: string;
	readonly stack: string | undefined;
	readonly at: string;
}

function describe(reason: unknown): { message: string; stack?: string } {
	if (reason instanceof Error) {
		return {
			message: `${reason.name}: ${reason.message}`,
			...(reason.stack === undefined ? {} : { stack: reason.stack }),
		};
	}
	return { message: String(reason) };
}

/** Builds the record; exported for its test. */
export function mainErrorRecord(
	kind: MainErrorKind,
	reason: unknown,
	phase: string,
	now: Date = new Date(),
): MainErrorRecord {
	const { message, stack } = describe(reason);
	return { kind, phase, message, stack, at: now.toISOString() };
}

const KIND_SAID: Record<MainErrorKind, string> = {
	uncaught: "uncaught exception",
	"unhandled-rejection": "unhandled rejection",
	"shutdown-step": "a shutdown step failed",
};

let phaseOf: () => string = () => "running";

/** Who says where DevHub is in its life (`lifecycle.ts` sets it). */
export function setMainErrorPhase(phase: () => string): void {
	phaseOf = phase;
}

/**
 * Note one failure main did not catch: in the log always, in the test's file
 * when there is one. A file that cannot be written is said on the log, and
 * the test fails on that line (the test makes the file before the app
 * starts, and fails as well when it is gone at the end).
 */
export function noteMainError(
	kind: MainErrorKind,
	reason: unknown,
	file: string | undefined = process.env[MAIN_ERRORS_FILE_VARIABLE],
): void {
	const record = mainErrorRecord(kind, reason, phaseOf());
	console.error(
		`[devhub] ${KIND_SAID[kind]} in main while ${record.phase}: ${record.stack ?? record.message}`,
	);
	if (file === undefined || file === "") return;
	try {
		appendFileSync(file, `${JSON.stringify(record)}\n`);
	} catch (error) {
		console.error(
			`[devhub] the test's error file ${file} was not written: ${describe(error).message}`,
		);
	}
}

let installed = false;
/** Listen, once per process, without becoming the handler. */
export function installMainErrorLog(
	on: (
		event: "uncaughtExceptionMonitor",
		listener: (error: Error) => void,
	) => unknown = (event, listener) => process.on(event, listener),
): void {
	if (installed) return;
	installed = true;
	on("uncaughtExceptionMonitor", (error) => {
		noteMainError("uncaught", error);
	});
}
