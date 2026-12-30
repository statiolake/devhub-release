import { anEscalationId, aTaskId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { forkMessage, forkSubject, summaryLine } from "./forkDelivery.js";
import { answered, needs, ORCH } from "./forks.testKit.js";

describe("the words", () => {
	it("label each delivery for the Sidebar and its summary", async () => {
		expect(
			forkSubject([answered(anEscalationId(12), aTaskId(7), "はい")]),
		).toEqual({
			key: "!12",
			label: "!12 の対応",
		});
		expect(forkSubject([needs(aTaskId(3))]).label).toBe(
			"%3 [task.notice] の対応",
		);
		expect(forkSubject([needs(aTaskId(3)), needs(aTaskId(4))]).label).toBe(
			"イベント 2 件の対応",
		);
	});

	it("put the person's words first, then DevHub's note — nothing of the other forks", async () => {
		const text = forkMessage(
			{
				texts: ["!12 「承認する」"],
				events: [answered(anEscalationId(12), aTaskId(7), "承認する")],
			},
			ORCH,
		);
		expect(text).toBe(`!12 「承認する」\n\n(fork。メインリーダーは ${ORCH})`);
		// How a fork ends is the charter's, which it inherits; no line asks
		// the main leader for anything.
		expect(text).not.toContain("リーダーへ:");
		expect(text).not.toContain("[リーダー]");
	});

	it("flatten and cut a summary", async () => {
		expect(summaryLine("!12", "決めた\n\n渡した")).toBe(
			"[リーダー] !12: 決めた / 渡した",
		);
		expect(summaryLine("!12", undefined)).toBe("[リーダー] !12: (要約なし)");
		expect(summaryLine("k", "x".repeat(2000)).length).toBeLessThan(620);
	});
});

describe("what the person and the leaders read names roles", () => {
	it("calls no one by the delivery mechanism or an old name", () => {
		const texts = [
			summaryLine("!12", "担当に渡した"),
			summaryLine("!12", undefined),
		];
		for (const text of texts) {
			expect(text).not.toMatch(/fork|ルーター|処理役|オーケストレーター/u);
		}
	});
});
