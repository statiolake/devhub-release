// @vitest-environment jsdom

/**
 * The API part of the Usage popup's Claude section: absent with api_switch
 * off, a bar with a percentage and a short supplement below the 7-day bar
 * otherwise, the button that registers a missing key, read at once rather
 * than "not read yet", and never a key anywhere.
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
import type { TooltipLine } from "../../tooltip/lines";
import type {
  ApiUsageLineWire,
  UsageLimitsWire,
} from "../../../ipc/usageLimits";
import {
  apiUsageLine,
  type ApiLineFacts,
} from "../../../main/agent/apiUsageLine";
import { RETRY_LABEL } from "../../../model/noticeWords";
import {
  DEFAULT_API_KEY,
  REGISTER_SECRET,
  secretRef,
} from "../../../model/secretRef";
import { TooltipApp } from "../../tooltip/TooltipApp";
import { resetTooltipForTests, showTooltip } from "../../tooltip/tooltipState";
import { apiMeter, apiSupplement, apiUsedPercent } from "./apiUsage";
import { UsageLimits } from "./UsageLimits";

const NOW = Date.UTC(2026, 10, 21, 9, 0);
const KEY = "sk-ant-api03-SECRETVALUE";

const facts: ApiLineFacts = {
  apiSwitch: true,
  key: "registered",
  apiKey: secretRef(DEFAULT_API_KEY),
  limitUsd: 100,
  credit: {
    from: NOW,
    spendUsd: 23.4,
    countedUsd: 23.4,
    limitUsd: 100,
    remainingUsd: 76.6,
  },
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
function popupLines(api: ApiUsageLineWire | undefined): TooltipLine[] {
  const { container, unmount } = render(
    <UsageLimits limits={limits(api)} now={NOW} />,
  );
  const lines = JSON.parse(
    container
      .querySelector(".sidebar-usage")!
      .getAttribute("data-tooltip-lines")!,
  ) as TooltipLine[];
  // The Sidebar column itself carries no API line any more.
  expect(container.textContent).not.toContain("API");
  unmount();
  return lines;
}

let registered: unknown[] = [];
let readAgain = 0;

beforeEach(() => {
  registered = [];
  readAgain = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  window.devhub = {
    raiseFailure: () => undefined,
    registerSecret: (request: unknown) => {
      registered.push(request);
      return Promise.resolve();
    },
    readApiKeyAgain: () => {
      readAgain += 1;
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
function popup(lines: readonly TooltipLine[]) {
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
    expect(labels).toEqual(["5 時間枠", "週間枠", "API"]);
  });

  it("says each state in a short supplement", () => {
    const say = (more: Partial<ApiLineFacts>) =>
      apiSupplement(apiUsageLine({ ...facts, ...more })!);
    expect(say({ key: "missing" })).toBe("使用不可 · API キーが必要");
    expect(say({ key: { unread: "locked" } })).toBe(
      "使用不可 · API キーを読めない",
    );
    expect(say({ limitUsd: 0 })).toBe("上限に到達 · 月間上限 $0");
    expect(say({})).toBe("今月 ~$23.40 / $100.00（DevHub）");
    expect(say({ credit: { ...facts.credit, countedUsd: 100 } })).toBe(
      "今月 ~$100.00 / $100.00（DevHub） · 上限に到達",
    );
    expect(say({ credit: { ...facts.credit, exhausted: { at: NOW } } })).toBe(
      "クレジット切れ · API が拒否",
    );
    const unpriced = {
      ...facts.credit,
      countedUsd: 60,
      unpricedModels: ["claude-opus-5-99"],
    };
    expect(say({ credit: unpriced })).toBe(
      "今月 ~$60.00 / $100.00（DevHub） · 価格のない claude-opus-5-99 は最も高い価格で計算",
    );
    expect(say({ credit: { ...unpriced, countedUsd: 100 } })).toBe(
      "今月 ~$100.00 / $100.00（DevHub） · 上限に到達 · 価格のない claude-opus-5-99 は最も高い価格で計算",
    );
  });

  it("says that a spend not read whole keeps the API from use, and why", () => {
    const of = (unread: NonNullable<ApiLineFacts["credit"]["unread"]>) =>
      apiSupplement(
        apiUsageLine({ ...facts, credit: { ...facts.credit, unread } })!,
      );
    expect(of({ kind: "reading" })).toContain(
      "集計中 — 終わるまで API は使わない",
    );
    expect(of({ kind: "failed", why: "no home" })).toContain(
      "読めない記録があり、API は使わない: no home",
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
    expect(meter).toHaveTextContent("今月 ~$23.40 / $100.00（DevHub）");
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

  it("offers to register the key it needs, by a button the keyboard reaches", () => {
    const line = apiUsageLine({
      ...facts,
      key: "missing",
      apiKey: secretRef("devhub://work/anthropic-api-key"),
    })!;
    expect(line).toEqual({
      kind: "no-api-key",
      register: "devhub://work/anthropic-api-key",
    });
    const { container } = popup([apiMeter(line)]);
    const button = screen.getByRole("button", { name: REGISTER_SECRET });
    expect(button.tabIndex).toBe(0);
    fireEvent.click(button);
    // Which one, and nothing else: where it is typed is Settings' matter.
    expect(registered).toEqual([{ ref: "devhub://work/anthropic-api-key" }]);
    expect(container.textContent).not.toContain("devhub --tell");
    expect(container.textContent).not.toContain(KEY);
  });

  it("registers under DevHub's own name when the settings name no key", () => {
    expect(
      apiUsageLine({ ...facts, key: undefined, apiKey: undefined }),
    ).toEqual({ kind: "no-api-key", register: DEFAULT_API_KEY });
  });

  it("says why one that may be there cannot be read, with the button that reads it once more", () => {
    const line = apiUsageLine({ ...facts, key: { unread: "it is locked" } })!;
    popup([apiMeter(line)]);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: RETRY_LABEL }));
    expect(readAgain).toBe(1);
    expect(registered).toEqual([]);
    expect(apiMeter(line).explain).toBe("it is locked");
  });

  it("is not drawn before anything is known of the key", () => {
    expect(apiUsageLine({ ...facts, key: undefined })).toBeUndefined();
  });

  it("never carries a key value, in any state", () => {
    const states = [
      apiUsageLine({ ...facts, key: "missing" }),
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
