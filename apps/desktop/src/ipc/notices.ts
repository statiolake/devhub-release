/**
 * What the window's document and main's notice board say to each other: the
 * toasts on screen, and the gestures on them. No model, by design.
 */

import type { Notice, NoticeButton } from "../model/notice.js";
import { family, send, state } from "./calls.js";
import {
	flag,
	oneOf,
	optional,
	recordOf,
	takes,
	text,
	whole,
} from "./takes.js";

/** `general.notice_seconds`, the one setting the notices page reads. */
export interface NoticeSettingsWire {
	/** `0` never hides a toast by itself. */
	readonly hideAfterSeconds: number;
}

/**
 * A notice on screen, as main's notice board says it (`main/shell/noticeBoard.ts`).
 * The page draws these and holds nothing else: what a button does is a
 * closure in main, reached by the entry's `id` and the button's index. Its key and the
 * program's own words stay there.
 */
export interface ToastWire extends Notice<NoticeButton> {
	readonly id: number;
	/**
	 * Bound to a condition (`NoticeBoard.conditions`): on screen exactly
	 * while it holds, so neither the notice time nor a close puts it away.
	 */
	readonly bound: boolean;
	/**
	 * How many times it was said again while it was on screen (the same refused
	 * key pressed again); absent: not once. As it grows the notice moves once
	 * and its time starts anew.
	 */
	readonly again?: number;
}

/**
 * What the person typed into a notice's input, handed to the button they
 * pressed and to nothing else: never drawn back, kept, or journaled.
 */
export interface NoticeTypedWire {
	readonly text: string;
	readonly remember: boolean;
}

/** Why a notice left the screen: the person put it away, or its time was over. */
export type NoticeHidden = "person" | "timeout";

/** The window's own (`ShellBridge.notices`). */
export const NOTICE_CALLS = family(
	"notices",
	{
		/** The toasts on screen, oldest first, whole. */
		onNotices: state<readonly ToastWire[]>(),
		/** How long a toast stays up. */
		onNoticeSettings: state<NoticeSettingsWire>(),
		/**
		 * Button `index` of toast `id` was pressed, with what is typed in its
		 * input when it has one. Main runs it.
		 */
		act: send<(id: number, index: number, typed?: NoticeTypedWire) => void>({
			heard: takes(
				["id", whole],
				["index", whole],
				[
					"typed",
					optional(recordOf<NoticeTypedWire>({ text, remember: flag })),
				],
			),
		}),
		/**
		 * Toast `id` left the screen: the person put it away (×, Escape,
		 * `Cmd+Q Shift+D` is main's own), or its time ran out.
		 */
		hide: send<(id: number, reason: NoticeHidden) => void>({
			heard: takes(["id", whole], ["reason", oneOf("person", "timeout")]),
		}),
		/** The pointer or the keyboard reached toast `id`: it is read. */
		seen: send<(id: number) => void>({ heard: takes(["id", whole]) }),
	},
	"window",
);
