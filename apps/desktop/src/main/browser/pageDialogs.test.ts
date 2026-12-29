import { anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
	dialogAnswererWords,
	dialogAnswerWords,
	dialogAuditTarget,
	dialogBlocks,
	dialogModalLine,
	dialogRows,
	shownSite,
	dialogWaitingRefusal,
	pageDialogType,
	type PageDialog,
} from "./pageDialogs.js";
import { siteHost } from "../../model/browserAddress.js";

const confirm: PageDialog = {
	id: 1,
	type: "confirm",
	message: "削除しますか？",
	site: "https://example.com",
	agentId: anAgentId("a1"),
};

describe("a page's dialog", () => {
	it("is one of DevHub's kinds, an unknown one an alert", () => {
		expect(pageDialogType("confirm")).toBe("confirm");
		expect(pageDialogType("prompt")).toBe("prompt");
		expect(pageDialogType("alert")).toBe("alert");
		expect(pageDialogType(undefined)).toBe("alert");
	});

	it("is from its frame's site, an address with no origin as it is", () => {
		expect(shownSite("https://example.com:8443/a/b?c")).toBe(
			"https://example.com:8443",
		);
		expect(shownSite("about:blank")).toBe("about:blank");
		expect(shownSite("not a url")).toBe("not a url");
		expect(siteHost("https://example.com:8443")).toBe("example.com:8443");
		expect(siteHost("about:blank")).toBe("about:blank");
	});

	it("has OK alone for an alert, and the answer that goes on before the one that does not for the rest", () => {
		const labels = (type: PageDialog["type"]) =>
			dialogRows(type).map((row) => `${row.word} ${row.label}`);
		expect(labels("alert")).toEqual(["accept OK"]);
		expect(labels("confirm")).toEqual(["accept OK", "deny キャンセル"]);
		expect(labels("prompt")).toEqual(["accept OK", "deny キャンセル"]);
		expect(labels("beforeunload")).toEqual(["accept 離れる", "deny とどまる"]);
	});

	it("blocks its page, but a beforeunload, which Electron answered already", () => {
		expect(dialogBlocks({ type: "alert" })).toBe(true);
		expect(dialogBlocks({ type: "prompt" })).toBe(true);
		expect(dialogBlocks({ type: "beforeunload" })).toBe(false);
	});

	it("tells the Agent what it asks and how to answer it", () => {
		const line = dialogModalLine(confirm);
		expect(line).toContain("example.com の確認ダイアログ（confirm）");
		expect(line).toContain('"削除しますか？"');
		expect(line).toContain("handle-dialog --accept");
		expect(line).toContain("--dismiss");
		const prompt = dialogModalLine({
			...confirm,
			type: "prompt",
			defaultText: "alice",
		});
		expect(prompt).toContain('既定の入力 "alice"');
		expect(prompt).toContain("--prompt-text T");
		expect(dialogWaitingRefusal(confirm)).toContain(line);
	});

	it("tells an Agent that a dialog of the person's page is theirs to answer", () => {
		const { agentId: _none, ...persons } = confirm;
		const line = dialogModalLine(persons);
		expect(line).toContain("答えるのはマスターだけ");
		expect(line).not.toContain("handle-dialog");
	});

	it("says an answer without the text typed, only how long it was", () => {
		expect(dialogAnswerWords({ type: "alert" }, false, undefined)).toBe(
			"OK で閉じた",
		);
		expect(dialogAnswerWords({ type: "confirm" }, true, undefined)).toBe(
			"OK で答えた",
		);
		expect(dialogAnswerWords({ type: "confirm" }, false, undefined)).toBe(
			"キャンセルで答えた",
		);
		expect(dialogAnswerWords({ type: "prompt" }, true, "秘密の値")).toBe(
			"4 文字を入れて OK で答えた",
		);
		expect(dialogAnswerWords({ type: "prompt" }, true, undefined)).toBe(
			"既定の入力のまま OK で答えた",
		);
		expect(dialogAnswerWords({ type: "beforeunload" }, true, undefined)).toBe(
			"「離れる」で答えた",
		);
	});

	it("names who answered", () => {
		expect(dialogAnswererWords({ kind: "person" })).toBe("マスターがペーンで");
		expect(
			dialogAnswererWords({
				kind: "agent",
				agentId: anAgentId("a1"),
				road: "cdp",
			}),
		).toBe("エージェントが CDP で");
		expect(
			dialogAnswererWords({
				kind: "agent",
				agentId: anAgentId("a1"),
				road: "cli",
			}),
		).toBe("エージェントがコマンドで");
	});

	it("is one log line: its kind, its site and its words, cut when long", () => {
		expect(dialogAuditTarget(confirm)).toBe(
			'confirm example.com "削除しますか？"',
		);
		const long = dialogAuditTarget({ ...confirm, message: "x".repeat(300) });
		expect(long).toContain(`${"x".repeat(199)}…`);
		expect(long).not.toContain("x".repeat(201));
	});
});
