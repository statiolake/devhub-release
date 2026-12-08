// @vitest-environment jsdom

/**
 * The usage-limits readout at the foot of the Sidebar: nothing until a CLI has
 * reported, a slim bar per CLI that has, and the detail — a meter per window,
 * and the CLI that has not reported — in the row tooltip's lines.
 */

import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { pinTimeZone } from "../../../../test/timeZone";
import type { TooltipLineWire } from "../../../ipc/contract";
import { UsageLimits } from "./UsageLimits";

afterEach(cleanup);

// The reset reads on the local calendar: the zone is pinned, and NOW is
// 18:00 on 25 September in it.
pinTimeZone("Asia/Tokyo");

const NOW = Date.UTC(2026, 8, 25, 9, 0);
const HOUR = 60 * 60 * 1000;
const MINUTE = 60_000;

function tooltipOf(element: HTMLElement): readonly TooltipLineWire[] {
  return JSON.parse(
    element.dataset["tooltipLines"] ?? "[]",
  ) as TooltipLineWire[];
}

describe("the usage-limits readout", () => {
  it("draws nothing while neither CLI has reported", () => {
    const { container } = render(
      <UsageLimits
        limits={{ clis: [{ cli: "claude" }, { cli: "codex" }] }}
        now={NOW}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("draws a bar per CLI for its shortest window, coloured by its strictest window and captioned with it, every window as a meter on hover, and that the other has not reported", () => {
    render(
      <UsageLimits
        limits={{
          clis: [
            {
              cli: "claude",
              windows: [
                {
                  window: "5-hour",
                  durationMinutes: 300,
                  usedPercent: 12,
                  resetsAt: NOW + 2 * HOUR,
                },
                {
                  window: "7-day",
                  durationMinutes: 10_080,
                  usedPercent: 97.6,
                  resetsAt: NOW + 50 * HOUR,
                },
              ],
            },
            { cli: "codex" },
          ],
        }}
        now={NOW}
      />,
    );
    const readout = screen.getByRole("status");
    expect(readout).toHaveAccessibleName(
      "使用量の上限: Claude 12% 20:00 まで、7 日枠の上限にほぼ到達",
    );
    expect(readout).not.toHaveTextContent("Codex");
    const claude = readout.querySelector(".sidebar-usage-cli")!;
    // The five-hour window is the shorter: its number, its reset.
    expect(claude).toHaveTextContent("Claude12%7 日枠の上限にほぼ到達");
    expect(
      (
        claude.querySelector(".sidebar-usage-fill") as HTMLElement
      ).style.getPropertyValue("--usage-fill"),
    ).toBe("12%");
    // The seven-day window is at its limit: the row wears its colour, and the
    // caption under the bar says which window that is.
    expect(claude).toHaveAttribute("data-level", "at");
    expect(claude.querySelector(".sidebar-usage-caption")).toHaveTextContent(
      "7 日枠の上限にほぼ到達",
    );
    expect(tooltipOf(readout)).toEqual([
      { text: "Claude", style: "name" },
      {
        kind: "meter",
        label: "5 時間枠",
        usedPercent: 12,
        resetsAt: NOW + 2 * HOUR,
      },
      {
        kind: "meter",
        label: "7 日枠",
        usedPercent: 97.6,
        resetsAt: NOW + 50 * HOUR,
      },
      { text: "Codex", style: "name" },
      {
        text: "未取得",
        style: "note",
      },
    ]);
  });

  it("draws a plan without a five-hour limit (Ultra): its week on the row, every per-model week on hover", () => {
    render(
      <UsageLimits
        limits={{
          clis: [
            {
              cli: "claude",
              windows: [
                {
                  window: "7-day",
                  durationMinutes: 10_080,
                  usedPercent: 30,
                  resetsAt: NOW + 50 * HOUR,
                },
                {
                  window: "7-day Opus",
                  durationMinutes: 10_080,
                  usedPercent: 80,
                  resetsAt: NOW + 60 * HOUR,
                },
              ],
            },
          ],
        }}
        now={NOW}
      />,
    );
    const readout = screen.getByRole("status");
    // The account's week, the first of the equally long, is the row's number;
    // the per-model one nearer its limit colours it and names itself.
    expect(readout).toHaveAccessibleName(
      "使用量の上限: Claude 30% 9/27 まで、7 日枠（Opus）の上限に接近",
    );
    expect(tooltipOf(readout)).toEqual([
      { text: "Claude", style: "name" },
      {
        kind: "meter",
        label: "7 日枠",
        usedPercent: 30,
        resetsAt: NOW + 50 * HOUR,
      },
      {
        kind: "meter",
        label: "7 日枠（Opus）",
        usedPercent: 80,
        resetsAt: NOW + 60 * HOUR,
      },
    ]);
  });

  it("says on hover when each reader last read and why it could not since, and fades a row whose reader has not read for a while", () => {
    const window = {
      window: "5-hour",
      durationMinutes: 300,
      usedPercent: 40,
      resetsAt: NOW + HOUR,
    };
    render(
      <UsageLimits
        limits={{
          clis: [
            {
              cli: "claude",
              windows: [window],
              read: { at: NOW - 25 * MINUTE, by: "reader" },
              problem: {
                at: NOW - 2 * MINUTE,
                text: "no reading: Claude could not fetch its limits just now (its usage endpoint rate-limited it or could not be reached)",
              },
            },
            {
              cli: "codex",
              windows: [window],
              // One failed attempt just after a reading: not old yet.
              read: { at: NOW - 3 * MINUTE, by: "reader" },
              problem: {
                at: NOW - MINUTE,
                text: "codex stopped (exit code 1)",
              },
            },
          ],
        }}
        now={NOW}
      />,
    );
    const readout = screen.getByRole("status");
    const [claude, codex] = readout.querySelectorAll(".sidebar-usage-cli");
    expect(claude).toHaveAttribute("data-outdated", "true");
    expect(codex).not.toHaveAttribute("data-outdated");
    expect(readout).toHaveAccessibleName(
      "使用量の上限: Claude 40% 19:00 まで、17:35 以降未更新、Codex 40% 19:00 まで",
    );
    expect(tooltipOf(readout)).toEqual([
      { text: "Claude", style: "name" },
      { text: "17:35 に更新 · 25 分前", style: "muted" },
      {
        text: "この時刻以降未更新（17:58 に試行）: no reading: Claude could not fetch its limits just now (its usage endpoint rate-limited it or could not be reached)",
        style: "note",
      },
      {
        kind: "meter",
        label: "5 時間枠",
        usedPercent: 40,
        resetsAt: NOW + HOUR,
      },
      { text: "Codex", style: "name" },
      { text: "17:57 に更新 · 3 分前", style: "muted" },
      {
        text: "この時刻以降未更新（17:59 に試行）: codex stopped (exit code 1)",
        style: "note",
      },
      {
        kind: "meter",
        label: "5 時間枠",
        usedPercent: 40,
        resetsAt: NOW + HOUR,
      },
    ]);
  });

  it("says only when it was updated while the reader reads", () => {
    render(
      <UsageLimits
        limits={{
          clis: [
            {
              cli: "claude",
              windows: [{ window: "5-hour", usedPercent: 1 }],
              read: { at: NOW - 30_000, by: "reader" },
            },
          ],
        }}
        now={NOW}
      />,
    );
    const readout = screen.getByRole("status");
    expect(readout.querySelector(".sidebar-usage-cli")).not.toHaveAttribute(
      "data-outdated",
    );
    expect(tooltipOf(readout)).toContainEqual({
      text: "17:59 に更新 · たった今",
      style: "muted",
    });
  });

  it("says a read by a live Agent as such, and is not old while Agents read though the reader cannot", () => {
    render(
      <UsageLimits
        limits={{
          clis: [
            {
              cli: "claude",
              windows: [{ window: "5-hour", usedPercent: 1 }],
              read: { at: NOW - 2 * MINUTE, by: "agent" },
              problem: { at: NOW - 30 * MINUTE, text: "claude stopped" },
            },
          ],
        }}
        now={NOW}
      />,
    );
    const readout = screen.getByRole("status");
    expect(readout.querySelector(".sidebar-usage-cli")).not.toHaveAttribute(
      "data-outdated",
    );
    expect(tooltipOf(readout)).toEqual(
      expect.arrayContaining([
        { text: "17:58 にエージェントが更新 · 2 分前", style: "muted" },
        {
          text: "DevHub の読み取りに失敗（17:30 に試行）: claude stopped",
          style: "note",
        },
      ]),
    );
  });

  it("says quietly that a sign-in has no plan limits, and why a CLI was not read", () => {
    render(
      <UsageLimits
        limits={{
          clis: [
            { cli: "claude", note: "no_plan_limits" },
            { cli: "codex", note: "cli_not_found" },
          ],
        }}
        now={NOW}
      />,
    );
    const readout = screen.getByRole("status");
    expect(readout).toHaveAccessibleName(
      "使用量の上限: Claude プランの上限なし",
    );
    const rows = readout.querySelectorAll(".sidebar-usage-cli");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("Claudeプランの上限なし");
    expect(rows[0]).toHaveAttribute("data-planless", "true");
    // No bar, and no colour: there is no limit to approach.
    expect(rows[0]!.querySelector(".sidebar-usage-track")).toBeNull();
    expect(rows[0]).not.toHaveAttribute("data-level");
    expect(tooltipOf(readout)).toEqual([
      { text: "Claude", style: "name" },
      {
        text: "この Claude のサインインにはプランの上限なし: API キーまたはクラウドプロバイダー",
        style: "note",
      },
      { text: "Codex", style: "name" },
      {
        text: "未取得: 最初の Codex プロファイルのコマンドがこの Mac にない",
        style: "note",
      },
    ]);
  });

  it("draws the windows when a CLI has any, whatever the reader's note", () => {
    render(
      <UsageLimits
        limits={{
          clis: [
            {
              cli: "claude",
              note: "no_plan_limits",
              windows: [
                {
                  window: "5-hour",
                  durationMinutes: 300,
                  usedPercent: 40,
                  resetsAt: NOW + HOUR,
                },
              ],
            },
            { cli: "codex" },
          ],
        }}
        now={NOW}
      />,
    );
    const rows = screen
      .getByRole("status")
      .querySelectorAll(".sidebar-usage-cli");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("Claude40%");
  });

  it("shows the shortest window as reset, faded, once its last reading's reset has passed, rather than a longer window", () => {
    render(
      <UsageLimits
        limits={{
          clis: [
            {
              cli: "claude",
              windows: [
                {
                  window: "5-hour",
                  durationMinutes: 300,
                  usedPercent: 90,
                  resetsAt: NOW - HOUR,
                },
                {
                  window: "7-day",
                  durationMinutes: 10_080,
                  usedPercent: 80,
                  resetsAt: NOW + HOUR,
                },
              ],
            },
            {
              cli: "codex",
              windows: [
                {
                  window: "5-hour",
                  durationMinutes: 300,
                  usedPercent: 96,
                  resetsAt: NOW - HOUR,
                },
              ],
            },
          ],
        }}
        now={NOW}
      />,
    );
    const [claude, codex] = [
      ...screen.getByRole("status").querySelectorAll(".sidebar-usage-cli"),
    ];
    // The five-hour window has started again: empty, and faded.
    expect(claude).toHaveTextContent("Claude0%7 日枠の上限に接近");
    expect(claude).toHaveAttribute("data-stale", "true");
    expect(
      (
        claude.querySelector(".sidebar-usage-fill") as HTMLElement
      ).style.getPropertyValue("--usage-fill"),
    ).toBe("0%");
    // The seven-day window still colours the row, and the caption says so.
    expect(claude).toHaveAttribute("data-level", "near");
    expect(codex).toHaveTextContent(/^Codex0%$/u);
    // A reset window is not a warning.
    expect(codex).toHaveAttribute("data-level", "calm");
    expect(screen.getByRole("status")).toHaveAccessibleName(
      "使用量の上限: Claude 0% リセット済み、7 日枠の上限に接近、Codex 0% リセット済み",
    );
  });

  it("leaves the reset to the tooltip, reported or not", () => {
    render(
      <UsageLimits
        limits={{
          clis: [
            { cli: "codex", windows: [{ window: "weekly", usedPercent: 41 }] },
          ],
        }}
        now={NOW}
      />,
    );
    const codex = screen
      .getByRole("status")
      .querySelector(".sidebar-usage-cli")!;
    expect(codex).toHaveTextContent(/^Codex41%$/u);
  });

  it("colours a row by the shared rule: quiet below 75%, warning from 75%, danger from 90%", () => {
    const levels = [74, 75, 89, 90].map((usedPercent) => {
      render(
        <UsageLimits
          limits={{
            clis: [
              {
                cli: "claude",
                windows: [
                  {
                    window: "5-hour",
                    durationMinutes: 300,
                    usedPercent,
                    resetsAt: NOW + HOUR,
                  },
                ],
              },
            ],
          }}
          now={NOW}
        />,
      );
      const row = screen
        .getByRole("status")
        .querySelector(".sidebar-usage-cli")!;
      const level = row.getAttribute("data-level");
      // Its own window is the reason: nothing to caption.
      expect(row.querySelector(".sidebar-usage-caption")).toBeNull();
      cleanup();
      return level;
    });
    expect(levels).toEqual(["calm", "near", "near", "at"]);
  });

  it("gives every row's bar the same box, however long the words beside it", () => {
    // jsdom lays nothing out, so the stylesheet is applied and each bar's
    // placement read back: one grid for the readout, every row a subgrid of
    // it, every bar in the same column of it, the words in their own.
    const style = document.createElement("style");
    style.textContent = readFileSync("src/shell/styles/shell.css", "utf8");
    document.head.append(style);
    try {
      render(
        <UsageLimits
          limits={{
            clis: [
              {
                cli: "claude",
                windows: [
                  {
                    window: "5-hour",
                    durationMinutes: 300,
                    usedPercent: 5,
                    resetsAt: NOW + HOUR,
                  },
                  {
                    window: "7-day",
                    durationMinutes: 10_080,
                    usedPercent: 80,
                    resetsAt: NOW + 50 * HOUR,
                  },
                ],
              },
              {
                cli: "codex",
                windows: [{ window: "weekly", usedPercent: 100 }],
              },
            ],
          }}
          now={NOW}
        />,
      );
      const readout = screen.getByRole("status");
      const rows = [...readout.querySelectorAll(".sidebar-usage-cli")];
      expect(rows).toHaveLength(2);
      // Different words beside each bar: a caption on one, none on the other.
      expect(rows[0]!.querySelector(".sidebar-usage-caption")).not.toBeNull();
      expect(rows[1]!.querySelector(".sidebar-usage-caption")).toBeNull();
      expect(getComputedStyle(readout).display).toBe("grid");
      expect(getComputedStyle(readout).gridTemplateColumns).toBe(
        "3.6em minmax(16px, 1fr) 2.6em",
      );
      const boxes = rows.map((row) => {
        const track = row.querySelector(".sidebar-usage-track")!;
        expect(track.parentElement).toBe(row);
        return {
          row: [
            getComputedStyle(row).gridColumn,
            getComputedStyle(row).gridTemplateColumns,
          ],
          track: [
            getComputedStyle(track).gridColumn,
            getComputedStyle(track).width,
          ],
        };
      });
      expect(boxes[0]).toEqual({
        row: ["1 / -1", "subgrid"],
        track: ["2", ""],
      });
      expect(boxes[1]).toEqual(boxes[0]);
      const columns = (selector: string) =>
        rows.flatMap((row) =>
          [...row.querySelectorAll(selector)].map(
            (element) => getComputedStyle(element).gridColumn,
          ),
        );
      expect(columns(".sidebar-usage-name")).toEqual(["1", "1"]);
      expect(columns(".sidebar-usage-value")).toEqual(["3", "3"]);
      // The caption is under the bar, from its left edge to the row's end.
      expect(columns(".sidebar-usage-caption")).toEqual(["2 / -1"]);
    } finally {
      style.remove();
    }
  });
});
