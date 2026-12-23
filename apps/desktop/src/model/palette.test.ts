import { describe, expect, it } from "vitest";
import { CODE_TOKENS, PART_TOKENS } from "../frameParts/names.js";
import { codeColors } from "./themes/codeRoles.js";
import { DEVHUB_THEMES } from "./themes/devhubThemes.js";
import {
  APPEARANCE_PROPERTIES,
  frameProperties,
  isPaletteColor,
  paletteStyleSheet,
  paletteVariables,
  type ShellPalette,
} from "./palette.js";

const solarized: ShellPalette = {
  base: "light",
  surface: "#fdf6e3",
  chrome: "#eee8d5",
  ink: "#586e75",
  accent: "#268bd2",
  accentInk: "#fdf6e3",
  error: "#dc322f",
  warning: "#b58900",
  info: "#268bd2",
  hint: "#657b83",
  working: "#b25000",
  waiting: "#0a66d0",
  idle: "#1d7f36",
  done: "#8250df",
  pinned: "#9a7400",
  bond: "#a67c00",
  groups: ["#6a5988", "#356d73"],
  code: codeColors(DEVHUB_THEMES[0]!),
};

describe("paletteVariables", () => {
  it("sets the anchors, the severities and the colours that mean one thing, and nothing else, so tokens.css keeps the derivation", () => {
    const names = paletteVariables(solarized).map(([name]) => name);
    expect(names).toEqual([
      "color-scheme",
      "--chrome",
      "--surface",
      "--primary",
      "--accent",
      "--accent-ink",
      "--severity-error",
      "--severity-warning",
      "--severity-info",
      "--severity-hint",
      "--status-working",
      "--status-waiting",
      "--status-idle",
      "--status-done",
      "--pinned",
      "--bond",
      "--group-1",
      "--group-2",
    ]);
  });

  it("resolves color-scheme from the base theme", () => {
    const scheme = (base: ShellPalette["base"]) =>
      paletteVariables({ ...solarized, base }).find(
        (entry) => entry[0] === "color-scheme",
      )?.[1];
    expect(scheme("light")).toBe("light");
    expect(scheme("dark")).toBe("dark");
  });
});

describe("paletteStyleSheet", () => {
  it("is the same mapping the page applies, as a :root rule", () => {
    const sheet = paletteStyleSheet(solarized);
    for (const [name, value] of paletteVariables(solarized)) {
      expect(sheet).toContain(`${name}: ${value};`);
    }
    expect(sheet.startsWith(":root {")).toBe(true);
  });
});

describe("an extension's web frame", () => {
  it("is told what is a public token of the UI parts, and nothing else", () => {
    for (const name of APPEARANCE_PROPERTIES.filter((one) =>
      one.startsWith("--"),
    ))
      expect([...PART_TOKENS, ...CODE_TOKENS]).toContain(name.slice(2));
    expect(frameProperties([["--no-token", "1px"]])).toEqual([]);
  });

  it("has each under the UI parts' name", () => {
    expect(
      frameProperties([
        ["color-scheme", "dark"],
        ["--surface", "#111111"],
      ]),
    ).toEqual([
      ["color-scheme", "dark"],
      ["--dh-surface", "#111111"],
    ]);
  });
});

describe("isPaletteColor", () => {
  it("accepts what a theme can legitimately produce", () => {
    for (const color of [
      "#fff",
      "#ffffff",
      "#ffffff80",
      "rgb(1, 2, 3)",
      "rgba(1, 2, 3, 0.5)",
    ]) {
      expect(isPaletteColor(color), color).toBe(true);
    }
  });

  it("refuses anything that could end a declaration", () => {
    for (const color of [
      "red; background: url(http://example.invalid)",
      "} :root { --primary: red",
      "var(--primary)",
      "",
    ]) {
      expect(isPaletteColor(color), color).toBe(false);
    }
  });
});
