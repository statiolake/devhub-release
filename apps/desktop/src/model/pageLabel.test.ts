import { describe, expect, it } from "vitest";
import { pageLabel } from "./pageLabel.js";

describe("a terminal page's label", () => {
  it("is the program in front and its folder's name", () => {
    expect(
      pageLabel({ title: "", command: "vim", cwd: "/home/u/src/devhub" }),
    ).toBe("vim · devhub");
    expect(pageLabel({ title: "", command: "zsh", cwd: "/srv/api/" })).toBe(
      "zsh · api",
    );
  });

  it("is the title the program set, whenever it set one", () => {
    expect(
      pageLabel({ title: "build: 3/7", command: "make", cwd: "/srv/api" }),
    ).toBe("build: 3/7");
    expect(pageLabel({ title: "   ", command: "make", cwd: "/srv/api" })).toBe(
      "make · api",
    );
  });

  it("says what it knows when the system said less", () => {
    expect(pageLabel({ title: "", command: "zsh", cwd: "" })).toBe("zsh");
    expect(pageLabel({ title: "", command: "", cwd: "/srv/api" })).toBe("api");
    expect(pageLabel({ title: "", command: "zsh", cwd: "/" })).toBe("zsh · /");
    expect(pageLabel({ title: "", command: "", cwd: "" })).toBe("");
  });
});
