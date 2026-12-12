// @vitest-environment jsdom

/**
 * Settings ▸ Editor: a control per Editor setting `[editor]` takes, made
 * from its declaration (`model/editorSettings.ts`): every one of them is on
 * the screen, a change is saved under its key, the default is no value, and
 * a value the schema refuses is said, not sent.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FILE_SETTINGS, fileName } from "../model/editorSettings";
import { SettingsApp } from "./SettingsApp";
import {
  testClient,
  testConfig,
  TEST_SAVE_DELAY_MS,
  TEST_SAVE_QUIET_MS,
} from "./testHarness";

afterEach(cleanup);

async function open(settings: Record<string, boolean | number | string> = {}) {
  const base = testConfig();
  const harness = testClient(
    testConfig({ editor: { ...base.editor, settings } }),
  );
  render(
    <SettingsApp client={harness.client} saveDelayMs={TEST_SAVE_DELAY_MS} />,
  );
  fireEvent.click(await screen.findByRole("tab", { name: "エディタ" }));
  await screen.findByText("tab_width");
  return harness;
}

const saved = (harness: Awaited<ReturnType<typeof open>>) =>
  harness.saves.at(-1)?.editor.settings;

describe("the Editor's settings on the Settings window", () => {
  it("has a control for every setting [editor] takes", async () => {
    await open();
    for (const setting of FILE_SETTINGS)
      expect(screen.getByText(fileName(setting.key))).toBeInTheDocument();
  });

  it("saves a switch and a field under the setting's key", async () => {
    const harness = await open();
    fireEvent.click(screen.getByLabelText("ignore_case"));
    await vi.waitFor(() => {
      expect(saved(harness)).toEqual({ "editor.ignore_case": true });
    });
    const field = screen.getByLabelText("tab_width");
    fireEvent.change(field, { target: { value: "2" } });
    fireEvent.blur(field);
    await vi.waitFor(() => {
      expect(saved(harness)).toEqual({
        "editor.ignore_case": true,
        "editor.tab_width": 2,
      });
    });
  });

  it("the default is no value: the key leaves the file", async () => {
    const harness = await open({ "editor.wrap": false });
    fireEvent.click(screen.getByLabelText("wrap"));
    await vi.waitFor(() => {
      expect(saved(harness)).toEqual({});
    });
  });

  it("says a value the schema refuses and sends nothing", async () => {
    const harness = await open();
    const field = screen.getByLabelText("tab_width");
    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.blur(field);
    await new Promise((resolve) => setTimeout(resolve, TEST_SAVE_QUIET_MS));
    expect(harness.saves).toEqual([]);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "tab_width: 0 is not a whole number from 1",
    );
  });
});
