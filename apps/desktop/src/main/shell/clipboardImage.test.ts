import { beforeEach, describe, expect, it, vi } from "vitest";

const written: unknown[] = [];
let decodes = true;

vi.mock("../electron.js", () => ({
	electron: {
		nativeImage: {
			createFromBuffer: (buffer: Buffer) => ({
				buffer,
				isEmpty: () => !decodes,
			}),
		},
		clipboard: {
			write: (items: unknown[]) => {
				written.push(...items);
				return Promise.resolve();
			},
		},
		ClipboardItem: class {
			constructor(readonly items: Record<string, unknown>) {}
		},
	},
}));

const { clipboardPng, writeClipboardImage, MAX_CLIPBOARD_PNG_BYTES } =
	await import("./clipboardImage.js");

const PNG = Uint8Array.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
]);

beforeEach(() => {
	written.length = 0;
	decodes = true;
});

describe("a picture put on the clipboard", () => {
	it("writes a PNG as an image", async () => {
		await writeClipboardImage(PNG);
		expect(written).toHaveLength(1);
		const { items } = written[0] as { items: Record<string, unknown> };
		expect(Object.keys(items)).toEqual(["image/png"]);
		const blob = items["image/png"] as Blob;
		expect(blob.type).toBe("image/png");
		expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([...PNG]);
	});

	it("refuses what is not PNG bytes, and writes nothing", () => {
		expect(() => clipboardPng("iVBORw0KGgo=")).toThrow(/bytes/);
		expect(() => clipboardPng(Uint8Array.from([1, 2, 3]))).toThrow(/PNG/);
		expect(() =>
			clipboardPng(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0, 0, 0, 0, 0])),
		).toThrow(/PNG/);
		const big = new Uint8Array(MAX_CLIPBOARD_PNG_BYTES + 1);
		big.set(PNG);
		expect(() => clipboardPng(big)).toThrow(/too large/);
		expect(written).toEqual([]);
	});

	it("refuses a PNG that does not decode", async () => {
		decodes = false;
		await expect(writeClipboardImage(PNG)).rejects.toThrow(/could not be read/);
		expect(written).toEqual([]);
	});
});
