// @vitest-environment jsdom

/**
 * Escape in the Settings window.
 *
 * The window used to have no keyboard way out at all: nothing in the menu bar
 * carries an accelerator, `Cmd+W` is not claimed, and the page answered no key.
 * So Escape is answered here, and it means what Escape means everywhere on a
 * Mac — *back out of what I am in* — which is a ladder rather than a shortcut:
 * a sheet first, then the field that has the keyboard, then the window.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsApi } from "../ipc/settings";
import { SettingsApp } from "./SettingsApp";
import { testClient, testConfig } from "./settings.testKit";

Element.prototype.scrollIntoView = vi.fn();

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
    // Out of the field, and the window is still up: one press, one step.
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
    // The sheet went and the window stayed: one press, one step, again.
    expect(close).not.toHaveBeenCalled();
  });
});
