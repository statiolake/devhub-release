// @vitest-environment jsdom

/**
 * The API part of the Usage popup's Claude section: absent with api_switch
 * off, a bar with a percentage and a short supplement below the 7-day bar
 * otherwise, the "(how…)" popover with the register command and Copy, read
 * at once rather than "not read yet", and never a key anywhere.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApiUsageLineWire,
  TooltipLineWire,
  UsageLimitsWire,
} from "../../../ipc/contract";
import {
  apiUsageLine,
  registerKey,
  type ApiLineFacts,
} from "../../../main/agent/apiUsageLine";
import { TooltipApp } from "../../tooltip/TooltipApp";
import { resetTooltipForTests, showTooltip } from "../../tooltip/tooltipState";
import { apiMeter, apiSupplement, apiUsedPercent } from "./apiUsage";
import { UsageLimits } from "./UsageLimits";

const NOW = Date.UTC(2026, 10, 21, 9, 0);
const KEY = "sk-ant-api03-SECRETVALUE";

const facts: ApiLineFacts = {
  apiSwitch: true,
  keyRegistered: true,
  apiKey: "devhub://local/anthropic-api-key",
  limitUsd: 100,
  credit: { from: NOW, spendUsd: 23.4, limitUsd: 100, remainingUsd: 76.6 },
  platform: "darwin",
};

function limits(api: ApiUsageLineWire | undefined): UsageLimitsWire {
  return {
    clis: [
      {
        cli: "claude",
        windows: [
          { window: "5-hour", durationMinutes: 300, usedPercent: 10 },
          { window: "7-day", durationMinutes: 10080, usedPercent: 30 },
        ],
        ...(api === undefined ? {} : { api }),
      },
    ],
  };
}

/** The popup's lines for this API part, as the Sidebar composes them. */
function popupLines(api: ApiUsageLineWire | undefined): TooltipLineWire[] {
  const { container, unmount } = render(
    <UsageLimits limits={limits(api)} now={NOW} />,
  );
  const lines = JSON.parse(
    container
      .querySelector(".sidebar-usage")!
      .getAttribute("data-tooltip-lines")!,
  ) as TooltipLineWire[];
  // The Sidebar column itself carries no API line any more.
  expect(container.textContent).not.toContain("API");
  unmount();
  return lines;
}

let copied: string[] = [];
let opened: string[] = [];

beforeEach(() => {
  copied = [];
  opened = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  window.devhub = {
    raiseFailure: () => undefined,
    openLink: (url: string) => {
      opened.push(url);
      return Promise.resolve();
    },
    writeClipboard: (text: string) => {
      copied.push(text);
      return Promise.resolve();
    },
  };
});

afterEach(() => {
  cleanup();
  resetTooltipForTests();
  vi.unstubAllGlobals();
  delete window.devhub;
});

/** Draw the popup with these lines, in the real tooltip box. */
function popup(lines: readonly TooltipLineWire[]) {
  const view = render(
    <TooltipApp windowSize={{ width: 1440, height: 900 }} column={248} />,
  );
  act(() =>
    showTooltip({ lines, anchor: { x: 8, y: 40, width: 232, height: 28 } }),
  );
  return view;
}

describe("the API part of the Usage popup", () => {
  it("is absent when api_switch is off", () => {
    expect(apiUsageLine({ ...facts, apiSwitch: false })).toBeUndefined();
    const lines = popupLines(undefined);
    expect(
      lines.some((line) => line.kind === "meter" && line.label === "API"),
    ).toBe(false);
  });

  it("sits directly below the 7-day bar", () => {
    const lines = popupLines(apiUsageLine(facts));
    const labels = lines.flatMap((line) =>
      line.kind === "meter" ? [line.label] : [],
    );
    expect(labels).toEqual(["5 時間枠", "7 日枠", "API"]);
  });

  it("says each state in a short supplement", () => {
    const say = (more: Partial<ApiLineFacts>) =>
      apiSupplement(apiUsageLine({ ...facts, ...more })!);
    expect(say({ keyRegistered: undefined })).toBe("使用不可 · API キーが必要");
    expect(say({ limitUsd: 0 })).toBe("上限に到達 · 月間上限 $0");
    expect(say({})).toBe("今月 ~$23.40 / $100（DevHub）");
    expect(say({ credit: { ...facts.credit, spendUsd: 100 } })).toBe(
      "今月 ~$100.00 / $100（DevHub） · 上限に到達",
    );
    expect(say({ credit: { ...facts.credit, exhausted: { at: NOW } } })).toBe(
      "クレジット切れ · API が拒否",
    );
  });

  it("measures DevHub's tracked spend / limit", () => {
    expect(apiUsedPercent({ kind: "spend", spendUsd: 25, limitUsd: 100 })).toBe(
      25,
    );
    expect(apiUsedPercent({ kind: "limit-zero" })).toBe(100);
    expect(apiMeter({ kind: "limit-zero" }).usedPercent).toBe(100);
  });

  it("draws the tracked spend hatched, with ~, and says it is DevHub's own", () => {
    const { container } = popup([apiMeter(apiUsageLine(facts)!)]);
    const meter = container.querySelector(".tooltip-meter")!;
    expect(meter).toHaveAttribute("data-estimate", "true");
    expect(meter).toHaveTextContent("~23%");
    expect(meter).toHaveTextContent("今月 ~$23.40 / $100（DevHub）");
    expect(
      container
        .querySelector(".tooltip-meter-track")!
        .getAttribute("aria-label"),
    ).toMatch(/このキーの DevHub での使用分だけを数え、他での使用は含まない/u);
  });

  it("draws no credit left as a solid red full bar, without ~", () => {
    const line = apiUsageLine({
      ...facts,
      credit: { ...facts.credit, exhausted: { at: NOW } },
    })!;
    expect(line).toEqual({ kind: "credit-exhausted", at: NOW });
    const { container } = popup([apiMeter(line)]);
    const meter = container.querySelector(".tooltip-meter")!;
    expect(meter).toHaveAttribute("data-level", "at");
    expect(meter).not.toHaveAttribute("data-estimate");
    expect(meter).toHaveTextContent("100%");
    expect(meter).not.toHaveTextContent("~");
    expect(meter).toHaveTextContent("クレジット切れ · API が拒否");
  });

  it("draws a $0 limit as a full bar in the danger ink", () => {
    const { container } = popup([apiMeter({ kind: "limit-zero" })]);
    const meter = container.querySelector(".tooltip-meter")!;
    expect(meter).toHaveAttribute("data-level", "at");
    expect(meter).toHaveTextContent("100%");
    expect(meter).toHaveTextContent("上限に到達 · 月間上限 $0");
    expect(meter).not.toHaveTextContent(/\boff\b/u);
  });

  it("colours the bar as the windows' bars are", () => {
    const { container } = popup([
      apiMeter({ kind: "spend", spendUsd: 95, limitUsd: 100 }),
    ]);
    const meter = container.querySelector(".tooltip-meter")!;
    expect(meter).toHaveAttribute("data-level", "at");
    expect(meter).toHaveTextContent("~95%");
  });

  it("opens how to register a key, with the command and Copy, by keyboard", async () => {
    const register = registerKey("devhub://work/anthropic-api-key", "darwin");
    const { container } = popup([apiMeter({ kind: "no-api-key", register })]);
    const how = screen.getByRole("button", { name: "（登録方法…）" });
    expect(how.tagName).toBe("BUTTON");
    fireEvent.click(how);
    const dialog = screen.getByRole("dialog", { name: "API キーを登録" });
    const consoleLink = screen.getByRole("link", { name: "Console" });
    expect(consoleLink).toHaveFocus();
    expect(consoleLink).toHaveAttribute(
      "href",
      "https://platform.claude.com/settings/keys",
    );
    fireEvent.click(consoleLink);
    expect(opened).toEqual(["https://platform.claude.com/settings/keys"]);
    expect(dialog).toHaveTextContent(
      "pbpaste | devhub --tell secrets set devhub://work/anthropic-api-key",
    );
    const copy = screen.getByRole("button", { name: "コピー" });
    expect(copy.tabIndex).toBe(0);
    fireEvent.click(copy);
    await vi.waitFor(() => expect(copy).toHaveTextContent("コピーしました"));
    expect(copied).toEqual([
      "pbpaste | devhub --tell secrets set devhub://work/anthropic-api-key",
    ]);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(how).toHaveFocus();
    expect(container.textContent).not.toContain(KEY);
  });

  it("names the stdin form off macOS", () => {
    const register = registerKey(undefined, "linux");
    expect(register).toMatchObject({
      command: "devhub --tell secrets set devhub://local/anthropic-api-key",
      setting: 'api_keys = ["devhub://local/anthropic-api-key"]',
      stdin: true,
      consoleUrl: "https://platform.claude.com/settings/keys",
    });
    popup([apiMeter({ kind: "no-api-key", register })]);
    fireEvent.click(screen.getByRole("button", { name: "（登録方法…）" }));
    expect(
      screen.getByRole("dialog", { name: "API キーを登録" }),
    ).toHaveTextContent("続けて Enter と Ctrl-D。");
  });

  it("never carries a key value, in any state", () => {
    const states = [
      apiUsageLine({ ...facts, keyRegistered: false }),
      apiUsageLine({ ...facts, limitUsd: 0 }),
      apiUsageLine(facts),
      apiUsageLine({
        ...facts,
        credit: { ...facts.credit, exhausted: { at: NOW } },
      }),
    ];
    const wire = JSON.stringify(states.map((one) => apiMeter(one!)));
    expect(wire).not.toContain(KEY);
    expect(wire).not.toContain("sk-ant");
  });
});
