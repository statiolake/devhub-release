import { FileUnopened, unopenedFile, unwrittenFile } from "./fileSaid.js";
import {
	chmodSync,
	lstatSync,
	readFileSync,
	readdirSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	appendPrivate,
	JsonShapeRefused,
	readJsonFile,
	readJsonFileAsync,
	recordForm,
	setAside,
	type Unread,
} from "./jsonFile.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { KeptFile } from "./keptFile.js";
import { onUnwrittenFiles, REWRITE_MS } from "./unwrittenFiles.js";

const list = (value: unknown): readonly number[] => {
	if (!Array.isArray(value)) throw new JsonShapeRefused("it is not a list");
	return value as number[];
};

describe("what the person is told of a file that could not be written", () => {
	const said = (why: string) => unwrittenFile("/data/x.json", why, "次。");
	it("is the cause, and what to do about that cause alone", () => {
		expect(said("No space left on device (ENOSPC)")).toMatchObject({
			summary:
				"DevHub の記録 x.json に書き込めませんでした（ディスクに空きがありません）。",
			detail: "ディスクの空きを増やしてください。次。",
		});
		const refused = said("permission was denied (EACCES)");
		expect(refused.summary).toContain("権限がありません");
		expect(refused.detail).toBe(
			"/data/x.json とそのフォルダに書き込めるようにしてください。次。",
		);
		// One nobody can act on by its name is said without advice.
		expect(said("odd")).toEqual({
			summary: "DevHub の記録 x.json に書き込めませんでした。",
			detail: "次。",
			technical: "/data/x.json: odd",
		});
	});
});

describe("a small JSON file of DevHub's own", () => {
	it("reads what is there, and nothing, quietly, for a file that is not", async () => {
		const folder = makeTempDir("devhub-json-");
		const path = join(folder, "periods.json");
		expect(readJsonFile(path, list, "x")).toEqual({
			value: undefined,
			refused: undefined,
		});
		writeFileAtomic(path, "[1,2]");
		expect(readJsonFile(path, list, "x").value).toEqual([1, 2]);
		expect((await readJsonFileAsync(path, list, "x")).value).toEqual([1, 2]);
		// Written whole: no temporary file is left beside it.
		expect(readdirSync(folder)).toEqual(["periods.json"]);
	});

	it("sets a file that is not JSON, or not its shape, aside and says where", async () => {
		const folder = makeTempDir("devhub-json-");
		const path = join(folder, "periods.json");
		const logged = vi.spyOn(console, "warn").mockImplementation(() => {});
		writeFileSync(path, "{ half");
		const read = readJsonFile(path, list, "the periods start empty");
		expect(read.value).toBeUndefined();
		expect(read.refused).toEqual({
			summary:
				"DevHub の記録 periods.json を読めませんでした（JSON として読めません）。",
			detail: `元のファイルは ${path}.corrupt に移し、the periods start empty。DevHub はこのまま使えます。`,
		});
		expect(readFileSync(`${path}.corrupt`, "utf8")).toBe("{ half");
		writeFileSync(path, '{"a":1}');
		const shaped = await readJsonFileAsync(
			path,
			list,
			"the periods start empty",
		);
		// What is wrong in it is the program's to say, on the log.
		expect(shaped.refused?.summary).toContain(
			"（中身が DevHub の書いた形ではありません）",
		);
		expect(logged.mock.calls.map(([line]) => String(line))).toEqual([
			expect.stringMatching(/periods\.json does not read: .*JSON/u),
			`[devhub] ${path} does not read: it is not a list`,
		]);
		logged.mockRestore();
		// Never over the one an earlier read set aside: that is the only copy
		// of what the file held then.
		expect(shaped.refused?.detail).toContain(`${path}.corrupt.1 に移し、`);
		expect(readFileSync(`${path}.corrupt`, "utf8")).toBe("{ half");
		expect(readFileSync(`${path}.corrupt.1`, "utf8")).toBe('{"a":1}');
	});

	it("throws what is not the file's own failure, rather than starting empty", () => {
		const folder = makeTempDir("devhub-json-");
		// A folder where the file should be: not a document that does not read.
		// It is said whole: which one, why, and what to do.
		const thrown = (() => {
			try {
				readJsonFile(folder, list, "x");
			} catch (error: unknown) {
				return error;
			}
			return undefined;
		})();
		expect(thrown).toBeInstanceOf(FileUnopened);
		const { shown, message } = thrown as FileUnopened;
		expect(shown).toContain(
			`DevHub の記録 ${basename(folder)} を開けませんでした（フォルダです）。`,
		);
		expect(shown).toContain(`${folder} を DevHub が読めるファイルに直すか`);
		expect(message).toMatch(/was not opened: EISDIR/u);
		// A reader that goes on without it says the same cause.
		expect(unopenedFile(folder, thrown, "空で始めました")).toEqual({
			summary: `DevHub の記録 ${basename(folder)} を開けませんでした（フォルダです）。`,
			detail: `空で始めました。元のファイルは ${folder} にそのまま残し、この DevHub での変更は保存しません。`,
			technical: expect.stringMatching(/: EISDIR/u) as string,
		});
		writeFileAtomic(join(folder, "b.json"), "[1]");
		expect(() =>
			readJsonFile(
				join(folder, "b.json"),
				() => {
					throw new Error("a bug in the reader");
				},
				"x",
			),
		).toThrow("a bug in the reader");
	});

	it("writes nothing over one that could not be opened, where it is gone on without", () => {
		const folder = makeTempDir("devhub-json-");
		const path = join(folder, "window.json");
		symlinkSync(path, path);
		const file = new KeptFile(path, {
			empty: [] as readonly number[],
			decode: list,
			text: JSON.stringify,
			lost: "空で始めました",
			evenUnopened: true,
		});
		expect(file.refused?.detail).toContain("保存しません");
		file.value = [1];
		file.changedAtOnce();
		expect(lstatSync(path).isSymbolicLink()).toBe(true);
	});

	it("leaves a file that must not be replaced by an empty one where it is, and refuses it", async () => {
		const folder = makeTempDir("devhub-json-");
		const path = join(folder, "lock.json");
		writeFileSync(path, "{ half");
		class LockUnread extends Error {}
		const refuse = {
			refuse: ({ why }: Unread) => new LockUnread(`repair it (${why})`),
		};
		expect(() => readJsonFile(path, list, refuse)).toThrow(LockUnread);
		writeFileSync(path, "{}");
		await expect(readJsonFileAsync(path, list, refuse)).rejects.toThrow(
			"repair it (it is not a list)",
		);
		expect(readFileSync(path, "utf8")).toBe("{}");
		expect(readdirSync(folder)).toEqual(["lock.json"]);
		// One that is there and is no file to open is refused the same way.
		expect(() => readJsonFile(folder, list, refuse)).toThrow(LockUnread);
		expect(
			readJsonFile(join(folder, "none.json"), list, refuse).value,
		).toBeUndefined();
	});

	it("numbers what it sets aside after the first, never over one, and makes it private", () => {
		const folder = makeTempDir("devhub-json-");
		const path = join(folder, "log.jsonl");
		for (const text of ["one", "two", "three"]) {
			writeFileSync(path, text);
			chmodSync(path, 0o644);
			expect(modeOf(setAside(path))).toBe("600");
		}
		expect(
			["", ".1", ".2"].map((suffix) =>
				readFileSync(`${path}.corrupt${suffix}`, "utf8"),
			),
		).toEqual(["one", "two", "three"]);
	});
});

const modeOf = (path: string) => (statSync(path).mode & 0o777).toString(8);

describe("a file of DevHub's own, written", () => {
	it("is made private when an older DevHub left it open, whole or a line at a time", () => {
		const folder = makeTempDir("devhub-json-");
		for (const [name, write] of [
			["whole.json", writeFileAtomic],
			["log.jsonl", appendPrivate],
		] as const) {
			const path = join(folder, name);
			writeFileSync(path, "");
			chmodSync(path, 0o644);
			write(path, "1\n");
			expect(modeOf(path)).toBe("600");
			expect(readFileSync(path, "utf8")).toBe("1\n");
		}
		appendPrivate(join(folder, "log.jsonl"), "2\n");
		expect(readFileSync(join(folder, "log.jsonl"), "utf8")).toBe("1\n2\n");
		appendPrivate(join(folder, "new.jsonl"), "1\n");
		expect(modeOf(join(folder, "new.jsonl"))).toBe("600");
	});
});

describe("a record kept in a file of its own", () => {
	const PANES = recordForm(1, "panes");

	it("that could not be written is told as every file's is, and is there once it can be", async () => {
		vi.useFakeTimers();
		const told: string[][] = [];
		onUnwrittenFiles((files) => told.push([...files.keys()]));
		try {
			const folder = makeTempDir("devhub-json-");
			const blocked = join(folder, "state");
			const path = join(blocked, "owners.json");
			const file = new KeptFile<object>(path, {
				empty: {},
				decode: PANES.body as (value: unknown) => object,
				text: PANES.text,
				lost: "x",
			});
			// A file where its folder should be.
			writeFileSync(blocked, "");
			file.value = { p1: "a" };
			file.changedAtOnce();
			file.value = { p1: "b" };
			file.changedAtOnce();
			expect(told).toEqual([[path]]);
			unlinkSync(blocked);
			await vi.advanceTimersByTimeAsync(REWRITE_MS);
			vi.useRealTimers();
			await vi.waitFor(() => expect(told.at(-1)).toEqual([]));
			expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
				version: 1,
				panes: { p1: "b" },
			});
		} finally {
			vi.useRealTimers();
			onUnwrittenFiles(() => undefined);
		}
	});

	it("is refused, and set aside, when it is another version of its form", () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const path = join(makeTempDir("devhub-json-"), "owners.json");
		writeFileSync(path, JSON.stringify({ version: 2, panes: {} }));
		expect(readJsonFile(path, PANES.body, "x")).toMatchObject({
			value: undefined,
			refused: { summary: expect.stringContaining("owners.json") as string },
		});
	});
});
