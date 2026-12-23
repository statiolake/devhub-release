/** One set of names, and each sentence's piece made from it. */

import { describe, expect, it } from "vitest";
import {
  fileManager,
  machineCalled,
  machineName,
  machineNote,
  machinePrefix,
  machineWhere,
  type MachineNames,
} from "./machineName.js";

const said = (names: MachineNames) => [
  machineName(names),
  machineCalled(names),
  machineCalled(names, "の"),
  machinePrefix(names),
  machinePrefix(names, "で"),
  machineNote(names),
  machineWhere(names),
];

describe("what shows files outside DevHub", () => {
  it("has Finder on a Mac, and a file manager elsewhere", () => {
    expect(fileManager("で表示", "", "mac")).toBe("Finder で表示");
    expect(fileManager("で表示", "ログを", "mac")).toBe("ログを Finder で表示");
    expect(fileManager("で表示", "ログを", "linux")).toBe(
      "ログをファイルマネージャーで表示",
    );
  });
});

describe("how a sentence names a machine", () => {
  it.each<[MachineNames, readonly string[]]>([
    [{}, ["", "このマシン", "このマシンの", "", "", "", ""]],
    [
      { host: "build-box" },
      [
        "build-box",
        "build-box",
        "build-box の",
        "build-box の ",
        "build-box で ",
        "（build-box）",
        " on build-box",
      ],
    ],
    [
      { container: "api" },
      [
        "コンテナ api",
        "コンテナ api",
        "コンテナ api の",
        "コンテナ api の ",
        "コンテナ api で ",
        "（コンテナ api）",
        " in the container api",
      ],
    ],
    [
      { host: "build-box", container: "api" },
      [
        "build-box のコンテナ api",
        "build-box のコンテナ api",
        "build-box のコンテナ api の",
        "build-box のコンテナ api の ",
        "build-box のコンテナ api で ",
        "（build-box のコンテナ api）",
        " in the container api on build-box",
      ],
    ],
  ])("%o", (names, words) => {
    expect(said(names)).toEqual(words);
  });
});
