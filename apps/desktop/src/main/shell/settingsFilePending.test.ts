/**
 * A settings file changed outside DevHub (`settingsFilePending.ts`): asked
 * once, answered by its two buttons, over when nothing waits; and one that is
 * followed until DevHub quits.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { tomlChanges } from "../../model/settingsDiff.js";
import {
	KEEP_LABEL,
	PENDING_LINES_SHOWN,
	RELOAD_LABEL,
	SHOW_ALL_LABEL,
} from "../../model/pendingChange.js";
import { quietNotices } from "./notices.testKit.js";
import type { RunningPart } from "./lifecycle.js";
import { SETTINGS_SETTLE_MS } from "./runningSettings.js";
import {
	heldSettingsFile,
	settingsFilePending,
} from "./settingsFilePending.js";

/** What the test's DevHub was told runs. */
const running = vi.hoisted(() => [] as RunningPart[]);
vi.mock(import("./lifecycle.js"), async (original) => ({
	...(await original()),
	runs: (part) => {
		running.push(part);
	},
}));

const FILE = "settings.toml";
const KEY = `settings_pending:${FILE}`;

function world() {
	const notices = quietNotices();
	const accept = vi.fn(() => Promise.resolve(true));
	const asks = (lines: readonly string[]) => {
		settingsFilePending(
			notices,
			FILE,
			{ file: FILE, revision: "r1", lines },
			accept,
		);
	};
	const buttons = () =>
		notices.board.history()[0]?.actions?.map((one) => one.label);
	return { notices, accept, asks, buttons };
}

describe("a change that waits", () => {
	it("is one question with its diff, and is over when nothing waits", () => {
		const { notices, accept, asks, buttons } = world();
		asks(["a: 1 → 2"]);
		expect(notices.board.holds(KEY)).toBe(true);
		expect(buttons()).toEqual([KEEP_LABEL, RELOAD_LABEL]);
		settingsFilePending(notices, FILE, undefined, accept);
		expect(notices.board.holds(KEY)).toBe(false);
		expect(accept).not.toHaveBeenCalled();
	});

	it("too long to show at first is shown whole before it can be accepted", () => {
		const { asks, buttons } = world();
		asks(Array.from({ length: PENDING_LINES_SHOWN + 1 }, (_, i) => String(i)));
		expect(buttons()).toEqual([KEEP_LABEL, SHOW_ALL_LABEL]);
	});
});

describe("a file DevHub runs on beside settings.toml", () => {
	const directory = makeScratchDir("settings-file");
	const file = join(directory, "editor-settings.toml");
	const key = `settings_pending:${file}`;
	const quit = async () => {
		for (const part of running.splice(0))
			for (const step of part.stopping ?? []) await step.run();
	};
	afterEach(async () => {
		await quit();
		removeScratchDir(directory);
	});

	it("is followed: its change is asked about, until DevHub quits", async () => {
		writeFileSync(file, "a = 1\n");
		const notices = quietNotices();
		const applied = vi.fn();
		const held = heldSettingsFile(notices, {
			file,
			diff: tomlChanges,
			applied,
		});
		writeFileSync(file, "a = 2\n");
		await expect.poll(() => notices.board.holds(key)).toBe(true);
		expect(held.text()).toBe("a = 1\n");
		expect(applied).not.toHaveBeenCalled();
		await held.accept(held.pending!.revision);
		expect(held.text()).toBe("a = 2\n");
		expect(notices.board.holds(key)).toBe(false);
		expect(running.map((part) => part.stopping?.[0]?.name)).toEqual([
			"stop following editor-settings.toml",
		]);
		await quit();
		writeFileSync(file, "a = 3\n");
		await new Promise((settled) => setTimeout(settled, 3 * SETTINGS_SETTLE_MS));
		expect(notices.board.holds(key)).toBe(false);
	});
});
