/**
 * The guard: no thrown value, whatever its shape, is lost behind the
 * catch-all sentence. Every mapping a catch-all goes through is run over a
 * set of representative throws, and each must come out carrying the cause's
 * own words (or what was thrown), for 「詳細をコピー」 and the log, and with no
 * secret in them.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_ERROR_SUMMARY } from "./failureCatalogue.js";
import { terminalFailureFromPort } from "../main/terminal/surfaces.js";
import {
  errorWire,
  failureText,
  namedFailure,
  NamedFailure,
  errorWireAt,
} from "./failure.js";
import { isTestSupport } from "./testSupport.testKit.js";

const SECRET = "sk-ant-api03-AAAAbbbbCCCCddddEEEE1234";
const GH = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

class OddError extends Error {
  override name = "OddError";
}

const THROWN: readonly [string, unknown][] = [
  ["an Error", new Error("connect ECONNREFUSED 127.0.0.1:443")],
  ["an Error with no message", new Error("")],
  ["a subclass with no message", new OddError()],
  [
    "an Error with a cause",
    new Error("GitHub poll failed", { cause: new Error("rate limited") }),
  ],
  [
    "an AggregateError",
    new AggregateError([new Error("a"), new Error("b")], ""),
  ],
  ["a string", "tell: no such task"],
  ["an empty string", ""],
  ["undefined", undefined],
  ["null", null],
  ["a number", 42],
  ["a plain object", { code: "ENOENT", path: "/x" }],
  ["an object with a message", { message: "settings.toml is a folder" }],
  ["an empty object", {}],
  ["an Error carrying a key", new Error(`401 from api with key ${SECRET}`)],
  [
    "a string carrying a token",
    `git fetch https://x:${GH}@github.com/a/b failed`,
  ],
  [
    "Electron's rejection wrapper",
    new Error(
      "Error invoking remote method 'devhub:dispatch': Error: tell refused: no agent",
    ),
  ],
];

const BARE = new Set([
  APP_ERROR_SUMMARY.unexpected_failure,
  "The native app shell is unavailable.",
]);

function assertSays(text: string | undefined): void {
  expect(text).toBeDefined();
  expect((text ?? "").trim().length).toBeGreaterThan(0);
  expect(BARE.has((text ?? "").trim())).toBe(false);
  expect(text).not.toContain("sk-ant-api03");
  expect(text).not.toContain(GH);
  expect(text).not.toBe("[object Object]");
}

describe("every catch-all says what happened", () => {
  for (const [name, thrown] of THROWN) {
    it(`for ${name}`, () => {
      assertSays(failureText(thrown));
      for (const wire of [
        errorWire(thrown),
        errorWire(thrown, "Polling GitHub items"),
        namedFailure(thrown).wire,
        errorWire(namedFailure(thrown)),
      ]) {
        assertSays(wire.detail ?? undefined);
      }
      expect(errorWire(thrown, "Polling GitHub items").summary).toBe(
        "Polling GitHub itemsに失敗しました。",
      );
      assertSays(
        terminalFailureFromPort(thrown).summary.replace(
          /^The terminal request failed: /u,
          "",
        ),
      );
    });
  }

  it("keeps a named failure as itself", () => {
    const named = new NamedFailure(errorWireAt("github_unavailable"));
    expect(namedFailure(named, "x")).toBe(named);
  });

  it("carries no credential in any of a named failure's words", () => {
    const words = ["summary", "detail", "technical", "atRow"] as const;
    const said = Object.fromEntries(
      words.map((one) => [one, `${one}: https://x:${GH}@github.com/a/b`]),
    );
    const named = new NamedFailure({
      ...errorWireAt("github_unavailable"),
      ...said,
    });
    for (const one of words) assertSays(named.wire[one] ?? undefined);
    assertSays(named.message);
  });
});

describe("the catch-all code is never raised bare", () => {
  // A lint: every place outside the mapping itself that raises the catch-all
  // code by name gives it a detail within the same expression.
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return /\.tsx?$/u.test(name) && !isTestSupport(name) ? [path] : [];
    });
  }
  // The retired catch-all, "The native app shell is unavailable.": neither its
  // code nor its words come back, not even in a comment that a later change
  // could take for current behaviour. Comment stars and line breaks between
  // the words do not hide it.
  const RETIRED = /native_unavailable|native[\s*/]+app[\s*/]+shell/iu;
  it("and the retired one is nowhere in the source", () => {
    const offenders = files(join(__dirname, "..")).filter((path) =>
      RETIRED.test(readFileSync(path, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
  it("in main, model, ipc and shell", () => {
    const root = join(__dirname, "..");
    const offenders: string[] = [];
    for (const path of files(root)) {
      const text = readFileSync(path, "utf8");
      for (const match of text.matchAll(
        /errorWireAt\("unexpected_failure"\)/gu,
      )) {
        if (path.endsWith(join("model", "failure.ts"))) continue;
        const before = text.slice(
          Math.max(0, (match.index ?? 0) - 200),
          match.index,
        );
        if (!/withDetail\(/u.test(before)) offenders.push(path);
      }
    }
    expect(offenders).toEqual([]);
  });
});
