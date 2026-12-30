import {
	existsSync,
	mkdirSync,
	readdirSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../model/temp.testKit.js";
import { inTemporaryFolder, ownTemporaryPlace } from "./temporaryFolder.js";

/** A folder a DevHub was killed in, with a file left in it. */
function leftIn(own: string): string {
	const left = join(own, "temporary", "browser-store-1");
	mkdirSync(left, { recursive: true });
	writeFileSync(join(left, "Cookies"), "of the person");
	return left;
}

describe("a temporary folder", () => {
	it("is under DevHub's own, the person's alone, and gone as its work ends or fails", async () => {
		const own = makeTempDir("devhub-temporary-");
		ownTemporaryPlace(own);
		let made = "";
		const answer = await inTemporaryFolder("voice", (directory) => {
			made = directory;
			for (const folder of [directory, dirname(directory)])
				expect(statSync(folder).mode & 0o777).toBe(0o700);
			writeFileSync(join(directory, "recording.wav"), "");
			return Promise.resolve("done");
		});
		expect(answer).toBe("done");
		expect(dirname(made)).toBe(join(own, "temporary"));
		await expect(
			inTemporaryFolder("voice", () => Promise.reject(new Error("no"))),
		).rejects.toThrow("no");
		expect(readdirSync(dirname(made))).toEqual([]);
	});

	it("left by a killed DevHub is gone after a start", () => {
		const own = makeTempDir("devhub-temporary-");
		const left = leftIn(own);
		ownTemporaryPlace(own);
		expect(existsSync(left)).toBe(false);
	});

	it("in use is not touched by the start of another profile's DevHub", async () => {
		const own = makeTempDir("devhub-temporary-");
		const others = makeTempDir("devhub-temporary-");
		ownTemporaryPlace(own);
		await inTemporaryFolder("slides", (directory) => {
			writeFileSync(join(directory, "slides.html"), "");
			ownTemporaryPlace(others);
			expect(readdirSync(directory)).toEqual(["slides.html"]);
			return Promise.resolve();
		});
	});

	it("goes with a DevHub that ends in the middle of its work", async () => {
		const own = makeTempDir("devhub-temporary-");
		const ends = ownTemporaryPlace(own);
		await inTemporaryFolder("voice", (directory) => {
			ends();
			expect(existsSync(directory)).toBe(false);
			return Promise.resolve();
		});
	});
});
