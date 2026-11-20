/**
 * The wheel's one request (`SCROLL_LUA`) in a real Neovim: it scrolls,
 * says by how many screen rows, and says when it could not.
 *
 * DevHub's own Neovim (`testNeovim.ts`).
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SCROLL_LUA } from "./smoothScroll";
import { TEST_NVIM } from "../../main/editor/testNeovim";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** The answer and the topline after a request of `n` rows from `top`. */
function scroll(n: number, top: number): { answer: unknown[]; top: number } {
  const directory = mkdtempSync(join(tmpdir(), "devhub-scroll-"));
  directories.push(directory);
  const chunk = join(directory, "scroll.lua");
  writeFileSync(chunk, SCROLL_LUA);
  const script = join(directory, "run.lua");
  // Line 20 wraps over two rows (the window is 80 columns).
  writeFileSync(
    script,
    `
vim.o.columns = 80
vim.o.lines = 24
vim.o.mouse = 'a'
local lines = {}
for i = 1, 100 do lines[i] = 'line ' .. i end
lines[20] = string.rep('x', 120)
vim.api.nvim_buf_set_lines(0, 0, -1, false, lines)
vim.wo.wrap = true
vim.fn.winrestview({ topline = ${String(top)}, lnum = ${String(top)} })
local f = assert(loadfile(${JSON.stringify(chunk)}))
local a = f(vim.api.nvim_get_current_win(), ${String(n)}, 1, 0, 0)
io.stdout:write(vim.json.encode({ a, vim.fn.line('w0') }))
`,
  );
  const [answer, line] = JSON.parse(
    execFileSync(TEST_NVIM as string, ["--clean", "--headless", "-l", script])
      .toString()
      .trim(),
  ) as [unknown[], number];
  return { answer, top: line };
}

describe.skipIf(TEST_NVIM === undefined)("the wheel's request", () => {
  it("scrolls by rows and says how many", () => {
    expect(scroll(3, 1)).toEqual({ answer: [1, [], 3], top: 4 });
    expect(scroll(-2, 10)).toEqual({ answer: [1, [], -2], top: 8 });
  });

  it("counts a wrapped line by all its rows", () => {
    expect(scroll(1, 20)).toEqual({ answer: [1, [], 2], top: 21 });
  });

  it("says when it could not go", () => {
    expect(scroll(-1, 1).answer[0]).toBe(0);
  });
});
