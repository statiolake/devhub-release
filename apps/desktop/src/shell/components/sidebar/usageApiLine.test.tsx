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
  TooltipContentWire,
  TooltipLineWire,
  UsageLimitsWire,
} from "../../../ipc/contract";
import {
  apiUsageLine,
  registerKey,
  type ApiLineFacts,
} from "../../../main/agent/apiUsageLine";
import { TooltipApp } from "../../tooltip/TooltipApp";
import { apiMeter, apiSupplement, apiUsedPercent } from "./apiUsage";
import { UsageLimits } from "./UsageLimits";

const NOW = Date.UTC(2026, 10, 21, 9, 0);
const KEY = "sk-ant-api03-SECRETVALUE";

const facts: ApiLineFacts = {
  apiSwitch: true,
  keyRegistered: true,
  apiKeySecret: "anthropic-api-key",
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

let push: ((tooltip: TooltipContentWire | undefined) => void) | undefined;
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
    onTheme: () => () => undefined,
    onTooltip: (listener: (t: TooltipContentWire | undefined) => void) => {
      push = listener;
      return () => (push = undefined);
    },
    reportTooltipSize: () => undefined,
    reportTooltipPointer: () => undefined,
    openExternalUrl: (url: string) => {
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
  vi.unstubAllGlobals();
  delete window.devhub;
});

/** Draw the popup with these lines, on the real tooltip page. */
function popup(lines: readonly TooltipLineWire[]) {
  const view = render(<TooltipApp />);
  act(() => push?.({ lines }));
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
    expect(labels).toEqual(["5-hour", "7-day", "API"]);
  });

  it("says each state in a short supplement", () => {
    const say = (more: Partial<ApiLineFacts>) =>
      apiSupplement(apiUsageLine({ ...facts, ...more })!);
    expect(say({ keyRegistered: undefined })).toBe(
      "unavailable · requires API key",
    );
    expect(say({ limitUsd: 0 })).toBe("limit reached · monthly limit $0");
    expect(say({})).toBe("~$23.40 / $100 this month (DevHub)");
    expect(say({ credit: { ...facts.credit, spendUsd: 100 } })).toBe(
      "~$100.00 / $100 this month (DevHub) · limit reached",
    );
    expect(say({ credit: { ...facts.credit, exhausted: { at: NOW } } })).toBe(
      "credit exhausted · API refused",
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
    expect(meter).toHaveTextContent("~$23.40 / $100 this month (DevHub)");
    expect(
      container
        .querySelector(".tooltip-meter-track")!
        .getAttribute("aria-label"),
    ).toMatch(/only DevHub's use of the key is counted, not use elsewhere/u);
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
    expect(meter).toHaveTextContent("credit exhausted · API refused");
  });

  it("draws a $0 limit as a full bar in the danger ink", () => {
    const { container } = popup([apiMeter({ kind: "limit-zero" })]);
    const meter = container.querySelector(".tooltip-meter")!;
    expect(meter).toHaveAttribute("data-level", "at");
    expect(meter).toHaveTextContent("100%");
    expect(meter).toHaveTextContent("limit reached · monthly limit $0");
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
    const register = registerKey("anthropic-api-key", "darwin");
    const { container } = popup([apiMeter({ kind: "no-api-key", register })]);
    const how = screen.getByRole("button", { name: "(how…)" });
    expect(how.tagName).toBe("BUTTON");
    fireEvent.click(how);
    const dialog = screen.getByRole("dialog", { name: "Register the API key" });
    const consoleLink = screen.getByRole("link", { name: "Console" });
    expect(consoleLink).toHaveFocus();
    expect(consoleLink).toHaveAttribute(
      "href",
      "https://platform.claude.com/settings/keys",
    );
    fireEvent.click(consoleLink);
    expect(opened).toEqual(["https://platform.claude.com/settings/keys"]);
    expect(dialog).toHaveTextContent(
      "pbpaste | devhub --tell secrets set anthropic-api-key",
    );
    const copy = screen.getByRole("button", { name: "Copy" });
    expect(copy.tabIndex).toBe(0);
    fireEvent.click(copy);
    await vi.waitFor(() => expect(copy).toHaveTextContent("Copied"));
    expect(copied).toEqual([
      "pbpaste | devhub --tell secrets set anthropic-api-key",
    ]);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(how).toHaveFocus();
    expect(container.textContent).not.toContain(KEY);
  });

  it("names the stdin form off macOS", () => {
    const register = registerKey(undefined, "linux");
    expect(register).toMatchObject({
      command: "devhub --tell secrets set anthropic-api-key",
      stdin: true,
      consoleUrl: "https://platform.claude.com/settings/keys",
    });
    popup([apiMeter({ kind: "no-api-key", register })]);
    fireEvent.click(screen.getByRole("button", { name: "(how…)" }));
    expect(
      screen.getByRole("dialog", { name: "Register the API key" }),
    ).toHaveTextContent("Then Enter and Ctrl-D.");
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
