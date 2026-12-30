/**
 * One of the person's settings files, followed: a change made to it outside
 * DevHub waits for their answer (`docs/secrets.md`, "What the settings permit").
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

const SETTINGS_PENDING = "settings_pending";

/**
 * The question of a change that waits, a fact under the file's key
 * (`docs/decisions/settings-reload.md`, record 1, "How it is asked").
 * `undefined`: nothing waits any more.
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
			// Cleared from the history, it is kept there again, read, for as long as the
			// change waits.
			putAway: () => {
				if (!notices.board.holds(key)) ask(whole, true);
			},
			...(quiet ? { quiet: true as const } : {}),
		});
	};
	ask(false, false);
}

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
