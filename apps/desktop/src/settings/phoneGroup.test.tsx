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
import type { Config } from "../model/config";
import { setTo } from "../model/settingsChange";
import type { ApplyEdits } from "./SettingRow";
import { testConfig } from "./settings.testKit";
import { PhoneGroup as Group } from "./PhoneGroup";
import { Refusal } from "../model/refusal";

const scrolledTo = vi.fn();
Element.prototype.scrollIntoView = function (this: Element) {
  scrolledTo(this.className);
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const RUNNING: WebStatusWire = {
  enabled: true,
  listening: ["127.0.0.1:8787"],
  url: "https://box.tail.ts.net",
  opens: "このマシンの中（127.0.0.1:8787）だけで待ち受ける。",
  sessions: [],
};

/** The settings with the page on, or off. */
function served(enabled: boolean): Config {
  const config = testConfig();
  return { ...config, web: { ...config.web, enabled } };
}

/** The group with the page on, and nobody changing the settings. */
function PhoneGroup({
  client: api,
  config = served(true),
  change = () => undefined,
}: {
  readonly client: WebSignInApi;
  readonly config?: Config;
  readonly change?: ApplyEdits;
}) {
  return <Group client={api} config={config} change={change} />;
}

/** What main tells of the page's state: "told" says another. */
function standing(first: WebStatusWire) {
  let heard: ((now: WebStatusWire) => void) | undefined;
  return {
    onStatus: (listener: (now: WebStatusWire) => void) => {
      heard = listener;
      listener(first);
      return () => undefined;
    },
    told: (now: WebStatusWire) => {
      act(() => heard?.(now));
    },
  };
}

function client(overrides: Partial<WebSignInApi> = {}): WebSignInApi {
  return {
    onStatus: standing(RUNNING).onStatus,
    showCode: vi.fn(() =>
      Promise.resolve({
        url: "https://box.tail.ts.net/#signin=abc",
        page: "https://box.tail.ts.net",
        expiresAt: Date.now() + 5 * 60_000,
        modules: ["111", "101", "111"],
      }),
    ),
    signOutAll: vi.fn(() => Promise.resolve()),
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
    expect(screen.getByText(/残り (4 分 5\d 秒|5 分)/)).toBeVisible();
    expect(api.showCode).toHaveBeenCalledTimes(1);
    // It is many times the button's height: brought into the window whole.
    expect(scrolledTo).toHaveBeenCalledExactlyOnceWith("sf-qr-box");
  });

  it("follows the page to a new address, with a new code for it", async () => {
    vi.useFakeTimers();
    let url = "http://127.0.0.1:8787";
    const page = standing({ ...RUNNING, url });
    const api = client({
      onStatus: page.onStatus,
      showCode: vi.fn(() =>
        Promise.resolve({
          url: `${url}/#signin=abc`,
          page: url,
          expiresAt: Date.now() + 5 * 60_000,
          modules: ["111", "101", "111"],
        }),
      ),
    });
    render(<PhoneGroup client={api} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole("button", { name: "QR コードを表示" }));
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(api.showCode).toHaveBeenCalledTimes(1);
    url = "http://100.100.1.2:8787";
    page.told({ ...RUNNING, url });
    // The code goes with it at once: the one shown opens an address nothing
    // answers on.
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("http://100.100.1.2:8787")).toBeVisible();
    expect(api.showCode).toHaveBeenCalledTimes(2);
  });

  it("says why no code was shown", async () => {
    render(
      <PhoneGroup
        client={client({
          showCode: () =>
            Promise.reject(new Refusal("The page for a phone is not running.")),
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
          showCode: () => Promise.reject(new Refusal("IPC went away")),
        })}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "QR コードを表示" }),
    );
    expect(await screen.findByText("IPC went away")).toBeVisible();
  });

  it("is a switch, and says what it opens before it is turned on", async () => {
    const off: WebStatusWire = {
      enabled: false,
      opens: RUNNING.opens,
      sessions: [],
    };
    const change = vi.fn<ApplyEdits>();
    const stands = standing(off);
    const api = client({ onStatus: stands.onStatus });
    const { rerender } = render(
      <PhoneGroup client={api} config={served(false)} change={change} />,
    );
    const page = await screen.findByRole("switch", {
      name: "スマートフォン用ページ",
    });
    expect(page).not.toBeChecked();
    expect(screen.getByText(RUNNING.opens)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "QR コードを表示" }),
    ).toBeNull();

    fireEvent.click(page);
    expect(change).toHaveBeenCalledExactlyOnceWith([
      setTo(["web", "enabled"], true),
    ]);

    rerender(<PhoneGroup client={api} config={served(true)} change={change} />);
    stands.told(RUNNING);
    expect(page).toBeChecked();
    expect(await screen.findByText("https://box.tail.ts.net")).toBeVisible();
  });

  it("says what is wrong while it is off too", async () => {
    render(
      <PhoneGroup
        config={served(false)}
        client={client({
          onStatus: standing({
            enabled: false,
            opens: RUNNING.opens,
            problem: "[web] host に 0.0.0.0 は使えません。",
            sessions: [],
          }).onStatus,
        })}
      />,
    );
    expect(
      await screen.findByText("[web] host に 0.0.0.0 は使えません。"),
    ).toBeVisible();
  });

  it("lists the phones signed in and signs them all out", async () => {
    const signedIn: WebStatusWire = {
      ...RUNNING,
      sessions: [{ createdAt: 1, expiresAt: 2 }],
    };
    const page = standing(signedIn);
    const api = client({
      onStatus: page.onStatus,
      signOutAll: vi.fn(() => {
        page.told(RUNNING);
        return Promise.resolve();
      }),
    });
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
          onStatus: standing({
            ...RUNNING,
            sessions: [{ createdAt: 1, expiresAt: 2 }],
          }).onStatus,
          signOutAll: () => Promise.reject(new Refusal("disk full")),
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
          url: "https://box.tail.ts.net/#signin=abc",
          page: "https://box.tail.ts.net",
          expiresAt: Date.now() + 1_000,
          modules: ["1"],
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

  it("stays hidden when a new code asked for before comes after", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const code = {
      url: "https://box.tail.ts.net/#signin=abc",
      page: "https://box.tail.ts.net",
      expiresAt: Date.now() + 1_000,
      modules: ["1"],
    };
    let renew: (() => void) | undefined;
    const showCode = vi
      .fn<WebSignInApi["showCode"]>()
      .mockResolvedValueOnce(code)
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            renew = () => resolve(code);
          }),
      );
    render(<PhoneGroup client={client({ showCode })} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "QR コードを表示" }),
    );
    await screen.findByRole("img");
    // Slow: it is asked for once, however long it takes.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_100);
    });
    expect(showCode).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "隠す" }));
    await act(async () => {
      renew?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByRole("img")).toBeNull();
  });
});
