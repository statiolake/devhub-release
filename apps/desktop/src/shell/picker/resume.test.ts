import { afterEach, describe, expect, it } from "vitest";
import {
  awaitResumed,
  pickerClosed,
  resetResume,
  resumePicker,
  takeResumed,
} from "./resume";

afterEach(resetResume);

describe("resume: the last picker closed", () => {
  it("does nothing when none was closed, and reopens the last of any source", () => {
    expect(resumePicker()).toBe(false);
    const opened: string[] = [];
    pickerClosed(() => opened.push("files"));
    pickerClosed(() => opened.push("go to"));
    expect(resumePicker()).toBe(true);
    expect(opened).toEqual(["go to"]);
  });

  it("gives the picker of that kind what it was closed with, once", () => {
    awaitResumed("tab-picker", { query: "dev", active: "agent:1" });
    expect(takeResumed("workspace-picker")).toBeUndefined();
    expect(takeResumed("tab-picker")).toEqual({
      kind: "tab-picker",
      query: "dev",
      active: "agent:1",
    });
    expect(takeResumed("tab-picker")).toBeUndefined();
  });
});
