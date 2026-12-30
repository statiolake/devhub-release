/**
 * What main did not catch: written down, shown, and the end of the process
 * (`docs/process-model.md`, "Quitting"). An exception nothing in main caught
 * means main's own assumptions have failed, and Electron's default would keep
 * main running behind a stack-trace dialog.
 */

import { appendFileSync } from "node:fs";
import { electron } from "../electron.js";
import { handedOut } from "../secrets/handedOut.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { Refusal } from "../../model/refusal.js";

/**
 * Names the file a test reads, one JSON line an error: the quit test
 * (`test/app/quit-fuzz.mjs`) fails on any line in it. Unset outside a test.
 */
export const MAIN_ERRORS_FILE_VARIABLE = "DEVHUB_TEST_MAIN_ERRORS";

export type MainErrorKind =
	| "uncaught"
	| "unhandled-rejection"
	| "shutdown-step";

export interface MainErrorRecord {
	readonly kind: MainErrorKind;
	/** `running`, `stopping` or `stopped`. */
	readonly phase: string;
	readonly message: string;
	readonly stack: string | undefined;
	readonly at: string;
}

function describe(reason: unknown): Pick<MainErrorRecord, "message" | "stack"> {
	if (reason instanceof Error) {
		return {
			message: `${reason.name}: ${reason.message}`,
			stack: reason.stack,
		};
	}
	return { message: String(reason), stack: undefined };
}

export function mainErrorRecord(
	kind: MainErrorKind,
	reason: unknown,
	phase: string,
	now: Date = new Date(),
): MainErrorRecord {
	return { kind, phase, ...describe(reason), at: now.toISOString() };
}

const KIND_SAID: Record<MainErrorKind, string> = {
	uncaught: "uncaught exception",
	"unhandled-rejection": "unhandled rejection",
	"shutdown-step": "a shutdown step failed",
};

let phaseOf: () => string = () => "running";

/** `lifecycle.ts` sets it. */
export function setMainErrorPhase(phase: () => string): void {
	phaseOf = phase;
}

/**
 * A file that cannot be written is said on the log, and the test fails on that
 * line (it makes the file before the app starts, and fails as well when it is
 * gone at the end).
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

export interface FatalExit {
	showErrorBox(title: string, content: string): void;
	exit(code: number): void;
}

// Read when called, so this module loads without an app.
const electronExit = (): FatalExit => ({
	showErrorBox: (title, content) => {
		electron.dialog.showErrorBox(title, content);
	},
	exit: (code) => {
		electron.app.exit(code);
	},
});

/**
 * A start DevHub refuses rather than fails: a file of the person's it will not
 * take, said in full by whoever refused it, under its own title. Not a bug, so
 * it is shown without a stack.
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
 * The words of the box. A refusal's own sentence is whole without its stack.
 */
function boxText(reason: unknown): string {
	return reason instanceof Refusal ? reason.shown : ownWords(reason);
}

function ownWords(reason: unknown): string {
	const { message, stack } = describe(reason);
	return stack ?? message;
}

let exiting = false;
/**
 * Show the error and end the process with status 1. The box is native, so it is
 * there before any window exists and after every page is gone. A second failure
 * while the first box is up is the same ending, not a second box.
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

export function forgetExitForTest(): void {
	exiting = false;
}

export const STARTUP_FAILED_TITLE = "DevHub を起動できませんでした";

/** `startingState.ts`. */
export const STATE_REFUSED_TITLE =
	"DevHub の状態ファイルを使用できませんでした";

export const UNCAUGHT_TITLE = "DevHub で予期しないエラーが発生しました";

let installed = false;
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
