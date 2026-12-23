import { describe, expect, it } from "vitest";
import { machineFile } from "../../../model/workspaceFile";
import { SessionStore } from "../../session/host";
import { openPath } from "../../session/open";
import { FakePickers } from "../languageFeatures.testKit";
import { oneWindow } from "../tree.testKit";
import { vim } from "../vim.testKit";
import type { Platform } from "../../../model/keyNotation";

function opened(keys: string, platform: Platform, session?: SessionStore) {
  const pickers = new FakePickers();
  vim("a|b", { platform, language: { pickers }, session }).keys(keys);
  return pickers.kinds;
}

/** Buffer 1 as a file, so a write has a buffer to hand the page. */
const fileSession = () =>
  new SessionStore({
    session: openPath(oneWindow(), { file: machineFile("a.txt") }).session,
    effects: [],
  });

describe("the pickers from normal mode", () => {
  it("the Mac's Command keys", () => {
    expect(opened("<D-e><D-f><D-t><D-s>", "mac")).toEqual([
      "files",
      "grep",
      "buffers",
      "resume",
    ]);
  });

  it("Control-Shift on Windows and Linux; Control stays Vim's and write's", () => {
    for (const platform of ["windows", "linux"] as const) {
      expect(opened("<C-S-e><C-S-f><C-S-t><C-S-s>", platform)).toEqual([
        "files",
        "grep",
        "buffers",
        "resume",
      ]);
      const session = fileSession();
      expect(opened("<C-s><D-e>", platform, session)).toEqual([]);
      expect(
        session.effects.filter((effect) => effect.type === "writeBuffer"),
        platform,
      ).toEqual([{ type: "writeBuffer", buffer: 1, force: false }]);
    }
  });

  it("visual mode's <D-f> and <D-s> are search and write, not the pickers", () => {
    const pickers = new FakePickers();
    vim("[a] foo", { language: { pickers } })
      .keys("<D-f>foo<CR>")
      .isMode("visual");
    expect(pickers.kinds).toEqual([]);
  });

  it("with no pickers the command says so", () => {
    const v = vim("a|b").keys("<D-e>");
    expect(v.engine.message?.text).toContain("ピッカー");
  });
});
