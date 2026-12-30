// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { SettingsApi } from "../ipc/settings";
import { openSettings, testClient, testConfig } from "./settings.testKit";

afterEach(cleanup);

async function askToMove() {
  const harness = testClient(testConfig());
  const applied: string[] = [];
  const client: SettingsApi = {
    ...harness.client,
    socketApply: (socketName) => {
      applied.push(socketName);
      return harness.client.socketApply(socketName);
    },
  };
  await openSettings(client, "ターミナル");
  const field = await screen.findByRole("textbox", { name: /ソケット/u });
  fireEvent.change(field, { target: { value: "devhub-other" } });
  fireEvent.blur(field);
  fireEvent.click(await screen.findByRole("button", { name: "変更…" }));
  await screen.findByRole("alertdialog");
  return { applied };
}

/**
 * In the order the arrows and Return walk them. Only the sheet's: the screen
 * behind it has popups whose items are options too.
 */
function sheetOptions(): HTMLElement[] {
  return within(screen.getByRole("alertdialog")).getAllByRole("button");
}

function rows(): string[] {
  return sheetOptions().map((row) => row.textContent ?? "");
}

describe("changing the tmux socket", () => {
  it("offers two answers, with the one that changes nothing last, under Return", async () => {
    await askToMove();
    expect(rows()).toEqual(["ターミナルを移す", "現在のソケットのままにする"]);
    expect(sheetOptions().at(-1)).toHaveAttribute("data-kind", "primary");
  });

  it("says what moving costs, on the row that costs it", async () => {
    await askToMove();
    expect(
      screen.getByText(
        /現在のセッションは閉じてそこに作り直すので、実行中のものは止まります。/,
      ),
    ).toBeInTheDocument();
    // What is already on the socket is the other half of what it costs.
    expect(
      screen.getByText("そこにある DevHub のセッション"),
    ).toBeInTheDocument();
    expect(screen.getByText("そこにあるほかのセッション")).toBeInTheDocument();
  });

  it("moves nothing on Return, because keeping is the row it lands on", async () => {
    const { applied } = await askToMove();
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Enter" });
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
    expect(applied).toEqual([]);
  });

  it("moves nothing on Escape, which means what keeping means", async () => {
    const { applied } = await askToMove();
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
    expect(applied).toEqual([]);
  });

  it("moves the terminals on the second row", async () => {
    const { applied } = await askToMove();
    fireEvent.click(screen.getByRole("button", { name: "ターミナルを移す" }));
    await waitFor(() => {
      expect(applied).toEqual(["devhub-other"]);
    });
  });
});
