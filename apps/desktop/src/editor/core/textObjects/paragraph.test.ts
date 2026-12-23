import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";

describe("ip and ap", () => {
  it("ip takes the lines of a paragraph, or of blank lines", () => {
    vim("|a\nb\n\nc").keys("dip").is("|\nc");
    vim("a\nb\n|\n\nc").keys("dip").is("a\nb\n|c");
    vim("|a\n  \t\nb").keys("dip").is("|  \t\nb");
  });

  it("ap adds the blank lines after, or before the last paragraph", () => {
    vim("|a\nb\n\nc").keys("dap").is("|c");
    vim("a\n\n|b\nc").keys("dap").is("|a");
  });

  it("ap on blank lines takes the paragraph after them", () => {
    vim("a\n|\nb\n\nc").keys("dap").is("a\n|\nc");
  });

  it("take counts", () => {
    vim("|a\n\nb\n\nc").keys("d2ap").is("|c");
    vim("|a\n\nb\n\nc").keys("d2ip").is("|b\n\nc");
    vim("|a\n\nb\n\nc").keys("d3ip").is("|\nc");
  });

  it("fail where the count is more than the text has", () => {
    const v = vim("|a\n\nb").keys("d3ap");
    expect(v.engine.lastFailed).toBe(true);
    v.is("|a\n\nb");
  });

  it("make a selection linewise", () => {
    vim("[a]\nb\n\nc").keys("ipd").is("|\nc");
  });

  it("extend a selection over lines", () => {
    vim("[a\nb]\n\nc\n\nd").keys("ipd").is("|c\n\nd");
    vim("[a]\n\nb\n\nc").keys("apapd").is("|c");
    vim("[a]\n\nb\n\nc").keys("ipipipd").is("|\nc");
  });

  it("extend a selection whose head is above its anchor backward", () => {
    vim("a\nb\n\n[|c\nd]").keys("ipd").is("a\n|b");
    vim("a\nb\n\n[|c\nd]").keys("ipipd").is("|");
    vim("a\nb\n\n[|c\nd]").keys("2ipd").is("|");
    vim("a\nb\n\n[|c\nd]").keys("apd").is("|");
    vim("x\n\na\nb\n\n[|c\nd]").keys("apd").is("x\n|");
    const v = vim("[|a\nb]").keys("ip");
    v.is("[|a\nb]");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("N cursors: each extends its own selection backward", () => {
    vim("a\n\n[|b\nc]\n\nd\n\n[|e\nf]").keys("ipd").is("a\n‖\n|d");
  });

  it("extend over a single-line paragraph already selected linewise", () => {
    vim("[a]\n\nb", { mode: "visualLine" }).keys("ipd").is("|b");
  });

  it("stop at a line that starts a paragraph, as } does", () => {
    vim("|a\nb\n.PP\nc\n\nd").keys("dip").is("|.PP\nc\n\nd");
    vim("a\nb\n.PP\n|c\n\nd").keys("dip").is("a\nb\n|\nd");
  });

  it("work at every cursor", () => {
    vim("|a\nb\n\n|c\nd").keys("dip").is("|");
    vim("|a\nb\n\n|c\nd").keys("dap").is("|");
    vim("|a\n‖b\n\nc").keys("dip").is("|\nc");
    vim("[a]\nb\n\n[c]\nd").keys("ipd").is("|");
  });
});
