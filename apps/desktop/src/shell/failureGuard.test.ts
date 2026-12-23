/**
 * The page's half of the guard in `model/failureGuard.test.ts`: whatever
 * main rejected with, or a page threw, the page's catch-all keeps what it was
 * for 「詳細をコピー」 and the log.
 */
import { describe, expect, it } from "vitest";
import { APP_ERROR_SUMMARY } from "../model/failureCatalogue";
import { toAppError, toPageCrashError } from "./failure";

const SECRET = "sk-ant-api03-AAAAbbbbCCCCddddEEEE1234";

const THROWN: readonly [string, unknown][] = [
  ["an Error", new Error("connect ECONNREFUSED")],
  ["an Error with no message", new Error("")],
  ["a string", "tell: no such task"],
  ["undefined", undefined],
  ["a plain object with an unknown code", { code: "ENOENT", path: "/x" }],
  ["an Error carrying a key", new Error(`401 with key ${SECRET}`)],
  [
    "Electron's rejection wrapper",
    new Error(
      "Error invoking remote method 'devhub:dispatch': Error: no agent",
    ),
  ],
  [
    "Electron's wrapper with nothing after it",
    new Error("Error invoking remote method 'devhub:get-snapshot': "),
  ],
];

function says(text: string | undefined | null): void {
  expect(typeof text).toBe("string");
  const said = (text ?? "").trim();
  expect(said.length).toBeGreaterThan(0);
  expect(said).not.toBe(APP_ERROR_SUMMARY.unexpected_failure);
  expect(said).not.toContain("native app shell");
  expect(said).not.toContain("sk-ant-api03");
}

describe("the page's catch-alls keep what happened", () => {
  for (const [name, thrown] of THROWN) {
    it(`for ${name}`, () => {
      says(toAppError(thrown).detail);
      says(toPageCrashError(thrown).detail);
    });
  }

  it("names the request Electron says failed", () => {
    expect(
      toAppError(
        new Error(
          "Error invoking remote method 'devhub:dispatch': Error: nope",
        ),
      ).detail,
    ).toBe("Error invoking remote method 'devhub:dispatch': Error: nope");
  });
});
