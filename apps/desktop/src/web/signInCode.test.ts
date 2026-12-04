// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { createRouter } from "./router";
import { takeSignInCode } from "./signInCode";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("the sign-in code a QR code carried", () => {
  it("is read once and kept neither in the address nor in the history", () => {
    window.history.replaceState({ kept: 1 }, "", "/#signin=abc%2Ddef");
    expect(takeSignInCode(window)).toBe("abc-def");
    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain("signin");
    expect(JSON.stringify(window.history.state)).not.toContain("abc");
    expect(takeSignInCode(window)).toBeUndefined();
    createRouter(window);
    expect(window.location.pathname).toBe("/agents");
  });

  it("keeps a deep link's address", () => {
    window.history.replaceState(null, "", "/agent/A1#signin=xyz");
    expect(takeSignInCode(window)).toBe("xyz");
    expect(window.location.pathname).toBe("/agent/A1");
  });

  it("reads nothing else from the fragment", () => {
    window.history.replaceState(null, "", "/#other=1");
    expect(takeSignInCode(window)).toBeUndefined();
    expect(window.location.hash).toBe("#other=1");
  });
});
