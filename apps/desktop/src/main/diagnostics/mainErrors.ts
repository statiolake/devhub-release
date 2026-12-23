/**
 * What main did not catch: written down, shown, and the end of the process.
 *
 * An exception nothing in main caught means main's own assumptions have
 * failed, and a program whose assumptions have failed stops rather than paints
 * (`shell/mainFailureRoot.ts`). Electron's default kept main running behind a
 * stack-trace dialog; this takes `uncaughtException` instead, so the person
 * is shown the error in a native box and DevHub exits with status 1
 * (`exitWithError`). The same ending is used for a launch that failed
 * (`main.ts`), a model main could not make its first snapshot of among them
 * (`appController.ts`, `openWindow`), and for a state file DevHub refuses to
 * start on (`StartupRefusal`): DevHub starts and works, or says why it could
 * not and stops.
 *
 * Every uncaught exception goes to main's log, with where in DevHub's life it
 * happened (running, or quitting — `lifecycle.ts`). In a test the harness also
 * names a file, `DEVHUB_TEST_MAIN_ERRORS`, and each one is a JSON line there,
 * as is every unhandled rejection the failure root is handed: the quit test
 * (`test/app/quit-fuzz.mjs`) fails on any line in it.
 */

import { appendFileSync } from "node:fs";
import { electron } from "../electron.js";
import { handedOut } from "../secrets/handedOut.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { Refusal } from "../../model/refusal.js";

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
	const record = handedOut.masked(mainErrorRecord(kind, reason, phaseOf()));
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

/** How the process is ended; Electron's, or a test's. */
export interface FatalExit {
	showErrorBox(title: string, content: string): void;
	exit(code: number): void;
}

// Read when called, so this module loads without an app (its test).
const electronExit = (): FatalExit => ({
	showErrorBox: (title, content) => {
		electron.dialog.showErrorBox(title, content);
	},
	exit: (code) => {
		electron.app.exit(code);
	},
});

/**
 * A start DevHub refuses rather than fails: a file of the person's it will
 * not take, said in full by whoever refused it — the file and the reason —
 * under its own title. Not a bug, so it is shown without a stack.
 */
export class StartupRefusal extends Refusal {
	constructor(
		readonly title: string,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, message, options);
		this.name = "StartupRefusal";
	}
}

/**
 * The words of the box: a refusal's own sentence, which is whole without its
 * stack, or the error's own words with it.
 */
function boxText(reason: unknown): string {
	return reason instanceof Refusal ? reason.shown : ownWords(reason);
}

/** The words of the log: the error's own, with its stack when it has one. */
function ownWords(reason: unknown): string {
	const { message, stack } = describe(reason);
	return stack ?? message;
}

let exiting = false;
/**
 * Show the error and end the process with status 1.
 *
 * The box is native, so it is there before any window exists and after every
 * page is gone. Once: a second failure while the first box is up is the same
 * ending, not a second box.
 */
export function exitWithError(
	title: string,
	reason: unknown,
	how: FatalExit = electronExit(),
): void {
	// A refusal comes with its own title, which says more than the caller's.
	const said = reason instanceof StartupRefusal ? reason.title : title;
	console.error(`[devhub] ${said}: ${ownWords(reason)}`);
	if (exiting) return;
	exiting = true;
	// What DevHub's own files have not been given yet, before the box: it can
	// stand for as long as the person leaves it.
	flushUnwrittenFiles();
	try {
		how.showErrorBox(said, handedOut.masked(boxText(reason)));
	} finally {
		how.exit(1);
	}
}

/** For a test: forget that the process has already been ended. */
export function forgetExitForTest(): void {
	exiting = false;
}

/** The box's title for a launch that did not finish. */
export const STARTUP_FAILED_TITLE = "DevHub を起動できませんでした";

/** The box's title for a state file DevHub will not start on (`startingState.ts`). */
export const STATE_REFUSED_TITLE =
	"DevHub の状態ファイルを使用できませんでした";

/** The box's title for an exception nothing in main caught. */
export const UNCAUGHT_TITLE = "DevHub で予期しないエラーが発生しました";

let installed = false;
/** Take uncaught exceptions, once per process: note, show, exit. */
export function installMainErrorExit(
	on: (
		event: "uncaughtException",
		listener: (error: Error) => void,
	) => unknown = (event, listener) => process.on(event, listener),
	exit: (title: string, reason: unknown) => void = (title, reason) => {
		exitWithError(title, reason);
	},
): void {
	if (installed) return;
	installed = true;
	on("uncaughtException", (error) => {
		noteMainError("uncaught", error);
		exit(UNCAUGHT_TITLE, error);
	});
}
