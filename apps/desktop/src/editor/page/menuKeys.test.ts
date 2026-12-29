import { describe, expect, it } from "vitest";
import { menuLabel } from "./menuKeys";

const accelerator = (key: string) => menuLabel("x", [[key]]).accelerator;

describe("a key in a native menu's column", () => {
  it("is every key with a name, by Electron's", () => {
    expect(accelerator("<PageUp>")).toBe("PageUp");
    expect(accelerator("<S-Up>")).toBe("Shift+Up");
    expect(accelerator("<C-Space>")).toBe("Ctrl+Space");
    expect(accelerator("<Esc>")).toBe("Escape");
  });

  it("never reads a plus as what joins the parts", () => {
    expect(accelerator("<C-+>")).toBe("Ctrl+Plus");
  });

  it("is a character by its capital, and a function key by itself", () => {
    expect(accelerator("<C-a>")).toBe("Ctrl+A");
    expect(accelerator("G")).toBe("Shift+G");
    expect(accelerator("<F5>")).toBe("F5");
  });

  it("is none for a key that is never pressed", () => {
    expect(accelerator("<Paste>")).toBeUndefined();
  });

  it("is said after the title where Electron has no name for it", () => {
    expect(menuLabel("x", [["<Help>"]]).accelerator).toBeUndefined();
  });
});
