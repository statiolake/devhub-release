import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { frameBase64, readConfined } from "./frames.js";
import { makeTempDir } from "../model/temp.testKit.js";

const scratch = makeTempDir("devhub-frames-");
const root = join(scratch, "vis");
mkdirSync(join(root, "js"), { recursive: true });
writeFileSync(join(root, "js", "a.js"), "ok");
writeFileSync(join(scratch, ".env"), "secret");
symlinkSync(join(scratch, ".env"), join(root, "out"));
describe("a frame's files", () => {
  it("reads a file under its directory", async () => {
    expect(frameBase64(await readConfined(root, "js/a.js"))).toBe(
      Buffer.from("ok").toString("base64"),
    );
  });

  it("refuses every way out of it", async () => {
    for (const path of [
      "../.env",
      "js/../../.env",
      "/etc/passwd",
      "js\\a.js",
      "",
      "a\0b",
    ]) {
      await expect(readConfined(root, path)).rejects.toThrow(
        "is not a path inside the frame's directory",
      );
    }
    await expect(readConfined(root, "out")).rejects.toThrow(
      "leads outside the frame's directory",
    );
  });
});
