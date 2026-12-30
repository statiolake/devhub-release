// @vitest-environment jsdom

/** The ladder of `SettingsApp.tsx`. */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsApi } from "../ipc/settings";
import { SettingsApp } from "./SettingsApp";
import { testClient, testConfig } from "./settings.testKit";

afterEach(cleanup);

async function settings() {
  const harness = testClient(testConfig());
  const close = vi.fn(() => Promise.resolve());
  const client: SettingsApi = { ...harness.client, close };
  render(<SettingsApp client={client} />);
  await screen.findByRole("tablist", { name: "設定のセクション" });
  return { close };
}

function escape() {
  fireEvent.keyDown(document, { key: "Escape" });
}

describe("Escape in Settings", () => {
  it("closes the window when nothing is holding the keyboard", async () => {
    const { close } = await settings();
    escape();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("closes it from a control that is not a field", async () => {
    const { close } = await settings();
    screen.getByRole("tab", { name: "ターミナル" }).focus();
    escape();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("closes it from a switch just pressed: nothing is typed into one", async () => {
    const { close } = await settings();
    screen.getByRole("switch", { name: "サウンドを鳴らす" }).focus();
    escape();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("leaves the field first, and closes on the second press", async () => {
    const { close } = await settings();
    fireEvent.click(screen.getByRole("tab", { name: "ターミナル" }));
    const field = await screen.findByRole("textbox", { name: /ソケット/u });
    field.focus();
    expect(document.activeElement).toBe(field);

    escape();
    expect(document.activeElement).not.toBe(field);
    expect(close).not.toHaveBeenCalled();

    escape();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("keeps what was typed: leaving a field is not undoing it", async () => {
    const { close } = await settings();
    fireEvent.click(screen.getByRole("tab", { name: "ターミナル" }));
    const field = await screen.findByRole("textbox", { name: /ソケット/u });
    field.focus();
    fireEvent.change(field, { target: { value: "devhub-other" } });
    escape();
    expect(field).toHaveValue("devhub-other");
    expect(close).not.toHaveBeenCalled();
  });

  it("is the sheet's, while a sheet is up", async () => {
    const { close } = await settings();
    fireEvent.click(screen.getByRole("tab", { name: "ターミナル" }));
    const field = await screen.findByRole("textbox", { name: /ソケット/u });
    fireEvent.change(field, { target: { value: "devhub-other" } });
    fireEvent.blur(field);
    fireEvent.click(await screen.findByRole("button", { name: "変更…" }));
    const sheet = await screen.findByRole("alertdialog");

    fireEvent.keyDown(sheet, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });
});
