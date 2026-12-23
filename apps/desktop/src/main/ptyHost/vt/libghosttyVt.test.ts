import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { LibGhosttyVt, type VtFrame, type VtPane } from "./libghosttyVt.js";

const WASM = fileURLToPath(
	new URL("../../../../vendor/libghostty-vt/ghostty-vt.wasm", import.meta.url),
);

let lib: LibGhosttyVt;
beforeAll(async () => {
	lib = await LibGhosttyVt.load(readFileSync(WASM));
});

const enc = (text: string) => new TextEncoder().encode(text);
const rowText = (frame: VtFrame, y: number) =>
	frame.dirty
		.find((row) => row.y === y)
		?.cells.join("")
		.trimEnd();

function pane(cols = 20, rows = 4): VtPane {
	return lib.open(cols, rows, 100);
}

describe("libghostty-vt binding", () => {
	it("loads the vendored build and says which it is", () => {
		expect(lib.version).toBe("1.0.0");
	});

	it("reads every row on the first read, then only what changed", () => {
		const p = pane();
		p.write(enc("hello\r\nworld"));
		const first = p.read();
		expect(first.full).toBe(true);
		expect(rowText(first, 0)).toBe("hello");
		expect(rowText(first, 1)).toBe("world");
		expect(first.cursor).toMatchObject({ x: 5, y: 1, visible: true });
		p.write(enc("!"));
		const second = p.read();
		expect(second.full).toBe(false);
		expect(second.dirty.map((row) => row.y)).toEqual([1]);
		expect(rowText(second, 1)).toBe("world!");
		expect(p.read().dirty).toEqual([]);
		p.dispose();
	});

	it("lays graphemes out as tmux does: a skin-toned emoji, a ZWJ family and a flag are two cells", () => {
		const p = pane();
		p.write(enc("👍🏽|👨‍👩‍👧|🇯🇵|é|"));
		const row = p.read(true).dirty[0];
		expect(row.cells.slice(0, 11)).toEqual([
			"👍🏽",
			"",
			"|",
			"👨‍👩‍👧",
			"",
			"|",
			"🇯🇵",
			"",
			"|",
			"e\u0301",
			"|",
		]);
		// A reset (`ESC c`) turns mode 2027 off; the binding turns it on again.
		p.write(enc("\x1bc👍🏽|"));
		expect(p.read(true).dirty[0].cells.slice(0, 3)).toEqual(["👍🏽", "", "|"]);
		// So does `DECRST 2027`, wherever a chunk ends in it.
		p.write(enc("\r\x1b[K\x1b[?20"));
		p.write(enc("27l👍🏽|"));
		expect(p.read(true).dirty[0].cells.slice(0, 3)).toEqual(["👍🏽", "", "|"]);
		p.dispose();
	});

	it("interns styles: default cells are 0, the same look is one id", () => {
		const p = pane();
		p.setColors({
			foreground: 0xd0d0d0,
			background: 0x101010,
			palette: Array.from({ length: 256 }, (_, i) => i),
		});
		p.write(enc("a\x1b[1;31mb\x1b[38;2;1;2;3;4mc\x1b[0m\x1b[1;31md"));
		const frame = p.read();
		const styles = new Map(frame.styles);
		const ids = Array.from(frame.dirty[0].styles.subarray(0, 4));
		expect(ids[0]).toBe(0);
		expect(ids[1]).toBe(ids[3]);
		expect(styles.get(ids[1])).toEqual({ fg: 1, bold: true });
		expect(styles.get(ids[2])).toEqual({
			fg: 0x010203,
			bold: true,
			underline: 1,
		});
		p.dispose();
	});

	it("follows the modes a program sets", () => {
		const p = pane();
		expect(p.alternateScreen).toBe(false);
		p.write(enc("\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?2004h"));
		expect(p.alternateScreen).toBe(true);
		expect(p.mode(1002)).toBe(true);
		expect(p.mode(1006)).toBe(true);
		expect(p.mode(2004)).toBe(true);
		expect(p.mode(1003)).toBe(false);
		p.dispose();
	});

	it("resizes, and a resize is read as a full frame", () => {
		const p = pane();
		p.write(enc("abc"));
		p.read();
		p.resize(10, 3);
		const frame = p.read();
		expect(frame).toMatchObject({ cols: 10, rows: 3 });
		expect(frame.dirty).toHaveLength(3);
		expect(frame.dirty[0].cells).toHaveLength(10);
		p.dispose();
	});

	it("keeps the scrollback it is asked for", () => {
		const p = lib.open(80, 5, 1000);
		for (let i = 0; i < 1500; i++) p.write(enc(`line ${String(i)}\r\n`));
		// Pruned a page at a time, so somewhat under the limit.
		expect(p.scrollbackRows).toBeGreaterThanOrEqual(750);
		expect(p.scrollbackRows).toBeLessThanOrEqual(1100);
		p.dispose();
	});
});

describe("libghostty-vt binding: its own scrollback", () => {
	it("shows the history when scrolled up, and output where it stands", () => {
		const p = pane(20, 3);
		p.write(
			enc(
				Array.from({ length: 10 }, (_, i) => `line ${String(i)}`).join("\r\n"),
			),
		);
		expect(rowText(p.read(true), 2)).toBe("line 9");
		const bottom = p.read(true);
		expect(bottom.back).toBe(0);
		p.scroll(-4);
		const up = p.read(true);
		expect(rowText(up, 0)).toBe("line 3");
		expect(rowText(up, 2)).toBe("line 5");
		// Where the view is, for a view made again to be put back there
		// (`keptViews.ts`): its first row, and the rows under the screen.
		expect(up.top).toBe((bottom.top ?? 0) - 4);
		expect(up.back).toBe(4);
		p.scroll("bottom");
		expect(rowText(p.read(true), 2)).toBe("line 9");
	});

	it("reads a row of the history as the screen read it", () => {
		const p = pane(12, 3);
		p.write(
			enc(
				"a\u0301 👨‍👩‍👧 状態 \x1b[44m \x1b[0m\x1b[1;31mx\x1b[0m\r\n1234567890a漢字",
			),
		);
		const shown = p.read(true).dirty;
		p.write(enc("\r\n\r\n\r\n\r\n"));
		expect(p.viewport.top).toBeGreaterThan(2);
		for (const { y, cells } of shown)
			expect(p.screenRow(y)?.cells).toEqual(cells);
		// The wide character that did not fit is on the next row.
		expect(p.screenRow(1)?.wrapped).toBe(true);
		expect(p.screenRow(2)?.cells.slice(0, 2)).toEqual(["漢", ""]);
		expect(p.screenRow(p.screenRows)).toBeUndefined();
		p.dispose();
	});

	it("reads the rows under the screen and leaves the view where it was", () => {
		const p = pane(20, 3);
		p.write(
			enc(
				Array.from({ length: 10 }, (_, i) => `line ${String(i)}`).join("\r\n"),
			),
		);
		p.read(true);
		p.scroll(-4);
		const at = p.viewport;
		const below = p.rowsBelow(2);
		expect(below.map((row) => [row.y, row.cells.join("").trimEnd()])).toEqual([
			[3, "line 6"],
			[4, "line 7"],
		]);
		expect(p.viewport).toEqual(at);
		expect(rowText(p.read(true), 0)).toBe("line 3");
		// One row up from the bottom: only that row is under it, and the view
		// comes back up from the bottom it went to.
		p.scroll(3);
		const one = p.viewport;
		expect(one.back).toBe(1);
		expect(p.rowsBelow(2).map((row) => row.cells.join("").trimEnd())).toEqual([
			"line 9",
		]);
		expect(p.viewport).toEqual(one);
		p.scroll("bottom");
		expect(p.rowsBelow(2)).toEqual([]);
		p.dispose();
	});
});

describe("libghostty-vt binding: a screen cleared whole", () => {
	/** Every row kept, trailing blanks dropped, and how many are history. */
	const kept = (p: VtPane) => {
		const rows = Array.from({ length: p.screenRows }, (_, y) =>
			(p.screenRow(y)?.cells.join("") ?? "").trimEnd(),
		);
		while (rows.at(-1) === "") rows.pop();
		return { history: p.scrollbackRows, rows, cursor: p.cursor };
	};
	const fed = (text: string, size: number) => {
		const p = lib.open(60, 10, 100);
		const bytes = enc(text);
		for (let i = 0; i < bytes.length; i += size)
			p.write(bytes.subarray(i, i + size));
		const what = kept(p);
		p.dispose();
		return what;
	};

	// Expected: what tmux 3.7c, its options at their defaults, holds after the
	// same bytes in a 60×10 pane (`history_size`, `capture-pane -S -`, the
	// cursor).
	it.each<[string, string, number, string[], [number, number]]>([
		[
			"ED 0 from home (Ctrl+L under tmux's terminfo)",
			"a\r\nb\r\nc\x1b[H\x1b[Jz",
			3,
			["a", "b", "c", "z"],
			[1, 0],
		],
		[
			"ED 2 from home (under xterm's)",
			"a\r\nb\r\nc\x1b[H\x1b[2Jz",
			3,
			["a", "b", "c", "z"],
			[1, 0],
		],
		[
			"ED 2 where the cursor is, which stays there",
			"a\r\nb\r\nc\x1b[2Jz",
			3,
			["a", "b", "c", "", "", " z"],
			[2, 2],
		],
		[
			"ED 2 with the cursor placed by a scroll region (DECOM)",
			"a\r\nb\r\nc\r\nd\x1b[2;4r\x1b[?6h\x1b[2;3H\x1b[2Jz\x1b[Hq",
			4,
			["a", "b", "c", "d", "", "q", "  z"],
			[1, 1],
		],
		[
			"a second clear, of a blank screen",
			"a\r\nb\x1b[H\x1b[2J\x1b[H\x1b[2Jz",
			2,
			["a", "b", "z"],
			[1, 0],
		],
		[
			"ED 0 not from home: part of the screen",
			"a\r\nb\r\nc\x1b[2;1H\x1b[Jz",
			0,
			["a", "z"],
			[1, 1],
		],
		[
			"the history erased after (ED 3, `clear`)",
			"a\r\nb\x1b[H\x1b[2J\x1b[3Jz",
			0,
			["z"],
			[1, 0],
		],
		[
			"the alternate screen, which has no history",
			"a\r\nb\x1b[?1049h\x1b[Hx\r\ny\x1b[H\x1b[2J\x1b[?1049lz",
			0,
			["a", "bz"],
			[2, 1],
		],
	])("keeps what tmux keeps: %s", (_, text, history, rows, [x, y]) => {
		const expected = { history, rows, cursor: { x, y } };
		expect(fed(text, Infinity)).toEqual(expected);
		// Wherever the output is cut into chunks.
		expect(fed(text, 1)).toEqual(expected);
	});

	it("drops a sequence cut in two with the screen it belonged to", () => {
		const p = pane();
		p.write(enc("a\x1b[2"));
		p.reset();
		p.write(enc("Jb"));
		expect(kept(p).rows).toEqual(["Jb"]);
		p.dispose();
	});
});

describe("the committed module", () => {
	it("is the build BUILD.json records", async () => {
		const { createHash } = await import("node:crypto");
		const record = JSON.parse(
			readFileSync(
				new URL("../../../../vendor/libghostty-vt/BUILD.json", import.meta.url),
				"utf8",
			),
		) as { tag: string; sha256: string; bytes: number };
		const bytes = readFileSync(WASM);
		expect(record.tag).toBe("vt-1.0.0");
		expect(bytes.length).toBe(record.bytes);
		expect(createHash("sha256").update(bytes).digest("hex")).toBe(
			record.sha256,
		);
	});
});

describe("libghostty-vt binding: links and wraps", () => {
	it("carries an OSC 8 link per cell, and names it in the frame", () => {
		const p = pane(30, 3);
		p.write(
			enc(
				"ab\u001b]8;;https://example.com/a\u0007LINK\u001b]8;;\u0007 \u001b]8;id=x;https://example.com/b\u001b\\あb\u001b]8;;\u001b\\",
			),
		);
		const frame = p.read(true);
		const row = frame.dirty[0];
		const links = row.links;
		expect(links).toBeDefined();
		const a = links?.[2] ?? 0;
		const b = links?.[7] ?? 0;
		expect(a).not.toBe(0);
		expect([...(links ?? [])].slice(0, 11)).toEqual([
			0,
			0,
			a,
			a,
			a,
			a,
			0,
			b,
			b,
			b,
			0,
		]);
		expect(new Map(frame.links)).toEqual(
			new Map([
				[a, "https://example.com/a"],
				[b, "https://example.com/b"],
			]),
		);
		// A row with no link carries none.
		expect(frame.dirty[1].links).toBeUndefined();
		// The next frame names the links its rows use again, whatever was sent.
		p.write(enc("\r!"));
		const next = p.read();
		expect(next.dirty[0].links?.[2]).toBe(a);
		expect(new Map(next.links).get(a)).toBe("https://example.com/a");
		p.dispose();
	});

	it("says which rows wrap onto the next", () => {
		const p = pane(5, 3);
		p.write(enc("abcdefg\r\nhi"));
		const frame = p.read(true);
		expect(frame.dirty.map((row) => row.wrapped === true)).toEqual([
			true,
			false,
			false,
		]);
		p.dispose();
	});

	it("reads a row's cells without taking them from the next frame", () => {
		const p = pane(6, 2);
		p.write(enc("aあb"));
		p.read();
		p.write(enc("c"));
		expect(p.rowCells(0)).toEqual(["a", "あ", "", "b", "c", " "]);
		expect(p.read().dirty.map((row) => row.y)).toEqual([0]);
		p.dispose();
	});

	it("names every style again on a whole read", () => {
		const p = pane(6, 2);
		p.write(enc("\u001b[31mred\u001b[0m"));
		const first = p.read();
		expect(first.styles.length).toBe(1);
		expect(p.read().styles).toEqual([]);
		expect(p.read(true).styles).toEqual(first.styles);
		p.dispose();
	});
});
