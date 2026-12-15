import {
	closeSync,
	openSync,
	readFileSync,
	readSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	DECISIONS_FILE,
	DECISIONS_KEPT,
	DecisionLog,
	decisionLine,
} from "./decisions.js";
import { makeTempDir } from "../../model/testTemp.js";

describe("the decision log", () => {
	it("keeps a record searchable at once; its summary replaces it in place", () => {
		const dir = makeTempDir("decisions-");
		const log = DecisionLog.at(dir);
		const made = log.append(
			{
				kind: "answer",
				task: 3,
				escalation: 5,
				text: "決定 (マスターの言葉のまま): 金曜に出す",
				words: "金曜に出す",
				summarizing: true,
			},
			100,
		);
		expect(log.search({ words: ["金曜"] })).toEqual([made]);
		expect(decisionLine(made, String)).toContain("(要約中)");
		log.summarized(made.id, "決定: リリースは金曜\n範囲: このタスクだけ");
		const [one, ...rest] = log.search();
		expect(rest).toEqual([]);
		expect(one).toEqual({
			id: made.id,
			at: 100,
			kind: "answer",
			task: 3,
			escalation: 5,
			text: "決定: リリースは金曜\n範囲: このタスクだけ",
			words: "金曜に出す",
		});
		// The words as said still find it, the summary's words too.
		expect(log.search({ words: ["金曜に出す"] })).toHaveLength(1);
		expect(log.search({ words: ["リリース"] })).toHaveLength(1);
		// Read again: one record, the last line of its id.
		expect(
			readFileSync(join(dir, DECISIONS_FILE), "utf8").trim().split("\n"),
		).toHaveLength(2);
		const again = DecisionLog.at(dir);
		expect(again.search()).toEqual([one]);
		expect(again.append({ kind: "instruction", text: "x" }, 200).id).toBe(
			made.id + 1,
		);
	});

	it("says which records' summaries never came, and keeps them as written", () => {
		const dir = makeTempDir("decisions-");
		DecisionLog.at(dir).append(
			{ kind: "instruction", text: "そのまま", words: "w", summarizing: true },
			1,
		);
		const lines: string[] = [];
		const again = DecisionLog.at(dir, (line) => lines.push(line));
		expect(again.search()[0]?.text).toBe("そのまま");
		expect(lines).toEqual([
			expect.stringContaining(
				"summary never came (DevHub quit first) kept as written: #1",
			),
		]);
	});

	it("refuses a summary for a record it does not have", () => {
		expect(() => DecisionLog.inMemory().summarized(9, "x")).toThrow(
			"decision #9 is not in the log",
		);
	});

	describe("bounded: what finished work leaves does not grow", () => {
		const lines = (dir: string) =>
			readFileSync(join(dir, DECISIONS_FILE), "utf8").trim().split("\n");
		/**
		 * How many lines the file has, asked after every record: what was
		 * appended since the last asking is read and counted, the whole file
		 * only when it grew shorter (compacted). Reading it whole each time
		 * was five thousand readings of a thousand lines and more: most of
		 * this test's time, and past its budget on a loaded machine.
		 */
		const lineCounter = (dir: string) => {
			const file = join(dir, DECISIONS_FILE);
			let size = 0;
			let count = 0;
			return (): number => {
				const now = statSync(file).size;
				if (now < size) {
					size = 0;
					count = 0;
				}
				if (now > size) {
					const added = Buffer.alloc(now - size);
					const fd = openSync(file, "r");
					try {
						readSync(fd, added, 0, added.length, size);
					} finally {
						closeSync(fd);
					}
					for (const byte of added) if (byte === 0x0a) count += 1;
					size = now;
				}
				return count;
			};
		};

		it("keeps the newest DECISIONS_KEPT records, in memory and on disk, however many are made", () => {
			const dir = makeTempDir("decisions-");
			const said: string[] = [];
			const log = DecisionLog.at(dir, (line) => said.push(line));
			const made = 5 * DECISIONS_KEPT;
			const onDisk = lineCounter(dir);
			let most = 0;
			for (let n = 1; n <= made; n++) {
				const one = log.append(
					{ kind: "answer", text: `決定 ${String(n)}`, summarizing: true },
					n,
				);
				log.summarized(one.id, `決定: ${String(n)}`);
				most = Math.max(most, onDisk());
				if (most > 2 * DECISIONS_KEPT) break;
			}
			expect(most).toBeLessThanOrEqual(2 * DECISIONS_KEPT);
			// The count is the file's own: read whole, it says the same.
			expect(onDisk()).toBe(lines(dir).length);
			const all = log.search({ limit: Number.MAX_SAFE_INTEGER });
			expect(all).toHaveLength(DECISIONS_KEPT);
			expect(all[0]?.id).toBe(made);
			expect(all.at(-1)?.id).toBe(made - DECISIONS_KEPT + 1);
			expect(log.show(1)).toBeUndefined();
			expect(said).toContainEqual(
				expect.stringMatching(/decision log: compacted .* records up to #/u),
			);
			// Read again: the same records, and no id used twice.
			const again = DecisionLog.at(dir);
			expect(again.search({ limit: Number.MAX_SAFE_INTEGER })).toEqual(all);
			expect(again.append({ kind: "instruction", text: "次" }, 0).id).toBe(
				made + 1,
			);
		});

		it("reads a file far past the bound a chunk at a time, keeps the newest and compacts it at once", () => {
			const dir = makeTempDir("decisions-");
			const made = 20 * DECISIONS_KEPT;
			const text = Array.from({ length: made }, (_, at) => {
				const id = at + 1;
				const words = `マスターの言葉 ${String(id)}`;
				return [
					JSON.stringify({
						id,
						at: id,
						kind: "answer",
						text: words,
						words,
						summarizing: true,
					}),
					JSON.stringify({
						id,
						at: id,
						kind: "answer",
						text: `決定: ${String(id)}`,
						words,
					}),
				].join("\n");
			}).join("\n");
			writeFileSync(join(dir, DECISIONS_FILE), `${text}\n`);
			const said: string[] = [];
			const log = DecisionLog.at(dir, (line) => said.push(line));
			const all = log.search({ limit: Number.MAX_SAFE_INTEGER });
			expect(all).toHaveLength(DECISIONS_KEPT);
			expect(all[0]).toMatchObject({ id: made, text: `決定: ${String(made)}` });
			expect(lines(dir)).toHaveLength(DECISIONS_KEPT);
			expect(said).toEqual([
				expect.stringContaining(
					`compacted ${String(2 * made)} line(s) to the newest ${String(DECISIONS_KEPT)} record(s); records up to #${String(made - DECISIONS_KEPT)} let go`,
				),
			]);
			expect(log.append({ kind: "instruction", text: "次" }, 0).id).toBe(
				made + 1,
			);
		});

		it("never gives an id twice, the highest being one of a kind no longer made", () => {
			const dir = makeTempDir("decisions-");
			const lines = Array.from({ length: 2 * DECISIONS_KEPT + 1 }, (_, at) =>
				JSON.stringify({ id: at + 1, at: at + 1, kind: "answer", text: "t" }),
			);
			lines.push(
				JSON.stringify({ id: 9999, at: 1, kind: "plan", text: "old" }),
			);
			writeFileSync(join(dir, DECISIONS_FILE), `${lines.join("\n")}\n`);
			DecisionLog.at(dir);
			// Compacted at that start; the next start still knows #9999.
			expect(
				DecisionLog.at(dir).append({ kind: "instruction", text: "次" }, 0).id,
			).toBe(10000);
		});
	});
});
