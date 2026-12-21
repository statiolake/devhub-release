import { describe, expect, it } from "vitest";
import { DocumentGuard, LockedPage, touchedRefusal } from "./documentGuard.js";

const NAVIGATED = { frame: { id: "main" } };

describe("what an Agent did to a tab's document", () => {
	it("is touched by a script the Agent names, not by a read", () => {
		const guard = new DocumentGuard(() => 0);
		guard.agentCommand("DOM.getDocument");
		guard.agentCommand("Accessibility.getFullAXTree");
		expect(guard.touched()).toBeUndefined();
		guard.agentCommand("Runtime.evaluate", { expression: "1" });
		guard.agentCommand("DOM.setOuterHTML");
		expect(guard.touched()).toEqual({ what: "Runtime.evaluate", at: 0 });
	});

	it("starts clean with the main frame's next document, not a frame's", () => {
		const guard = new DocumentGuard();
		guard.agentCommand("Runtime.evaluate");
		guard.hear(
			"Page.frameNavigated",
			{ frame: { id: "f", parentId: "main" } },
			undefined,
		);
		guard.hear("Page.frameNavigated", NAVIGATED, "child-session");
		expect(guard.touched()).toBeDefined();
		const before = guard.document();
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()).toBeUndefined();
		expect(guard.document()).toBe(before + 1);
	});

	it("keeps a script for new documents, and interception, across documents until taken", () => {
		const guard = new DocumentGuard(() => 5);
		guard.agentCommand("Page.addScriptToEvaluateOnNewDocument");
		guard.agentAnswered("Page.addScriptToEvaluateOnNewDocument", {
			identifier: "7",
		});
		guard.agentCommand("Fetch.enable");
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()?.what).toBe("Page.addScriptToEvaluateOnNewDocument");
		guard.agentCommand("Page.removeScriptToEvaluateOnNewDocument", {
			identifier: "7",
		});
		expect(guard.touched()?.what).toBe("Fetch.enable");
		guard.agentCommand("Page.addScriptToEvaluateOnNewDocument");
		guard.agentAnswered("Page.addScriptToEvaluateOnNewDocument", {
			identifier: "8",
		});
		expect(guard.takeLasting()).toEqual({ scripts: ["8"], fetch: true });
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.touched()).toBeUndefined();
	});

	it("stays touched when the Agent turns a lasting touch off, or DevHub takes it, in the same document", () => {
		// Interception on, a navigation rewritten, interception off.
		const fetch = new DocumentGuard(() => 1);
		fetch.agentCommand("Fetch.enable");
		fetch.hear("Page.frameNavigated", NAVIGATED, undefined);
		fetch.agentCommand("Fetch.disable");
		expect(fetch.touched()?.what).toBe("Fetch.enable");
		fetch.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(fetch.touched()).toBeUndefined();
		// A script for new documents, a navigation, the script removed.
		const script = new DocumentGuard(() => 2);
		script.agentCommand("Page.addScriptToEvaluateOnNewDocument");
		script.agentAnswered("Page.addScriptToEvaluateOnNewDocument", {
			identifier: "3",
		});
		script.hear("Page.frameNavigated", NAVIGATED, undefined);
		script.agentCommand("Page.removeScriptToEvaluateOnNewDocument", {
			identifier: "3",
		});
		expect(script.touched()?.what).toBe(
			"Page.addScriptToEvaluateOnNewDocument",
		);
		// A refused fill takes the lasting touches off: a retry without a
		// reload is refused still.
		const retried = new DocumentGuard(() => 4);
		retried.agentCommand("Page.addScriptToEvaluateOnNewDocument");
		retried.agentAnswered("Page.addScriptToEvaluateOnNewDocument", {
			identifier: "9",
		});
		retried.hear("Page.frameNavigated", NAVIGATED, undefined);
		retried.takeLasting();
		expect(retried.touched()).toBeDefined();
		retried.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(retried.touched()).toBeUndefined();
	});

	it("is locked once filled: every command an Agent names is refused until the document goes", () => {
		const guard = new DocumentGuard();
		guard.lock([12, 14]);
		expect(guard.locked()).toBe(true);
		expect(guard.filled()).toEqual([12, 14]);
		expect(() => guard.agentCommand("DOM.getDocument")).toThrow(LockedPage);
		expect(() => guard.agentCommand("Runtime.evaluate")).toThrow(
			/ページが変わるまで/u,
		);
		guard.hear("Page.frameNavigated", NAVIGATED, undefined);
		expect(guard.locked()).toBe(false);
		expect(guard.filled()).toEqual([]);
		expect(() => guard.agentCommand("Runtime.evaluate")).not.toThrow();
	});

	it("says why a fill is refused and how the page becomes clean", () => {
		const said = touchedRefusal({ what: "Fetch.enable", at: 0 }, "fill-login", [
			"リクエストの横取り",
		]);
		expect(said).toContain("リクエストを横取りする設定をした");
		expect(said).toContain("ログイン情報を入力しません");
		expect(said).toContain("devhub --tell browser navigate");
		expect(said).toContain("リクエストの横取り");
	});
});
