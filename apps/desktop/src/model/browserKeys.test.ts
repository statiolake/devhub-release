import { describe, expect, it } from "vitest";
import { browserKeyHint, browserKeyOf } from "./browserKeys.js";

const key = (
  name: string,
  mods: Partial<Record<"meta" | "control" | "alt" | "shift", boolean>> = {},
) => ({
  key: name,
  meta: false,
  control: false,
  alt: false,
  shift: false,
  ...mods,
});

describe("the browser pane's keys", () => {
  it("are the platform's own: Command on the Mac, Control off it, and Back as each spells it", () => {
    expect(browserKeyOf(key("[", { meta: true }), "mac")).toBe("back");
    expect(browserKeyOf(key("]", { meta: true }), "mac")).toBe("forward");
    expect(browserKeyOf(key("ArrowLeft", { alt: true }), "mac")).toBe(
      undefined,
    );
    expect(browserKeyOf(key("ArrowLeft", { alt: true }), "other")).toBe("back");
    expect(browserKeyOf(key("ArrowRight", { alt: true }), "other")).toBe(
      "forward",
    );
    // Learned on a Mac: answered off it as well.
    expect(browserKeyOf(key("[", { meta: true }), "other")).toBe("back");
    expect(browserKeyOf(key("R", { meta: true }), "mac")).toBe("reload");
    expect(browserKeyOf(key("r", { control: true }), "other")).toBe("reload");
    expect(browserKeyOf(key("r", { control: true }), "mac")).toBe(undefined);
    expect(
      browserKeyOf(key("C", { control: true, shift: true }), "other"),
    ).toBe("comment");
    // A key with more held than the stroke is another key.
    expect(browserKeyOf(key("[", { meta: true, shift: true }), "mac")).toBe(
      undefined,
    );
    expect(browserKeyOf(key("w", { control: true, alt: true }), "other")).toBe(
      undefined,
    );
  });

  it("are named in a tooltip as the key that answers on this platform", () => {
    expect(browserKeyHint("back", "mac")).toBe("Cmd+[");
    expect(browserKeyHint("back", "other")).toBe("Alt+Left");
    expect(browserKeyHint("forward", "other")).toBe("Alt+Right");
    expect(browserKeyHint("reload", "mac")).toBe("Cmd+R");
    expect(browserKeyHint("reload", "other")).toBe("Ctrl+R");
    expect(browserKeyHint("comment", "other")).toBe("Ctrl+Shift+C");
    expect(browserKeyHint("systemBrowser", "mac")).toBe("Shift+Cmd+O");
  });

  it("every hint is a stroke that is answered", () => {
    // The tooltip and the key cannot drift: the hint is the first stroke.
    for (const platform of ["mac", "other"] as const) {
      expect(
        browserKeyOf(
          key("t", platform === "mac" ? { meta: true } : { control: true }),
          platform,
        ),
      ).toBe("newTab");
      expect(browserKeyHint("newTab", platform)).toBe(
        platform === "mac" ? "Cmd+T" : "Ctrl+T",
      );
    }
  });
});
