import { describe, expect, it } from "vitest";
import { outsideLink } from "./outsideLinks.js";

describe("a URL opened outside a page", () => {
	it("is the web for http and https, mail for mailto", () => {
		expect(outsideLink("https://example.com/a")).toEqual({ kind: "web" });
		expect(outsideLink("HTTP://localhost:3000/")).toEqual({ kind: "web" });
		expect(outsideLink("mailto:someone@example.com")).toEqual({
			kind: "mail",
		});
	});

	it("is refused when it reaches the machine itself or DevHub's own pages, and when it is no URL", () => {
		for (const url of [
			"file:///etc/passwd",
			"FILE:///Users/me/a.html",
			"data:text/html,<script>1</script>",
			"blob:https://example.com/0a1b",
			"javascript:alert(1)",
			"devhub://agent/a1",
			"devhub-app://shell/index.html",
			"about:blank",
			"chrome://settings",
			"view-source:https://example.com/",
			"devtools://devtools/bundled/inspector.html",
			"filesystem:https://example.com/temporary/a",
			"github.com/a/b",
			"",
		]) {
			const link = outsideLink(url);
			expect(link.kind, url).toBe("refused");
			expect(link.kind === "refused" && link.why.length > 0, url).toBe(true);
		}
	});

	it("is asked for any other scheme: another app's", () => {
		expect(outsideLink("zoommtg://zoom.us/join?confno=1")).toEqual({
			kind: "ask",
			scheme: "zoommtg:",
		});
		expect(outsideLink("vscode://file/a")).toEqual({
			kind: "ask",
			scheme: "vscode:",
		});
		expect(outsideLink("smb://server/share")).toEqual({
			kind: "ask",
			scheme: "smb:",
		});
	});
});
