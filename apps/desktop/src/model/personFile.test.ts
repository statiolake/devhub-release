import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writePersonFile } from "./personFile.js";
import { makeTempDir } from "./temp.testKit.js";

describe("a file of the person's, written", () => {
  it("is written where its link leads, keeps its mode, and has nothing left beside it", async () => {
    const folder = makeTempDir("devhub-person-");
    const kept = join(folder, "dotfiles");
    mkdirSync(kept);
    const target = join(kept, "settings.toml");
    writeFileSync(target, "a = 1\n");
    chmodSync(target, 0o644);
    // What a DevHub that was killed in a write left there.
    writeFileSync(`${target}.999999999.0123abcd.tmp`, "a =");
    const link = join(folder, "settings.toml");
    symlinkSync(target, link);
    await writePersonFile(link, "a = 2\n");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("a = 2\n");
    expect(statSync(target).mode & 0o777).toBe(0o644);
    expect(readdirSync(kept)).toEqual(["settings.toml"]);
    expect(readdirSync(folder).sort()).toEqual(["dotfiles", "settings.toml"]);
  });
});
