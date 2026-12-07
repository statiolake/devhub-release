import { describe, expect, it } from "vitest";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	keepPictures,
	pictureFolder,
	pictureUploads,
	picturesByPath,
	readPersonPicture,
	releaseFolders,
} from "./personPictures.js";
import { MAX_FILE, MAX_TOTAL } from "./attachments.js";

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
		const folder = pictureFolder(root, { kind: "escalation", id: 12 });
		expect(folder).toBe(join(root, "escalations", "12"));
		expect(pictureFolder(root, { kind: "task", id: 3 })).toBe(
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
		).toThrow(/logo\.svg is not a PNG, JPEG, GIF or WebP/u);
		expect(() =>
			keepPictures(folder, "i", [
				{ name: "big.png", bytes: png(MAX_FILE + 1) },
			]),
		).toThrow(/big\.png is .* at most/u);
		const third = png(Math.ceil(MAX_TOTAL / 3) + 1);
		expect(() =>
			keepPictures(folder, "i", [
				{ name: "a.png", bytes: third },
				{ name: "b.png", bytes: third },
				{ name: "c.png", bytes: third },
			]),
		).toThrow(/one message carries at most/u);
		expect(() => readdirSync(folder)).toThrow();
	});

	it("is read when its words are sent: a copy gone fails loudly", () => {
		const root = mkdtempSync(join(tmpdir(), "pictures-"));
		const [path] = keepPictures(root, "i", [{ name: "a.png", bytes: PNG }]);
		rmSync(path!);
		expect(() => readPersonPicture(path!)).toThrow(/could not be read/u);
	});

	it("checks what a page sent: a name and its own bytes", () => {
		expect(pictureUploads(undefined)).toEqual([]);
		expect(pictureUploads([{ name: "a.png", bytes: PNG }])).toEqual([
			{ name: "a.png", bytes: PNG },
		]);
		expect(() => pictureUploads([{ name: "a.png", bytes: "iVBOR" }])).toThrow(
			/picture 1 is not a name and its bytes/u,
		);
		expect(() => pictureUploads("a.png")).toThrow(/not a list/u);
	});

	it("are named by their paths to a terminal agent", () => {
		expect(picturesByPath("見て", [])).toBe("見て");
		expect(picturesByPath("見て", ["/k/a.png"])).toBe(
			"見て\n\nマスターの添付画像 (このマシンのファイル。開いて見ること):\n- /k/a.png",
		);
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
