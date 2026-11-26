/**
 * The page's half of the guard in `model/describeFailure.test.ts`: whatever
 * main rejected with, or a page threw, the page's catch-alls — the App Shell's
 * and the Settings window's — never show the bare generic sentence.
 */
import { describe, expect, it } from "vitest";
import { APP_ERROR_SUMMARY } from "../ipc/appShell";
import { parseSettingsTransportError } from "../settings/client";
import { errorMessage } from "../settings/errorMessage";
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

describe("the page's catch-alls say what happened", () => {
  for (const [name, thrown] of THROWN) {
    it(`for ${name}`, () => {
      says(toAppError(thrown).detail);
      says(toPageCrashError(thrown).detail);
      const message = errorMessage(parseSettingsTransportError(thrown));
      says(message.replace(/^Settings could not do that: /u, ""));
    });
  }

  it("names the request Electron says failed", () => {
    expect(
      toAppError(
        new Error(
          "Error invoking remote method 'devhub:dispatch': Error: nope",
        ),
      ).detail,
    ).toBe("nope (request: devhub:dispatch)");
  });
});
