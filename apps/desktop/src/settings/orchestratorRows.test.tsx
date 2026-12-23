// @vitest-environment jsdom

/**
 * General ▸ Orchestrator: the rows made from the table's declaration
 * (`model/configTables/orchestrator.ts`). A setting at its default is an
 * empty field that shows the default, and emptying the field sets it back.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../model/config";
import { DEFAULT_ORCHESTRATOR } from "../model/config.testKit";
import { SettingsApp } from "./SettingsApp";
import { testClient, testConfig } from "./settings.testKit";

afterEach(cleanup);

async function open(orchestrator: Partial<Config["orchestrator"]> = {}) {
  const harness = testClient(
    testConfig({ orchestrator: { ...DEFAULT_ORCHESTRATOR, ...orchestrator } }),
  );
  render(<SettingsApp client={harness.client} />);
  await screen.findByLabelText("Orchestrator のフォルダ");
  return harness;
}

function type(label: string, value: string) {
  const field = screen.getByLabelText(label);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
  return field;
}

describe("the Orchestrator's rows", () => {
  it("are empty at the default, which shows through", async () => {
    await open();
    for (const [label, shown] of [
      ["Orchestrator のフォルダ", "~/orchestrator"],
      ["Orchestrator のイベント", "*"],
      ["Orchestrator の許可", DEFAULT_ORCHESTRATOR.permissions.join(", ")],
      ["Orchestrator の節約のしきい値", "80"],
      ["Orchestrator の実行中のタスク", "5"],
      ["Orchestrator の GitHub の取得間隔", "90s"],
    ] as const) {
      expect(screen.getByLabelText(label)).toHaveValue("");
      expect(screen.getByLabelText(label)).toHaveAttribute(
        "placeholder",
        shown,
      );
    }
  });

  it("save what is typed as the value the setting has", async () => {
    const { saves } = await open();
    type("Orchestrator の実行中のタスク", "3");
    type("Orchestrator のイベント", "*, !timer.*");
    type("Orchestrator の GitHub の取得間隔", "3m");
    await vi.waitFor(() => {
      expect(saves.at(-1)?.orchestrator).toEqual({
        ...DEFAULT_ORCHESTRATOR,
        max_running: 3,
        events: ["*", "!timer.*"],
        github: { ...DEFAULT_ORCHESTRATOR.github, interval: "3m" },
      });
    });
  });

  it("go back to the default when they are emptied", async () => {
    const { saves } = await open({ max_running: 3, root: "/work" });
    type("Orchestrator の実行中のタスク", "");
    type("Orchestrator のフォルダ", "");
    await vi.waitFor(() => {
      expect(saves.at(-1)?.orchestrator).toEqual(DEFAULT_ORCHESTRATOR);
    });
  });

  it("say why a value is not one, and save nothing", async () => {
    const { saves } = await open();
    expect(type("Orchestrator の実行中のタスク", "21")).toBeInvalid();
    expect(type("Orchestrator の許可", "git push")).toBeInvalid();
    expect(screen.getByText(/"git push" は取り消せないか/u)).toBeVisible();
    expect(
      type("Orchestrator のイベント", "human.unmanage_agent"),
    ).toBeInvalid();
    expect(saves).toEqual([]);
  });
});

describe("the Orchestrator's timers", () => {
  const TICK = { name: "tick", interval: "5m" };
  const at = (n: number, what: string) =>
    `Orchestrator のタイマー ${String(n)} の${what}`;
  const add = () => {
    fireEvent.click(screen.getByRole("button", { name: "タイマーを追加" }));
  };

  it("have a field each for the name and the interval, and are saved as the file has them", async () => {
    const { saves } = await open({ timers: [TICK] });
    expect(screen.getByLabelText(at(1, "名前"))).toHaveValue("tick");
    type(at(1, "間隔"), "10m");
    await vi.waitFor(() => {
      expect(saves.at(-1)?.orchestrator.timers).toEqual([
        { name: "tick", interval: "10m" },
      ]);
    });
  });

  it("are added once both are said, the row staying the one it was", async () => {
    const { saves } = await open({ timers: [TICK] });
    add();
    const interval = screen.getByLabelText(at(2, "間隔"));
    type(at(2, "名前"), "sweep");
    expect(saves).toEqual([]);
    type(at(2, "間隔"), "1h");
    await vi.waitFor(() => {
      expect(saves.at(-1)?.orchestrator.timers).toEqual([
        TICK,
        { name: "sweep", interval: "1h" },
      ]);
    });
    expect(screen.getByLabelText(at(2, "間隔"))).toBe(interval);
  });

  it("say what is wrong of the half typed, and of two of one name", async () => {
    const { saves } = await open({ timers: [TICK] });
    add();
    expect(type(at(2, "名前"), "-")).toBeInvalid();
    expect(type(at(2, "名前"), "tick")).toBeValid();
    expect(type(at(2, "間隔"), "1s")).toBeInvalid();
    expect(type(at(2, "間隔"), "1h")).toBeInvalid();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "タイマー tick が 2 つ",
    );
    expect(saves).toEqual([]);
  });

  it("leave no blank row behind, and keep one with a word in it", async () => {
    await open();
    add();
    const name = screen.getByLabelText(at(1, "名前"));
    const interval = screen.getByLabelText(at(1, "間隔"));
    fireEvent.blur(name, { relatedTarget: interval });
    expect(name).toBeInTheDocument();
    fireEvent.keyDown(interval, { key: "Escape" });
    expect(name).not.toBeInTheDocument();
    add();
    type(at(1, "名前"), "tick");
    fireEvent.keyDown(screen.getByLabelText(at(1, "間隔")), { key: "Escape" });
    expect(screen.getByLabelText(at(1, "名前"))).toHaveValue("tick");
  });
});
