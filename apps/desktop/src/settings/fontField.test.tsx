// @vitest-environment jsdom

/**
 * The Agent pane's font family, and by it every free-text field of the window:
 * one component.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FONT_FAMILY_RULE } from "../model/fontFamily";
import { terminalFontStack } from "../shell/terminal/theme";
import type { SettingsApi } from "../ipc/settings";
import {
  openSettings,
  testClient,
  testConfig,
  TEST_SAVE_QUIET_MS,
} from "./settings.testKit";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("style");
});

function harness(terminalFontFamily = "SF Mono") {
  const config = testConfig();
  const { saves, client } = testClient({
    ...config,
    appearance: {
      ...config.appearance,
      terminal_font_family: terminalFontFamily,
    },
  });
  return {
    client,
    families: () => saves.map((save) => save.appearance.terminal_font_family),
  };
}

async function openFontField(client: SettingsApi) {
  // General, not Terminal: the field styles the Agent pane, which is the one
  // text surface DevHub still draws for itself.
  await openSettings(client, "一般");
  return screen.getByLabelText("エージェントペーンのフォントファミリー");
}

const type = (field: HTMLElement, value: string) => {
  fireEvent.change(field, { target: { value } });
};

describe("the agent pane font family field", () => {
  it("carries every spelling a person types through to the save", async () => {
    for (const family of [
      "Menlo",
      "JetBrains Mono, Menlo, monospace",
      '"Fira Code"',
      "SF Mono",
    ]) {
      // Started from something else each time, so that every spelling below is
      // a change.
      const { families, client } = harness("ui-monospace");
      const field = await openFontField(client);

      type(field, family);
      fireEvent.blur(field);

      await vi.waitFor(() => {
        expect(families()).toEqual([family]);
      });
      cleanup();
    }
  });

  it("saves nothing while the field is being typed into", async () => {
    const { families, client } = harness();
    const field = await openFontField(client);

    for (const step of ["", "M", "Me", "Men", "Menl", "Menlo"]) {
      type(field, step);
    }

    await new Promise((resolve) => setTimeout(resolve, TEST_SAVE_QUIET_MS));
    expect(families()).toEqual([]);
    expect(screen.getByText(/未反映/)).toBeInTheDocument();
  });

  it("states the rule for an empty family rather than sending it", async () => {
    const { families, client } = harness();
    const field = await openFontField(client);

    type(field, "");
    fireEvent.blur(field);

    await new Promise((resolve) => setTimeout(resolve, TEST_SAVE_QUIET_MS));
    expect(families()).toEqual([]);
    expect(screen.getByRole("alert")).toHaveTextContent(FONT_FAMILY_RULE);
    // The typing is kept: nothing is reverted behind the person's back.
    expect(
      screen.getByLabelText("エージェントペーンのフォントファミリー"),
    ).toHaveValue("");
  });

  it("commits on Return without leaving the field", async () => {
    const { families, client } = harness();
    const field = await openFontField(client);

    type(field, "Menlo");
    fireEvent.keyDown(field, { key: "Enter" });

    await vi.waitFor(() => {
      expect(families()).toEqual(["Menlo"]);
    });
  });

  it("sets this window's monospace text in the family DevHub is on", async () => {
    const { client } = harness("Example Mono");
    const field = await openFontField(client);
    const mono = () =>
      document.documentElement.style.getPropertyValue("--font-mono");

    expect(mono()).toBe(terminalFontStack("Example Mono"));

    type(field, "Other");
    expect(mono()).toBe(terminalFontStack("Example Mono"));

    type(field, "Other Mono");
    fireEvent.blur(field);
    await vi.waitFor(() => {
      expect(mono()).toBe(terminalFontStack("Other Mono"));
    });
  });

  it("puts back what is in effect on Escape", async () => {
    const { families, client } = harness();
    const field = await openFontField(client);

    type(field, "Menl");
    fireEvent.keyDown(field, { key: "Escape" });

    await new Promise((resolve) => setTimeout(resolve, TEST_SAVE_QUIET_MS));
    expect(families()).toEqual([]);
    expect(
      screen.getByLabelText("エージェントペーンのフォントファミリー"),
    ).toHaveValue("SF Mono");
  });
});
