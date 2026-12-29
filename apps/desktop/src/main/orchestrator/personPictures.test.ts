import { taskId, escalationId } from "../../model/orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	keepPictures,
	keepUnsent,
	pictureFolder,
	readPersonPicture,
	releaseFolders,
	releaseUnsent,
} from "./personPictures.js";
import { MAX_FILE } from "./attachments.js";
import { MESSAGE_PICTURES_BYTES } from "../../model/messagePictures.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 2]);
/** A PNG of `size` bytes. */
function png(size: number): Uint8Array {
	const bytes = new Uint8Array(size);
	bytes.set(PNG);
	return bytes;
}
const SVG = new TextEncoder().encode(
	'<svg xmlns="http://www.w3.org/2000/svg"/>',
);

describe("the person's pictures, kept once", () => {
	it("are written into the folder of what they are about, named by their bytes' kind", () => {
		const root = mkdtempSync(join(tmpdir(), "pictures-"));
		const folder = pictureFolder(root, {
			kind: "escalation",
			id: escalationId(12),
		});
		expect(folder).toBe(join(root, "escalations", "12"));
		expect(pictureFolder(root, { kind: "task", id: taskId(3) })).toBe(
			join(root, "tasks", "3"),
		);
		// A phone's photo may come with any name: the bytes say what it is.
		const paths = keepPictures(folder, "answer-5", [
			{ name: "shot.png", bytes: PNG },
			{ name: "photo", bytes: JPEG },
		]);
		expect(paths).toEqual([
			join(folder, "answer-5-1.png"),
			join(folder, "answer-5-2.jpg"),
		]);
		// Never over a copy already there.
		expect(
			keepPictures(folder, "answer-5", [{ name: "x", bytes: PNG }]),
		).toEqual([join(folder, "answer-5-1-2.png")]);
		const read = readPersonPicture(paths[1]!);
		expect(read).toEqual({
			mediaType: "image/jpeg",
			source: { kind: "data", base64: Buffer.from(JPEG).toString("base64") },
			label: "answer-5-2.jpg",
		});
	});

	it("refuse what a model does not read as an image, or too much, writing nothing", () => {
		const root = mkdtempSync(join(tmpdir(), "pictures-"));
		const folder = join(root, "tasks", "1");
		expect(() =>
			keepPictures(folder, "i", [
				{ name: "ok.png", bytes: PNG },
				{ name: "logo.svg", bytes: SVG },
			]),
		).toThrow(/logo\.svg は PNG、JPEG、GIF、WebP の画像ではありません/u);
		expect(() =>
			keepPictures(folder, "i", [
				{ name: "big.png", bytes: png(MAX_FILE + 1) },
			]),
		).toThrow(/big\.png は .* です。画像は 1 枚 .* までです/u);
		const third = png(Math.ceil(MESSAGE_PICTURES_BYTES / 3) + 1);
		expect(() =>
			keepPictures(folder, "i", [
				{ name: "a.png", bytes: third },
				{ name: "b.png", bytes: third },
				{ name: "c.png", bytes: third },
			]),
		).toThrow(
			/合わせて 25\.1 MB あり、c\.png が入りません（.*25 MB まで）。.*外すか、小さくして/u,
		);
		expect(() => readdirSync(folder)).toThrow();
		// Words never sent go in no message: their pictures are all kept.
		expect(
			keepUnsent(root, taskId(1), [
				{ name: "a.png", bytes: third },
				{ name: "b.png", bytes: third },
				{ name: "c.png", bytes: third },
			]),
		).toHaveLength(3);
	});

	it("is read when its words are sent: a copy gone fails loudly", () => {
		const root = mkdtempSync(join(tmpdir(), "pictures-"));
		const [path] = keepPictures(root, "i", [{ name: "a.png", bytes: PNG }]);
		rmSync(path!);
		expect(() => readPersonPicture(path!)).toThrow(/を読めませんでした/u);
	});
});

describe("the subjects' folders, let go with their subjects", () => {
	it("removes a closed task's and a let-go escalation's folder, and leaves the rest and what is not DevHub's", () => {
		const root = mkdtempSync(join(tmpdir(), "devhub-release-"));
		for (const folder of [
			"tasks/1",
			"tasks/2",
			"escalations/3",
			"escalations/4",
			"escalations/notes",
		]) {
			mkdirSync(join(root, folder), { recursive: true });
			writeFileSync(join(root, folder, "x.png"), "x");
		}
		const removed = releaseFolders(
			root,
			(subject) =>
				(subject.kind === "task" && subject.id === 2) ||
				(subject.kind === "escalation" && subject.id === 4),
		);
		expect(removed).toEqual([
			join(root, "tasks/1"),
			join(root, "escalations/3"),
		]);
		expect(readdirSync(join(root, "tasks"))).toEqual(["2"]);
		expect(readdirSync(join(root, "escalations")).sort()).toEqual([
			"4",
			"notes",
		]);
		rmSync(root, { recursive: true });
	});
});

describe("the pictures of words never sent", () => {
	it("are kept 30 days, and what else is in their folder is left", () => {
		const root = mkdtempSync(join(tmpdir(), "devhub-unsent-"));
		const now = Date.now();
		expect(releaseUnsent(root, now)).toEqual([]);
		const folder = join(root, "unsent");
		const [old] = keepUnsent(root, taskId(1), [{ name: "a", bytes: PNG }]);
		keepUnsent(root, taskId(2), [{ name: "b", bytes: PNG }]);
		const theirs = join(folder, "notes.png");
		writeFileSync(theirs, PNG);
		const past = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000);
		for (const path of [old!, theirs]) utimesSync(path, past(31), past(31));
		const kept = join(folder, "task-2-1.png");
		utimesSync(kept, past(29), past(29));
		expect(releaseUnsent(root, now)).toEqual([old]);
		expect(readdirSync(folder).sort()).toEqual(["notes.png", "task-2-1.png"]);
		rmSync(root, { recursive: true });
	});
});
