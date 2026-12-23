import { describe, expect, it } from "vitest";
import {
  laneColorToken,
  primaryLane,
  projectsTooltip,
  statusLetter,
} from "./projectStatus.js";

describe("statusLetter", () => {
  it("takes the first letter of the last word", () => {
    expect(statusLetter("Todo")).toBe("T");
    expect(statusLetter("In Progress")).toBe("P");
    expect(statusLetter("In Review")).toBe("R");
    expect(statusLetter("done")).toBe("D");
  });

  it("skips emoji and punctuation", () => {
    expect(statusLetter("🚧 In Progress")).toBe("P");
    expect(statusLetter("✅ Done!")).toBe("D");
    expect(statusLetter("(Blocked) - waiting...")).toBe("W");
    expect(statusLetter("🎉")).toBeUndefined();
  });

  it("takes the first character of a Japanese name", () => {
    expect(statusLetter("進行中")).toBe("進");
    expect(statusLetter("レビュー待ち")).toBe("レ");
    expect(statusLetter("対応中 レビュー")).toBe("レ");
  });

  it("has no letter for nothing", () => {
    expect(statusLetter(null)).toBeUndefined();
    expect(statusLetter("  ")).toBeUndefined();
  });
});

describe("primaryLane", () => {
  const lanes = [
    { ref: "acme/1", title: "Triage", lane: null },
    { ref: "acme/2", title: "Other", lane: "Todo" },
    { ref: "acme/3", title: "widget", lane: "Done" },
  ];
  it("prefers the board named like the repository", () => {
    expect(primaryLane(lanes, "Widget")?.lane).toBe("Done");
  });
  it("else the first with a status", () => {
    expect(primaryLane(lanes)?.ref).toBe("acme/2");
    expect(
      primaryLane([{ ref: "acme/1", title: "Triage", lane: null }]),
    ).toBeUndefined();
  });
});

describe("projectsTooltip", () => {
  it("lists every board with its lane", () => {
    expect(
      projectsTooltip([
        { ref: "acme/4", title: "DevHub Roadmap", lane: "In Review" },
        { ref: "acme/1", title: "Triage", lane: null },
      ]),
    ).toBe("Projects: DevHub Roadmap — In Review; Triage");
  });
});

describe("laneColorToken", () => {
  it("maps known colours and leaves the rest muted", () => {
    expect(laneColorToken("GREEN")).toBe("--status-idle");
    expect(laneColorToken("GRAY")).toBeUndefined();
    expect(laneColorToken(undefined)).toBeUndefined();
  });
});
