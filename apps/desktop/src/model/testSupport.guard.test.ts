/**
 * What ships imports no test support (`testSupport.testKit.ts`): a fake or a
 * fixture that DevHub's own code reached would be built into the app.
 */

import { describe, expect, it } from "vitest";
import { relativeImports, sourceFiles } from "./sourceImports.testKit.js";
import { isTestSupport } from "./testSupport.testKit.js";

describe("test support", () => {
  const files = sourceFiles();

  it("is imported by no file that ships", () => {
    const shipped = files.filter((path) => !isTestSupport(path));
    expect(shipped.length).toBeGreaterThan(500);
    const wrong = shipped.flatMap((path) =>
      relativeImports(path)
        // The app's own `test` directory, beside `src`, is all test support.
        .filter(
          (target) =>
            target.startsWith("../test/") ||
            isTestSupport(`${target.replace(/\.[jt]sx?$/u, "")}.ts`),
        )
        .map((target) => `${path} imports ${target}`),
    );
    expect(wrong).toEqual([]);
  });

  it("has no name of another shape", () => {
    const others = files.filter(
      (path) =>
        !isTestSupport(path) &&
        /(?:^|\/)testing\/|(?:^|\/)(?:test|fake|mock|stub)[A-Z][^/]*$|(?:[Ff]ixture|[Tt]est[Kk]it|[Hh]arness|\.testing)[^/]*$/u.test(
          path,
        ),
    );
    expect(others).toEqual([]);
  });

  it("is told by its name", () => {
    for (const path of [
      "main/pane/paneService.test.ts",
      "main/ownedProcess.testKit.ts",
      "main/runtime/runtime.contract.suite.ts",
      "main/runtime/fakeSsh.fixture.ts",
      "model/testSupport.testKit.ts",
    ])
      expect(isTestSupport(path), path).toBe(true);
    for (const path of [
      "main/pane/paneService.ts",
      "main/web/testing.ts",
      "shell/latest.ts",
    ])
      expect(isTestSupport(path), path).toBe(false);
  });
});
