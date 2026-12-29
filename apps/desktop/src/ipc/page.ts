/** What every page of DevHub's has, whatever else it has. */

import {
	APP_ERROR_ACTIONS,
	APP_ERROR_MODULES,
	type AppErrorCode,
	type AppError,
} from "../model/appError.js";
import { APP_ERROR_SUMMARY } from "../model/failureCatalogue.js";
import { family, send, state } from "./calls.js";
import {
	finite,
	listOf,
	oneOf,
	optional,
	recordOf,
	type Take,
	takes,
	text,
} from "./takes.js";
import type { ShellPalette } from "../model/palette.js";

/** A failure as a page raises it. */
const appError: Take<AppError> = recordOf<AppError>({
	secret: optional(text),
	actions: listOf(oneOf(...APP_ERROR_ACTIONS)),
	code: oneOf(...(Object.keys(APP_ERROR_SUMMARY) as AppErrorCode[])),
	detail: (given, what) =>
		given === null ? null : optional(text)(given, what),
	atRow: optional(text),
	technical: optional(text),
	module: oneOf(...APP_ERROR_MODULES),
	runtimeVersion: text,
	summary: text,
	titled: optional(oneOf(true)),
	timestampMs: finite,
	reported: optional(oneOf(true)),
});

export const PAGE_CALLS = family("page", {
	/**
	 * Say that a failure *began on this page*, so main can journal it and
	 * publish it to the page that draws failures.
	 *
	 * A page raises only what originated in it — its root handler's `error`
	 * and `unhandledrejection`, and the intents it started. Nothing comes
	 * back: main draws it on the `toasts` page, which draws only what main's
	 * notice board holds (`main/shell/noticeBoard.ts`).
	 * The Settings, Task Manager and Token Manager windows draw what their
	 * root handler catches themselves, where the person is looking, and raise
	 * only a crash of the page (`PageBoundary`); what they raise is drawn on
	 * the shell window's notices like any other page's.
	 *
	 * It answers nothing, and it cannot: a call that could reject would raise
	 * its own rejection through the very root handler that calls this, which is
	 * the same loop by another route. Telling main is not asking it.
	 */
	raiseFailure: send<(error: AppError) => void>({
		heard: takes(["error", appError]),
	}),
	/**
	 * The colours of the Workbench's theme, which DevHub's chrome wears too.
	 *
	 * Every page is served wearing the last palette main persisted, and this is
	 * what keeps it current. Separate from the appearance, and not folded into
	 * it, because it has a different source: appearance is what the person
	 * wrote in `settings.toml`, and this is what the Workbench is wearing. A
	 * config that will not parse must not take the window's colours down with
	 * it.
	 */
	onTheme: state<ShellPalette>({ phone: "hears" }),
});

/**
 * What a page of a window of DevHub's own (the main window's document,
 * Settings, the Task Manager, the Token Manager) hears of that window.
 */
export const WINDOW_KEY_CALLS = family(
	"windowKey",
	{
		/**
		 * Whether the page's window is the key one. Its window's own focus and
		 * not the page's: the page also loses the focus to a web page beside it
		 * in the same window, which is still the key one.
		 */
		onWindowKey: state<boolean>(),
	},
	"page",
);
