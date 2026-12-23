import {
	chmodSync,
	mkdirSync,
	readFileSync,
	rmdirSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { AppendedFile } from "./appendedFile.js";
import {
	flushUnwrittenFiles,
	onUnwrittenFiles,
	REWRITE_MS,
	type Unwritten,
} from "./unwrittenFiles.js";

let said: (readonly Unwritten[])[] = [];

beforeEach(() => {
	said = [];
	vi.useFakeTimers();
	onUnwrittenFiles((files) => said.push([...files.values()]));
});

afterEach(() => {
	vi.useRealTimers();
	flushUnwrittenFiles(() => undefined);
	onUnwrittenFiles(() => undefined);
});

/** A log, and a folder put where it goes: nothing can be written there. */
function log() {
	const path = join(makeTempDir("devhub-appended-"), "made", "log.jsonl");
	return {
		path,
		file: new AppendedFile(path, "したことの記録"),
		read: () => readFileSync(path, "utf8"),
		block: () => mkdirSync(path, { recursive: true }),
		unblock: () => {
			rmdirSync(path);
		},
	};
}

describe("a log kept a line at a time", () => {
	it("has each line at once, privately", () => {
		const { path, file, read } = log();
		file.append("one");
		expect(read()).toBe("one\n");
		chmodSync(path, 0o644);
		file.append("two");
		expect(read()).toBe("one\ntwo\n");
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(file.waiting).toEqual([]);
		expect(said).toEqual([]);
	});

	it("keeps the lines it could not write, says once which are missing, and writes them in order once it can", () => {
		const { file, read, block, unblock } = log();
		block();
		for (const line of ["one", "two", "three"]) file.append(line);
		vi.advanceTimersByTime(REWRITE_MS);
		expect(file.waiting).toEqual(["one", "two", "three"]);
		expect(said).toHaveLength(1);
		expect(said[0]?.[0]?.missing).toMatch(/ 以後の、したことの記録$/u);
		unblock();
		vi.advanceTimersByTime(REWRITE_MS);
		expect(read()).toBe("one\ntwo\nthree\n");
		expect(file.waiting).toEqual([]);
		expect(said).toEqual([said[0], []]);
		file.append("four");
		expect(read()).toBe("one\ntwo\nthree\nfour\n");
	});

	it("puts a line behind the ones that wait, though it could be written now", () => {
		const { path, file, read, block, unblock } = log();
		block();
		file.append("one");
		unblock();
		writeFileSync(path, "zero\n");
		file.append("two");
		expect(read()).toBe("zero\n");
		vi.advanceTimersByTime(REWRITE_MS);
		expect(read()).toBe("zero\none\ntwo\n");
	});

	it("writes what waits as DevHub ends", () => {
		const { file, read, block, unblock } = log();
		block();
		file.append("one");
		unblock();
		flushUnwrittenFiles();
		expect(read()).toBe("one\n");
	});
});
