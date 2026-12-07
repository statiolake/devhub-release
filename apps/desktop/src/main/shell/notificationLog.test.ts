import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../../model/testTemp.js";
import { NOTIFICATION_HISTORY_LIMIT } from "../../model/notificationHistory.js";
import {
	NOTIFICATION_HISTORY_FILE,
	NotificationLog,
	notificationLogFile,
} from "./notificationLog.js";

function folder(): string {
	return makeTempDir("devhub-notification-log-");
}

function log(path: string, refused: string[] = []): NotificationLog {
	return new NotificationLog(
		notificationLogFile(path, (sentence) => refused.push(sentence)),
	);
}

describe("the notification history main keeps", () => {
	it("survives a restart: entries, order and what was seen", () => {
		const path = join(folder(), NOTIFICATION_HISTORY_FILE);
		const first = log(path);
		const a = first.sent({
			at: 1,
			kind: "escalation",
			title: "!7 Which branch?",
			body: "Task: question",
			link: "devhub:escalation/7",
		});
		first.sent({
			at: 2,
			kind: "finished",
			title: "Reviewer — app",
			body: "Finished",
			link: "devhub:agent/a1",
		});
		expect(first.seen(a.id)).toBe(true);
		expect(first.unseen()).toBe(1);

		const second = log(path);
		expect(second.entries().map((entry) => entry.title)).toEqual([
			"Reviewer — app",
			"!7 Which branch?",
		]);
		expect(second.unseen()).toBe(1);
		expect(second.seen()).toBe(true);
		expect(second.seen()).toBe(false);
		expect(log(path).unseen()).toBe(0);
	});

	it("writes no more than the bound", () => {
		const path = join(folder(), NOTIFICATION_HISTORY_FILE);
		const one = log(path);
		for (let at = 0; at < NOTIFICATION_HISTORY_LIMIT + 3; at += 1)
			one.sent({ at, kind: "message", title: "DevHub", body: String(at) });
		const written = JSON.parse(readFileSync(path, "utf8")) as {
			entries: unknown[];
		};
		expect(written.entries).toHaveLength(NOTIFICATION_HISTORY_LIMIT);
		expect(log(path).entries()).toHaveLength(NOTIFICATION_HISTORY_LIMIT);
	});

	it("starts empty without a file, and sets aside one that does not read", () => {
		const dir = folder();
		expect(log(join(dir, "absent.json")).entries()).toEqual([]);
		const path = join(dir, NOTIFICATION_HISTORY_FILE);
		writeFileSync(path, "{ not json");
		const refused: string[] = [];
		const broken = log(path, refused);
		expect(broken.entries()).toEqual([]);
		expect(refused).toHaveLength(1);
		expect(refused[0]).toContain(".corrupt");
		broken.sent({ at: 1, kind: "message", title: "DevHub", body: "hi" });
		expect(log(path).entries()).toHaveLength(1);
	});
});
