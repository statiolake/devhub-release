/**
 * `editor.diagnostics.*`: typed keys, Neovim's defaults, what they refuse,
 * and a buffer's own value.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";

describe(":set editor.diagnostics.*", () => {
  it("are Neovim's defaults: underline and signs, no virtual text", () => {
    const v = vim("|a");
    v.keys(":set editor.diagnostics.underline<CR>");
    expect(v.engine.message?.text).toBe(
      "editor.diagnostics.underline = true (the default)",
    );
    v.keys(":set editor.diagnostics.signs<CR>");
    expect(v.engine.message?.text).toBe(
      "editor.diagnostics.signs = true (the default)",
    );
    v.keys(":set editor.diagnostics.virtual_text<CR>");
    expect(v.engine.message?.text).toBe(
      'editor.diagnostics.virtual_text = "off" (the default)',
    );
  });

  it("refuses a value its type does not have, and the old flag string", () => {
    const v = vim("|a");
    v.keys(":set editor.diagnostics.virtual_text currentline<CR>");
    expect(v.engine.message?.text).toMatch(/^E: /u);
    v.keys(":set editor.diagnostics underline,signs<CR>");
    expect(v.engine.message?.text).toMatch(/^E: /u);
    v.keys(":set editor.diagnostics.virtual_text<CR>");
    expect(v.engine.message?.text).toBe(
      'editor.diagnostics.virtual_text = "off" (the default)',
    );
  });

  it("is set for this buffer by :set, the narrowest scope", () => {
    const v = vim("|a");
    v.keys(":set editor.diagnostics.virtual_text current_line<CR>");
    v.keys(":set editor.diagnostics.virtual_text<CR>");
    expect(v.engine.message?.text).toBe(
      'editor.diagnostics.virtual_text = "current_line" (this buffer)',
    );
  });
});
