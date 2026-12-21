// @vitest-environment jsdom

/**
 * What every Agent's grants start at (`[browser] agent_access`, `[secrets]
 * agent_access`): one switch per grant on the General screen, each written
 * to its own table, all off by default.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsApp } from "./SettingsApp";
import { testClient, testConfig, TEST_SAVE_DELAY_MS } from "./testHarness";

afterEach(() => {
  cleanup();
});

describe("the default grants of the Agents", () => {
  it("are off by default, and the program grant is written to [secrets], the browser's to [browser]", async () => {
    const { saves, client } = testClient(testConfig());
    render(<SettingsApp client={client} saveDelayMs={TEST_SAVE_DELAY_MS} />);
    const programs = await screen.findByRole("switch", {
      name: "コマンドと SSH にシークレットを渡す",
    });
    const privateTabs = screen.getByRole("switch", {
      name: "プライベート（ブラウザ）",
    });
    expect(programs).not.toBeChecked();
    expect(privateTabs).not.toBeChecked();
    fireEvent.click(programs);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.secrets.agentAccess).toEqual([
        "secrets_for_programs",
      ]);
    });
    expect(saves.at(-1)?.browser.agentAccess).toEqual([]);
    fireEvent.click(privateTabs);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.browser.agentAccess).toEqual(["private"]);
    });
    expect(saves.at(-1)?.secrets.agentAccess).toEqual(["secrets_for_programs"]);
  });
});
