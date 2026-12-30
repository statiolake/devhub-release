/**
 * What the window's document and main's notice board say to each other: the
 * toasts on screen, and the gestures on them.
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

export interface NoticeSettingsWire {
	/** `general.notice_seconds`; `0` never hides a toast by itself. */
	readonly hideAfterSeconds: number;
}

/**
 * The page draws these and holds nothing else: a button is reached by the
 * entry's `id` and its index (`main/shell/noticeBoard.ts`). Its key and the
 * program's own words stay in main.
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

export type NoticeHidden = "person" | "timeout";

export const NOTICE_CALLS = family(
	"notices",
	{
		/** Oldest first, whole. */
		onNotices: state<readonly ToastWire[]>(),
		onNoticeSettings: state<NoticeSettingsWire>(),
		/** Button `index` of toast `id` was pressed: main runs it. */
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
		 * `dismiss_alert` is main's own), or its time ran out.
		 */
		hide: send<(id: number, reason: NoticeHidden) => void>({
			heard: takes(["id", whole], ["reason", oneOf("person", "timeout")]),
		}),
		/** The pointer or the keyboard reached toast `id`: it is read. */
		seen: send<(id: number) => void>({ heard: takes(["id", whole]) }),
	},
	"window",
);
