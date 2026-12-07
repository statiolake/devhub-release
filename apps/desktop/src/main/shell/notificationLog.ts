/**
 * The notification history as main keeps it: the rules are
 * `model/notificationHistory.ts`'s, the file is
 * `<userData>/notification-history.json`, written whole on every change
 * (`storage/jsonFile.ts`). Read once, when it is first asked for.
 */

import {
	decodeNotificationHistory,
	encodeNotificationHistory,
	notificationSent,
	notificationsSeen,
	unseenCount,
	type NotificationEntry,
	type NotificationHistory,
	type NotificationSent,
} from "../../model/notificationHistory.js";
import {
	JsonShapeRefused,
	readJsonFile,
	writeFileAtomic,
} from "../storage/jsonFile.js";

export const NOTIFICATION_HISTORY_FILE = "notification-history.json";

export interface NotificationLogFile {
	load(): NotificationHistory;
	save(history: NotificationHistory): void;
}

/** The file at `path`; a file that does not read is set aside and `refused` said. */
export function notificationLogFile(
	path: string,
	refused: (sentence: string) => void,
): NotificationLogFile {
	return {
		load: () => {
			const read = readJsonFile(
				path,
				(value) =>
					decodeNotificationHistory(value, (why) => new JsonShapeRefused(why)),
				"the notification history starts empty",
			);
			if (read.refused !== undefined) refused(read.refused);
			return read.value ?? [];
		},
		save: (history) => {
			try {
				writeFileAtomic(
					path,
					JSON.stringify(encodeNotificationHistory(history)),
				);
			} catch (error: unknown) {
				console.error(`[devhub] could not write ${path}: ${String(error)}`);
			}
		},
	};
}

export class NotificationLog {
	#history: NotificationHistory = [];
	#loaded = false;

	constructor(private readonly file: NotificationLogFile) {}

	/** Newest first. */
	entries(): NotificationHistory {
		this.#load();
		return this.#history;
	}

	unseen(): number {
		return unseenCount(this.entries());
	}

	/** A notification was sent: kept, unread. */
	sent(sent: NotificationSent): NotificationEntry {
		this.#load();
		const next = notificationSent(this.#history, sent);
		this.#set(next.history);
		return next.entry;
	}

	/** The person saw one (by id) or all; whether anything changed. */
	seen(id?: number): boolean {
		const next = notificationsSeen(this.entries(), id);
		if (next === this.#history) return false;
		this.#set(next);
		return true;
	}

	#set(history: NotificationHistory): void {
		this.#history = history;
		this.file.save(history);
	}

	#load(): void {
		if (this.#loaded) return;
		this.#loaded = true;
		try {
			this.#history = this.file.load();
		} catch (error: unknown) {
			console.error(
				`[devhub] could not read the notification history: ${String(error)}`,
			);
		}
	}
}
