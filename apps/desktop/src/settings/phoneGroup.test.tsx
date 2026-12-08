// @vitest-environment jsdom

/**
 * General → Phone: the QR code a phone signs in with, the phones signed in,
 * and — the point of most of these — that what goes wrong is said there.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WebSignInApi, WebStatusWire } from "../ipc/web";
import { PhoneGroup } from "./PhoneGroup";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const RUNNING: WebStatusWire = {
  enabled: true,
  listening: "127.0.0.1:8787",
  url: "https://box.tail.ts.net",
  sessions: [],
};

function client(overrides: Partial<WebSignInApi> = {}): WebSignInApi {
  return {
    status: vi.fn(() => Promise.resolve(RUNNING)),
    showCode: vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        value: {
          url: "https://box.tail.ts.net/#signin=abc",
          expiresAt: Date.now() + 5 * 60_000,
          modules: ["111", "101", "111"],
        },
      }),
    ),
    signOutAll: vi.fn(() =>
      Promise.resolve({ ok: true as const, value: RUNNING }),
    ),
    ...overrides,
  };
}

describe("Settings → Phone", () => {
  it("shows a QR code for the page's address", async () => {
    const api = client();
    render(<PhoneGroup client={api} />);
    expect(await screen.findByText("https://box.tail.ts.net")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "QR コードを表示" }));
    expect(
      await screen.findByRole("img", {
        name: "スマートフォンでサインインするための QR コード",
      }),
    ).toBeVisible();
    expect(screen.getByText(/残り 4:5\d|残り 5:00/)).toBeVisible();
    expect(api.showCode).toHaveBeenCalledTimes(1);
  });

  it("says why no code was shown", async () => {
    render(
      <PhoneGroup
        client={client({
          showCode: () =>
            Promise.resolve({
              ok: false as const,
              reason: "The page for a phone is not running.",
            }),
        })}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "QR コードを表示" }),
    );
    expect(
      await screen.findByText("The page for a phone is not running."),
    ).toBeVisible();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("says why when main could not be asked at all", async () => {
    render(
      <PhoneGroup
        client={client({
          showCode: () => Promise.reject(new Error("IPC went away")),
        })}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "QR コードを表示" }),
    );
    expect(await screen.findByText("IPC went away")).toBeVisible();
  });

  it("says it is off, and how to turn it on", async () => {
    render(
      <PhoneGroup
        client={client({
          status: () => Promise.resolve({ enabled: false, sessions: [] }),
        })}
      />,
    );
    expect(
      await screen.findByText(
        /オフ — settings.toml で \[web\] enabled = true を設定/,
      ),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "QR コードを表示" }),
    ).toBeNull();
  });

  it("says why the status could not be read", async () => {
    render(
      <PhoneGroup
        client={client({ status: () => Promise.reject(new Error("no main")) })}
      />,
    );
    expect(await screen.findByText("no main")).toBeVisible();
  });

  it("lists the phones signed in and signs them all out", async () => {
    const signedIn: WebStatusWire = {
      ...RUNNING,
      sessions: [{ createdAt: 1, expiresAt: 2 }],
    };
    const api = client({ status: () => Promise.resolve(signedIn) });
    render(<PhoneGroup client={api} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "すべてのスマートフォンをサインアウト",
      }),
    );
    expect(await screen.findByText("スマートフォンなし")).toBeVisible();
    expect(api.signOutAll).toHaveBeenCalledTimes(1);
  });

  it("says why the phones were not signed out", async () => {
    render(
      <PhoneGroup
        client={client({
          status: () =>
            Promise.resolve({
              ...RUNNING,
              sessions: [{ createdAt: 1, expiresAt: 2 }],
            }),
          signOutAll: () =>
            Promise.resolve({ ok: false as const, reason: "disk full" }),
        })}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "すべてのスマートフォンをサインアウト",
      }),
    );
    expect(await screen.findByText("disk full")).toBeVisible();
  });

  it("takes a new code when the shown one runs out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = client({
      showCode: vi.fn(() =>
        Promise.resolve({
          ok: true as const,
          value: { url: "u", expiresAt: Date.now() + 1_000, modules: ["1"] },
        }),
      ),
    });
    render(<PhoneGroup client={api} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "QR コードを表示" }),
    );
    await screen.findByRole("img");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100);
    });
    expect(api.showCode).toHaveBeenCalledTimes(2);
  });
});
