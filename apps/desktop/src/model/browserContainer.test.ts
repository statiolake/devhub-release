import { describe, expect, it } from "vitest";
import {
  containerLabel,
  containerOf,
  containerWords,
} from "./browserContainer.js";

describe("a browser tab's container, by name", () => {
  it("is the full session at 0, a secret container at 1, 2, 3 …", () => {
    expect(containerOf({ container: 0 })).toEqual({ kind: "full" });
    expect(containerOf({ container: 2 })).toEqual({
      kind: "secret",
      number: 2,
    });
    expect(containerLabel({ container: 2 }).short).toBe("シークレット 2");
    expect(containerWords({ container: 2 })).toBe("secret container 2");
  });

  it("is a folder's local files when its container serves one, never a secret container", () => {
    const tab = { container: 1, folder: "/Users/me/work/alpha" };
    expect(containerOf(tab)).toEqual({
      kind: "local",
      number: 1,
      folder: "/Users/me/work/alpha",
    });
    const label = containerLabel(tab);
    expect(label.short).toBe("ローカル alpha");
    expect(label.full).toContain("/Users/me/work/alpha のローカルファイル");
    expect(label.full).not.toMatch(/Secret|シークレット/u);
    expect(containerWords(tab)).toContain(
      "the local files of /Users/me/work/alpha",
    );
    expect(containerWords(tab)).not.toMatch(/secret/u);
  });
});
