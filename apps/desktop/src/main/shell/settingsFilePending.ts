/**
 * One of the person's settings files, followed: a change made to it outside
 * DevHub waits for their answer (`docs/decisions/settings-reload.md`).
 */

import { basename } from "node:path";
import {
	KEEP_LABEL,
	pendingFits,
	pendingWords,
	RELOAD_LABEL,
	SHOW_ALL_LABEL,
	type PendingChange,
} from "../../model/pendingChange.js";
import { HeldFile, type HeldFileOptions } from "./heldFile.js";
import { runs } from "./lifecycle.js";
import type { Notices } from "./notices.js";
import { watchSettingsFile } from "./runningSettings.js";

/** A settings file changed outside DevHub waits for the person: `settings_pending:<file>`. */
const SETTINGS_PENDING = "settings_pending";

/**
 * One of the person's settings files (`settings.toml`,
 * `editor-settings.toml`, `commands.ts`) was changed outside DevHub, and
 * the change waits for their answer (`docs/decisions/settings-reload.md`):
 * the one question, a fact under the file's key for as long as it waits,
 * with the diff and the two answers. 「今の設定のまま」 puts the notice
 * away and changes nothing: the question stays in the notification
 * history, its buttons pressable, until it is answered or the file is
 * put back (a history the person clears keeps it, read: it is still
 * unanswered). `undefined`: nothing waits any more.
 *
 * 「再読み込み」 is offered only beside the whole diff: one too long to
 * show at first offers 「差分をすべて表示」 instead, which says it whole,
 * with the answer. A new diff is a new question, on screen again, never
 * an update of one the person may have put away.
 */
export function settingsFilePending(
	notices: Notices,
	file: string,
	change: PendingChange | undefined,
	accept: HeldFile["accept"],
): void {
	const key = `${SETTINGS_PENDING}:${file}`;
	notices.resolve(key);
	if (change === undefined) return;
	const ask = (whole: boolean, quiet: boolean): void => {
		const id = notices.report({
			key,
			kind: SETTINGS_PENDING,
			level: "info",
			...pendingWords(file, change.lines, whole),
			actions: [
				{
					label: KEEP_LABEL,
					run: () => {
						notices.board.hide(id, "person");
					},
				},
				whole || pendingFits(change.lines)
					? { label: RELOAD_LABEL, run: () => accept(change.revision) }
					: {
							label: SHOW_ALL_LABEL,
							run: () => {
								notices.resolve(key);
								ask(true, false);
							},
						},
			],
			// Put away, it stands; cleared from the history, it is kept
			// there again, read, for as long as the change waits.
			putAway: () => {
				if (!notices.board.holds(key)) ask(whole, true);
			},
			...(quiet ? { quiet: true as const } : {}),
		});
	};
	ask(false, false);
}

/**
 * One of the files DevHub runs on beside `settings.toml`
 * (`editor-settings.toml`, `commands.ts`), read now and held (`HeldFile`):
 * followed until DevHub quits, what waits of it asked as `settings.toml`'s
 * is.
 */
export function heldSettingsFile(
	notices: Notices,
	options: Omit<HeldFileOptions, "pending">,
): HeldFile {
	const { file } = options;
	const held = new HeldFile({
		...options,
		pending: (change) => {
			settingsFilePending(notices, file, change, (revision) =>
				held.accept(revision),
			);
		},
	});
	const stop = watchSettingsFile(file, () => held.check());
	runs({ stopping: [{ name: `stop following ${basename(file)}`, run: stop }] });
	return held;
}
