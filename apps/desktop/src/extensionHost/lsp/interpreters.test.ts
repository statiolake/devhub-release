/**
 * The settings `interpreters.ts` reads: one that `PROGRAM_SETTINGS` lacks would
 * let a repository name a program that main never judges.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROGRAM_SETTINGS } from "../../model/workspaceSettings.js";
import { honouredSettings } from "./interpreters.js";
import { programSettingsOf } from "../../model/workspaceSettings.js";

describe("the settings DevHub runs a program by", () => {
  it("are each one whose program main judges", () => {
    const source = readFileSync(
      new URL("./interpreters.ts", import.meta.url),
      "utf8",
    );
    const read = [
      ...source.matchAll(/settingsSection\(\s*workspace,\s*"([^"]+)"/gu),
    ].map((match) => match[1]);
    expect(read.length).toBeGreaterThan(0);
    for (const key of read) expect(PROGRAM_SETTINGS).toContain(key);
  });
});

describe("the programs a server is given", () => {
  it("are each the absolute path main judges: the folder's for a relative one, and in it for a ~ or another variable, none expanded", () => {
    const given = honouredSettings(
      {
        ruff: {
          path: ["~/bin/ruff", "${env:HOME}/ruff", "/opt/ruff"],
          interpreter: [".venv/bin/python"],
        },
        python: {
          defaultInterpreterPath: "${workspaceFolder}/.venv/bin/python",
          pythonPath: "../elsewhere/python",
        },
        other: { path: "x" },
      },
      "/work/app",
    );
    expect(given).toEqual({
      ruff: {
        path: [
          "/work/app/~/bin/ruff",
          "/work/app/${env:HOME}/ruff",
          "/opt/ruff",
        ],
        interpreter: ["/work/app/.venv/bin/python"],
      },
      python: {
        defaultInterpreterPath: "/work/app/.venv/bin/python",
        pythonPath: "/work/elsewhere/python",
      },
      other: { path: "x" },
    });
    expect(programSettingsOf(given)).toEqual([
      { key: "ruff.path", value: "/work/app/~/bin/ruff" },
      { key: "ruff.path", value: "/work/app/${env:HOME}/ruff" },
      { key: "ruff.path", value: "/opt/ruff" },
      { key: "ruff.interpreter", value: "/work/app/.venv/bin/python" },
      {
        key: "python.defaultInterpreterPath",
        value: "/work/app/.venv/bin/python",
      },
      { key: "python.pythonPath", value: "/work/elsewhere/python" },
    ]);
  });
});
