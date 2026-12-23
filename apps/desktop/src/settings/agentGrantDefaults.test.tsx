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
import { testClient, testConfig } from "./settings.testKit";

afterEach(() => {
  cleanup();
});

describe("the default grants of the Agents", () => {
  it("are off by default, and the program grant is written to [secrets], the browser's to [browser]", async () => {
    const { saves, client } = testClient(testConfig());
    render(<SettingsApp client={client} />);
    const programs = await screen.findByRole("switch", {
      name: "コマンドにシークレットを渡す",
    });
    const privateTabs = screen.getByRole("switch", {
      name: "プライベート（ブラウザ）",
    });
    expect(programs).not.toBeChecked();
    expect(privateTabs).not.toBeChecked();
    fireEvent.click(programs);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.secrets.agent_access).toEqual([
        "secrets_for_programs",
      ]);
    });
    expect(saves.at(-1)?.browser.agent_access).toEqual([]);
    fireEvent.click(privateTabs);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.browser.agent_access).toEqual(["private"]);
    });
    expect(saves.at(-1)?.secrets.agent_access).toEqual([
      "secrets_for_programs",
    ]);
  });

  it("writes the ssh grant to [ssh], beside the keys", async () => {
    const { saves, client } = testClient(testConfig());
    render(<SettingsApp client={client} />);
    const ssh = await screen.findByRole("switch", { name: "SSH を使う" });
    expect(ssh).not.toBeChecked();
    fireEvent.click(ssh);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.ssh.agent_access).toEqual(["ssh"]);
    });
    expect(saves.at(-1)?.secrets.agent_access).toEqual([]);
  });

  it("writes the grant to ask other Agents to [agents], beside their other settings", async () => {
    const { saves, client } = testClient(testConfig());
    render(<SettingsApp client={client} />);
    const ask = await screen.findByRole("switch", {
      name: "ほかのエージェントに横で聞く",
    });
    expect(ask).not.toBeChecked();
    fireEvent.click(ask);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agents.agent_access).toEqual(["ask_agents"]);
    });
    expect(saves.at(-1)?.agents.resume_after_limit).toBe(true);
  });
});
