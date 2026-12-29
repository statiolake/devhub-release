/**
 * The window's document's Content Security Policy (`index.html`): what it
 * runs is its own, and the test documents that stand in for it
 * (`test/editor/page.html`,
 * `test/extensionHost/page.html`) are held to the same policy, so a suite
 * that passes there passes under the policy the app ships.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FRAME_SCHEME } from "../../ipc/webFrames";

const APP = new URL("../../../", import.meta.url);

function policyOf(path: string): Map<string, string> {
  const html = readFileSync(new URL(path, APP), "utf8");
  const content =
    /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/u.exec(html)?.[1];
  if (content === undefined) throw new Error(`${path} has no policy`);
  return new Map(
    content
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .map((part) => {
        const [name = "", ...values] = part.split(/\s+/u);
        return [name, values.join(" ")] as const;
      }),
  );
}

describe("the window's document's policy", () => {
  const policy = policyOf("index.html");

  it("runs only its own scripts and workers, never strings", () => {
    expect(policy.get("default-src")).toBe("'none'");
    expect(policy.get("script-src")).toBe("'self'");
    expect(policy.get("worker-src")).toBe("'self'");
    expect(policy.get("object-src")).toBe("'none'");
    expect(policy.get("base-uri")).toBe("'none'");
    expect(policy.get("form-action")).toBe("'none'");
    expect(policy.get("connect-src")).toBe("'self'");
  });

  it("hands every frame navigation to main's rule, which keeps the frame, and holds the diagrams frame", () => {
    expect(policy.get("frame-src")).toBe(
      `${FRAME_SCHEME}: devhub-app://diagrams http: https:`,
    );
  });

  it("gives the diagrams frame a policy of its own: its scripts, nothing fetched, no frames", () => {
    const frame = policyOf("mermaid-frame.html");
    expect(frame.get("default-src")).toBe("'none'");
    expect(frame.get("script-src")).toBe("'self'");
    expect(frame.get("connect-src")).toBeUndefined();
    expect(frame.get("frame-src")).toBeUndefined();
    expect(frame.get("img-src")).toBe("data:");
  });

  it("is the policy of the documents that stand in for it", () => {
    expect(policyOf("test/extensionHost/page.html")).toEqual(policy);
    expect(policyOf("test/editor/page.html")).toEqual(policy);
  });
});
