// @vitest-environment jsdom

/**
 * Settings ▸ Editor: a control per Editor setting `[editor]` takes, made
 * from its declaration (`model/editorSettings.ts`): every one of them is on
 * the screen, a change is saved under its key, the default is no value, and
 * a value the schema refuses is said, not sent.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FILE_SETTINGS, fileName } from "../model/editorSettings";
import { settingsPlace } from "../model/settingsSections";
import { knownServerFor, serverTable } from "../model/knownLanguageServers";
import { SettingsApp } from "./SettingsApp";
import { testClient, testConfig, TEST_SAVE_QUIET_MS } from "./settings.testKit";

afterEach(cleanup);

async function open(settings: Record<string, boolean | number | string> = {}) {
  const base = testConfig();
  const harness = testClient(
    testConfig({ editor: { ...base.editor, settings } }),
  );
  render(<SettingsApp client={harness.client} />);
  fireEvent.click(await screen.findByRole("tab", { name: "エディタ" }));
  await screen.findByText("tab_width");
  return harness;
}

const saved = (harness: Awaited<ReturnType<typeof open>>) =>
  harness.saves.at(-1)?.editor.settings;

describe("the language servers to add", () => {
  it("adds one with a press, whole, and then lists it as configured", async () => {
    const harness = await open();
    fireEvent.click(screen.getByRole("button", { name: "pyright を追加" }));
    await vi.waitFor(() => {
      expect(harness.saves.at(-1)?.editor.language_servers).toEqual({
        pyright: serverTable(knownServerFor("python")!),
      });
    });
    expect(screen.queryByRole("button", { name: "pyright を追加" })).toBeNull();
  });

  it("opened for a language, that one's button has the keys, and nothing is written", async () => {
    const harness = testClient(testConfig());
    let show: ((place: string) => void) | undefined;
    render(
      <SettingsApp
        client={{
          ...harness.client,
          subscribeSection: (listener) => {
            show = listener;
            return () => undefined;
          },
        }}
      />,
    );
    await screen.findByRole("tab", { name: "エディタ" });
    act(() => {
      show?.(settingsPlace("Editor", "rust"));
    });
    expect(
      await screen.findByRole("button", { name: "rust-analyzer を追加" }),
    ).toHaveFocus();
    expect(harness.saves).toEqual([]);
  });
});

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
      "tab_width: 0 は 1 以上の整数ではありません",
    );
  });
});
