import { describe, expect, it } from "vitest";
import { entryName, tableHeading } from "./tomlPath.js";

describe("what a list's entry is told by", () => {
  it("is its id, else its name, else nothing", () => {
    expect(entryName({ name: "Claude", id: "claude" })).toBe("claude");
    expect(entryName({ name: "standup", every: "1d" })).toBe("standup");
    expect(entryName({ path: "/home/user" })).toBeUndefined();
    expect(entryName("claude")).toBeUndefined();
  });
});

describe("the heading of a table", () => {
  it("quotes a key as the file does, and says an entry of a list", () => {
    expect(tableHeading(["themes", "My own"])).toBe('[themes."My own"]');
    expect(tableHeading(["agent_profiles"], true)).toBe("[[agent_profiles]]");
  });
});
