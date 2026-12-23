import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  replaceDirectory,
  sweepStaged,
  writeFileAtomic,
} from "./atomicFile.js";
import { makeTempDir } from "./temp.testKit.js";

const modeOf = (path: string) => (statSync(path).mode & 0o777).toString(8);

describe("a file DevHub replaces", () => {
  it("removes what a write of it that never ended left, and nothing else", () => {
    const folder = makeTempDir("devhub-json-");
    const path = join(folder, "state.json");
    // No process has this number: it is over what a system gives.
    const gone = "999999999";
    const kept = [
      "state.json",
      `state.json.${String(process.pid)}.0123abcd.tmp`,
      `state.json.bak.${gone}.0123abcd.tmp`,
      `other.json.${gone}.0123abcd.tmp`,
      `state.json.${gone}`,
      "state.json.corrupt.1",
    ];
    const left = [
      `state.json.${gone}.0123abcd.tmp`,
      `state.json.tmp.${gone}.1700000000000`,
    ];
    for (const name of [...kept, ...left])
      writeFileSync(join(folder, name), "");
    sweepStaged(path);
    expect(readdirSync(folder).sort()).toEqual([...kept].sort());
  });

  it("is the person's alone, in a folder that is where DevHub makes it", () => {
    const folder = makeTempDir("devhub-json-");
    const path = join(folder, "made", "deeper", "one.json");
    writeFileAtomic(path, "[1]");
    expect(modeOf(path)).toBe("600");
    expect(modeOf(join(folder, "made"))).toBe("700");
    expect(modeOf(join(folder, "made", "deeper"))).toBe("700");
    // A folder that was there keeps the mode it has.
    mkdirSync(join(folder, "theirs"));
    chmodSync(join(folder, "theirs"), 0o755);
    writeFileAtomic(join(folder, "theirs", "one.json"), "[1]");
    expect(modeOf(join(folder, "theirs"))).toBe("755");
  });

  it("is as it was when it could not be replaced, with nothing left beside it", () => {
    const folder = makeTempDir("devhub-json-");
    const path = join(folder, "taken.json");
    // A folder with something in it is where the file should go.
    mkdirSync(path);
    writeFileSync(join(path, "kept"), "kept");
    expect(() => {
      writeFileAtomic(path, "[1]");
    }).toThrow();
    expect(readdirSync(folder)).toEqual(["taken.json"]);
    expect(readFileSync(join(path, "kept"), "utf8")).toBe("kept");
  });
});

describe("a directory DevHub makes", () => {
  it("is there whole, in place of what was, or is as it was", async () => {
    const folder = makeTempDir("devhub-dir-");
    const path = join(folder, "made", "1.0.0");
    const fill = (name: string) => (staged: string) => {
      writeFileSync(join(staged, name), name);
      return name;
    };
    expect(await replaceDirectory(path, fill("one"))).toBe("one");
    expect(readdirSync(path)).toEqual(["one"]);
    await replaceDirectory(path, fill("two"));
    expect(readdirSync(path)).toEqual(["two"]);
    await expect(
      replaceDirectory(path, (staged) => {
        fill("three")(staged);
        throw new Error("the archive is cut off");
      }),
    ).rejects.toThrow("the archive is cut off");
    expect(readdirSync(path)).toEqual(["two"]);
    expect(readdirSync(join(folder, "made"))).toEqual(["1.0.0"]);
    // One a DevHub that died was filling goes at the next.
    mkdirSync(join(folder, "2.0.0.999999999.0123abcd.tmp"));
    writeFileSync(join(folder, "2.0.0.999999999.0123abcd.tmp", "half"), "");
    await replaceDirectory(join(folder, "2.0.0"), fill("two"));
    expect(readdirSync(folder).sort()).toEqual(["2.0.0", "made"]);
  });
});
