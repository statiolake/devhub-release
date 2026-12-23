import { describe, expect, it } from "vitest";
import { FULL_SESSION } from "./browserContainer.js";
import { outsideLink, pageOutside, printedLink } from "./outsideLinks.js";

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
      expect(link.kind === "refused" && link.reason.length > 0, url).toBe(true);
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

describe("a link a program printed in a terminal", () => {
  it("is the web and mail, and starts no other app", () => {
    expect(printedLink("https://example.com").kind).toBe("web");
    expect(printedLink("mailto:a@b.c").kind).toBe("mail");
    for (const url of ["x-custom:run", "vscode://file/a", "ftp://host/a"])
      expect(printedLink(url)).toMatchObject({
        kind: "refused",
        reason: expect.stringContaining(url.slice(0, url.indexOf(":") + 1)),
      });
    expect(printedLink("file:///Applications/Calculator.app").kind).toBe(
      "refused",
    );
  });
});

describe("a tab's page handed to the system browser", () => {
  const local = { kind: "local", number: 1, folder: "/w/site" } as const;

  it("is the web's, or an HTML file of the folder its container serves", () => {
    expect(pageOutside("https://example.com/", FULL_SESSION)).toEqual({
      kind: "web",
    });
    expect(pageOutside("file:///w/site/a.html", local)).toEqual({
      kind: "file",
      folder: "/w/site",
    });
  });

  it("is refused for anything else", () => {
    for (const [url, container] of [
      ["file:///w/site/a.html", FULL_SESSION],
      ["file:///w/site/a.pdf", local],
      ["about:srcdoc", FULL_SESSION],
      ["", FULL_SESSION],
      ["mailto:someone@example.com", FULL_SESSION],
      ["zoommtg://join", FULL_SESSION],
    ] as const)
      expect(pageOutside(url, container).kind).toBe("refused");
  });
});
