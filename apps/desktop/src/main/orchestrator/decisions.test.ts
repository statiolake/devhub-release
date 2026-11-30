import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DECISIONS_FILE, DecisionLog, decisionLine } from "./decisions.js";

describe("the decision log", () => {
	it("keeps a record searchable at once; its summary replaces it in place", () => {
		const dir = mkdtempSync(join(tmpdir(), "decisions-"));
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
		const dir = mkdtempSync(join(tmpdir(), "decisions-"));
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
});
