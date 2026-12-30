import {
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { RunPictures } from "./runPictures.js";

const one = new AbortController().signal;
const bytes = Buffer.from("picture");

afterEach(() => {
	vi.useRealTimers();
});

describe("a picture of a page nothing is kept of", () => {
	it("is the person's alone to read, in a folder of the run's", () => {
		const place = makeTempDir("devhub-run-");
		const path = new RunPictures("/profile", place).write("a.jpg", bytes, one);
		expect(dirname(dirname(path))).toBe(place);
		expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	it("goes with its comment, with its container, a day after it was handed over, and at quit", () => {
		vi.useFakeTimers();
		const place = makeTempDir("devhub-run-");
		const pictures = new RunPictures("/profile", place);
		const container = new AbortController();
		const write = (name: string, of = one) => pictures.write(name, bytes, of);
		const removed = write("removed.jpg");
		pictures.remove(removed);
		expect(existsSync(removed)).toBe(false);
		const ended = write("ended.jpg", container.signal);
		const stays = write("stays.jpg");
		container.abort();
		expect([existsSync(ended), existsSync(stays)]).toEqual([false, true]);
		const sent = write("sent.jpg");
		pictures.goesIn(sent, 1000);
		vi.advanceTimersByTime(999);
		expect(existsSync(sent)).toBe(true);
		vi.advanceTimersByTime(1);
		expect([existsSync(sent), existsSync(stays)]).toEqual([false, true]);
		pictures.end();
		expect(readdirSync(place)).toEqual([]);
	});

	it("goes at the next start of its profile when the run crashed, and nothing else does", () => {
		const place = makeTempDir("devhub-run-");
		const crashed = new RunPictures("/profile", place).write(
			"a.jpg",
			bytes,
			one,
		);
		const elsewhere = new RunPictures("/other", place).write(
			"a.jpg",
			bytes,
			one,
		);
		const kept = join(place, "kept");
		mkdirSync(kept);
		writeFileSync(join(kept, "a"), "");
		symlinkSync(kept, `${dirname(crashed)}x`);
		new RunPictures("/profile", place);
		expect(existsSync(crashed)).toBe(false);
		expect(existsSync(elsewhere)).toBe(true);
		expect(existsSync(join(kept, "a"))).toBe(true);
	});

	it("is written again after the system cleared the folder", () => {
		const place = makeTempDir("devhub-run-");
		const pictures = new RunPictures("/profile", place);
		const folder = dirname(pictures.write("a.jpg", bytes, one));
		rmSync(folder, { recursive: true });
		const again = pictures.write("b.jpg", bytes, one);
		expect(existsSync(again)).toBe(true);
		expect(statSync(folder).mode & 0o777).toBe(0o700);
	});

	it("is written in no folder that is not the run's own", () => {
		const place = makeTempDir("devhub-run-");
		const pictures = new RunPictures("/profile", place);
		const folder = dirname(pictures.write("a.jpg", bytes, one));
		pictures.end();
		const elsewhere = join(place, "elsewhere");
		mkdirSync(elsewhere);
		symlinkSync(elsewhere, folder);
		expect(() =>
			new RunPictures("/profile", place).write("a.jpg", bytes, one),
		).toThrow(/EEXIST/u);
		expect(readdirSync(elsewhere)).toEqual([]);
	});
});
