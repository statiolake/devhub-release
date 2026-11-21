// @vitest-environment jsdom

/**
 * The Claude section's API line in the Usage widget: spend against the hard
 * monthly limit, off at $0, Unknown with its reason, Unavailable without an
 * API key, and the register popover from mouse and keyboard.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiUsageLineWire } from "../../../ipc/contract";
import { apiUsageLine, registerKey } from "../../../main/agent/apiUsageLine";
import { UsageLimits } from "./UsageLimits";

afterEach(cleanup);

const NOW = Date.UTC(2026, 10, 21, 9, 0);
const KEY = "sk-ant-api03-SECRETVALUE";
const ADMIN = "sk-ant-admin01-SECRETVALUE";

function draw(api: ApiUsageLineWire, copy = vi.fn(() => Promise.resolve())) {
  const view = render(
    <UsageLimits
      limits={{
        clis: [
          {
            cli: "claude",
            windows: [
              { window: "5-hour", durationMinutes: 300, usedPercent: 10 },
            ],
            api,
          },
        ],
      }}
      now={NOW}
      copy={copy}
      openUrl={() => undefined}
    />,
  );
  return { ...view, copy };
}

const facts = {
  keyRegistered: true,
  apiKeySecret: "anthropic-api-key",
  adminKeySecret: undefined,
  limitUsd: 100,
  platform: "darwin" as NodeJS.Platform,
};

describe("the API line", () => {
  it("shows the spend against the limit", () => {
    const line = apiUsageLine({
      ...facts,
      credit: { kind: "spend", spendUsd: 23.4, readAt: NOW },
    });
    const { container } = draw(line);
    expect(screen.getByText("API $23.40 / $100 (今月)")).toBeInTheDocument();
    expect(container.textContent).not.toContain(KEY);
  });

  it("says the limit is reached", () => {
    draw(
      apiUsageLine({
        ...facts,
        credit: { kind: "spend", spendUsd: 100.5, readAt: NOW },
      }),
    );
    expect(screen.getByText(/limit reached/u)).toBeInTheDocument();
  });

  it("says off at a limit of $0", () => {
    draw(
      apiUsageLine({
        ...facts,
        limitUsd: 0,
        credit: { kind: "spend", spendUsd: 3, readAt: NOW },
      }),
    );
    expect(screen.getByText("API: off (monthly limit $0)")).toBeInTheDocument();
  });

  it("shows Unknown (Register Admin Key) with no Admin key, and its popover from the keyboard", async () => {
    const line = apiUsageLine({
      ...facts,
      credit: {
        kind: "unavailable",
        why: "no Admin API key is named ([claude] admin_key_secret or admin_key_env)",
      },
    });
    const { copy } = draw(line);
    const button = screen.getByRole("button", {
      name: "API: Unknown (Register Admin Key) — not used",
    });
    button.focus();
    // A native button activates on Enter and Space; jsdom's is a click.
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog", {
      name: "Register the Admin key",
    });
    expect(dialog).toHaveTextContent(
      "pbpaste | devhub --tell secrets set anthropic-admin-key",
    );
    expect(dialog).toHaveTextContent("Console > Settings > Admin keys");
    const copyButton = screen.getByRole("button", { name: "Copy" });
    expect(copyButton).toHaveFocus();
    fireEvent.click(copyButton);
    await screen.findByRole("button", { name: "Copied" });
    expect(copy).toHaveBeenCalledWith(
      "pbpaste | devhub --tell secrets set anthropic-admin-key",
    );
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button).toHaveFocus();
  });

  it("shows why the Admin key was refused, never a key", () => {
    const line = apiUsageLine({
      ...facts,
      credit: {
        kind: "unavailable",
        why: `the cost report answered HTTP 401 ${ADMIN}`,
      },
    });
    const { container } = draw(line);
    expect(
      screen.getByText("API: Unknown (Admin key refused) — not used"),
    ).toBeInTheDocument();
    expect(JSON.stringify(line)).not.toContain(ADMIN);
    expect(container.innerHTML).not.toContain(ADMIN);
  });

  it("shows Unavailable with no API key, with the command for this platform", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const line = apiUsageLine({
        ...facts,
        keyRegistered: undefined,
        apiKeySecret: "my-claude-key",
        platform,
        credit: { kind: "unavailable", why: "not read yet" },
      });
      draw(line);
      fireEvent.click(screen.getByRole("button", { name: "API: Unavailable" }));
      const dialog = screen.getByRole("dialog", {
        name: "Register the API key",
      });
      expect(dialog).toHaveTextContent("Console > Settings > API keys");
      if (platform === "darwin")
        expect(dialog).toHaveTextContent(
          "pbpaste | devhub --tell secrets set my-claude-key",
        );
      else {
        expect(dialog).toHaveTextContent(
          "devhub --tell secrets set my-claude-key",
        );
        expect(dialog).not.toHaveTextContent("pbpaste");
        expect(dialog).toHaveTextContent("Ctrl-D");
      }
      cleanup();
    }
  });

  it("names the default secret when none is configured", () => {
    expect(registerKey("api", undefined, "darwin").command).toBe(
      "pbpaste | devhub --tell secrets set anthropic-api-key",
    );
  });
});
