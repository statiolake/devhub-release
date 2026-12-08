// @vitest-environment jsdom

/**
 * Settings ▸ Extensions: every declared extension with its state; Install
 * shows what the version asks for and Allow lets it run; Update does the
 * same for a newer release and only then writes `version` into the draft;
 * a press always shows that it works, then its result or its refusal with
 * Retry.
 */

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ExtensionInstalledWire,
  ExtensionStatusWire,
  ExtensionsSettingsApi,
} from "../ipc/extensions";
import { ExtensionsGroup, mismatchWords, stateWords } from "./ExtensionsGroup";
import { SettingsApp } from "./SettingsApp";
import { stubShellBridge, testClient, testConfig } from "./testHarness";

afterEach(cleanup);

const config = testConfig({
  extensions: {
    "me/docker.devhub": {
      version: "v1.2.0",
      enabled: true,
      secrets: {},
      hosts: {},
    },
  },
});

const ASKS = [
  {
    role: "machine",
    items: [
      {
        text: "ワークスペースのマシンでコマンドを実行",
        capability: "terminal",
      },
      { text: "docker を実行" },
    ],
  },
];

/** An extension's own card. */
const card = (name = "Docker") => screen.findByRole("region", { name });

/** The Allow of one version, with what it asks for. */
const allowGroup = (tag: string, title = "Docker") =>
  screen.findByRole("group", { name: `${title} ${tag} の許可` });

const row = (patch: Partial<ExtensionStatusWire>): ExtensionStatusWire => ({
  repository: "me/docker.devhub",
  state: "installed",
  title: "Docker",
  version: "v1.2.0",
  enabled: true,
  problems: [],
  ...patch,
});

const installed = (tag: string): ExtensionInstalledWire => ({
  repository: "me/docker.devhub",
  tag,
  title: "Docker",
  asks: ASKS,
});

function api(patch: Partial<ExtensionsSettingsApi>): ExtensionsSettingsApi {
  return {
    status: () => Promise.resolve([row({})]),
    install: () => Promise.reject(new Error("not expected")),
    allow: () => Promise.reject(new Error("not expected")),
    retry: () => Promise.reject(new Error("not expected")),
    ...patch,
  };
}

/** A promise settled from outside, to see a press while it works. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("Settings ▸ Extensions", () => {
  it("says each state in words", () => {
    expect(stateWords(row({ state: "not-installed" }))).toBe("未インストール");
    expect(
      stateWords(row({ state: "not-installed", installedTag: "v1.1.0" })),
    ).toBe("v1.1.0 がインストール済み（設定では v1.2.0）");
    expect(stateWords(row({ state: "not-allowed" }))).toBe(
      "インストール済み・未許可のため実行されない",
    );
    expect(stateWords(row({ runtime: { state: "running" } }))).toBe("実行中");
    expect(stateWords(row({ runtime: { state: "failed" } }))).toBe("失敗");
    expect(stateWords(row({ runtime: { state: "idle" } }))).toBe(
      "インストール済み・許可済み・使ったときに起動",
    );
    expect(stateWords(row({ activation: ["startup"] }))).toBe(
      "インストール済み・許可済み・DevHub の起動時に起動",
    );
    expect(stateWords(row({ activation: ["language:rust"] }))).toBe(
      "インストール済み・許可済み・rust のファイルを開いたときに起動",
    );
    expect(stateWords(row({ enabled: false }))).toBe(
      "インストール済み・許可済み・オフ",
    );
  });

  it("says what does not match, and what its press will do", () => {
    expect(mismatchWords(row({ state: "not-installed" }))).toEqual({
      chip: "未インストール",
      action: "v1.2.0 をインストールして許可",
    });
    expect(
      mismatchWords(row({ state: "not-installed", installedTag: "v1.1.0" })),
    ).toEqual({
      chip: "版が異なる: v1.1.0 → v1.2.0",
      action: "v1.2.0 に更新して許可",
    });
    expect(mismatchWords(row({ state: "not-allowed" }))).toEqual({
      chip: "許可が必要",
      action: "v1.2.0 を許可",
    });
    expect(mismatchWords(row({ state: "damaged" }))).toEqual({
      chip: "破損",
      action: "v1.2.0 を再インストールして許可",
    });
    expect(mismatchWords(row({}))).toBeUndefined();
  });

  it("shows a side page's presence and sets it in the draft; an Editor page has none", async () => {
    const update = vi.fn();
    const drawn = render(
      <ExtensionsGroup
        config={config}
        update={update}
        api={api({
          status: () => Promise.resolve([row({ pagePlacement: "side" })]),
        })}
      />,
    );
    const popup = await screen.findByRole("combobox", {
      name: "Docker のページ",
    });
    expect(popup).toHaveValue("always");
    // The page's presence is the extension's own, inside its card.
    expect(within(await card()).getByRole("combobox")).toBe(popup);
    expect(await card()).toHaveTextContent("右エリアにいつもタブがあります。");
    fireEvent.change(popup, { target: { value: "on_demand" } });
    expect(update).toHaveBeenLastCalledWith({
      ...config,
      extensions: {
        "me/docker.devhub": {
          ...config.extensions["me/docker.devhub"]!,
          page: "on_demand",
        },
      },
    });
    drawn.unmount();
    render(
      <ExtensionsGroup
        config={config}
        update={update}
        api={api({
          status: () => Promise.resolve([row({ pagePlacement: "editor" })]),
        })}
      />,
    );
    await screen.findByText(/使ったときに起動/u);
    expect(
      screen.queryByRole("combobox", { name: "Docker のページ" }),
    ).not.toBeInTheDocument();
    expect(await card()).not.toHaveTextContent("ページの表示");
  });

  it("installs on a press, shows what it asks for, and lets it run only on Allow", async () => {
    const installing = deferred<ExtensionInstalledWire>();
    const install = vi.fn(() => installing.promise);
    const allow = vi.fn(() =>
      Promise.resolve([row({ runtime: { state: "idle" } })]),
    );
    render(
      <ExtensionsGroup
        config={config}
        update={vi.fn()}
        api={api({
          status: () => Promise.resolve([row({ state: "not-installed" })]),
          install,
          allow,
        })}
      />,
    );
    expect(await card()).toHaveTextContent("未インストール");
    fireEvent.click(
      screen.getByRole("button", { name: "v1.2.0 をインストール" }),
    );
    expect(install).toHaveBeenCalledWith("me/docker.devhub", "v1.2.0");
    // Working, at once, and the button cannot be pressed twice.
    expect(screen.getByRole("status")).toHaveTextContent(
      "v1.2.0 をインストール中…",
    );
    expect(
      screen.getByRole("button", { name: "v1.2.0 をインストール" }),
    ).toBeDisabled();
    installing.resolve(installed("v1.2.0"));
    const asks = await allowGroup("v1.2.0");
    expect(asks).toHaveTextContent("Docker v1.2.0 の要求:");
    expect(asks).toHaveTextContent("権限（machine 2）");
    expect(asks).toHaveTextContent("ワークスペースのマシンでコマンドを実行");
    expect(asks).toHaveTextContent("docker を実行");
    expect(allow).not.toHaveBeenCalled();
    fireEvent.click(
      within(asks).getByRole("button", { name: "v1.2.0 を許可" }),
    );
    expect(allow).toHaveBeenCalledWith("me/docker.devhub", "v1.2.0");
    expect(
      await within(await card()).findByText(
        "インストール済み・許可済み・使ったときに起動",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Docker v1.2.0 の許可" }),
    ).not.toBeInTheDocument();
  });

  it("offers Allow for a version installed and not allowed, with what it asks for", async () => {
    const allow = vi.fn(() => Promise.resolve([row({})]));
    render(
      <ExtensionsGroup
        config={config}
        update={vi.fn()}
        api={api({
          status: () =>
            Promise.resolve([row({ state: "not-allowed", asks: ASKS })]),
          allow,
        })}
      />,
    );
    const asks = await allowGroup("v1.2.0");
    expect(asks).toHaveTextContent("docker を実行");
    expect(
      screen.queryByRole("button", { name: "今はしない" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(asks).getByRole("button", { name: "v1.2.0 を許可" }),
    );
    await waitFor(() => {
      expect(allow).toHaveBeenCalledWith("me/docker.devhub", "v1.2.0");
    });
  });

  it("updates to a newer release: installs it, and Allow writes the version to the draft", async () => {
    const install = vi.fn(() => Promise.resolve(installed("v1.3.0")));
    const allow = vi.fn(() => Promise.resolve([row({})]));
    const update = vi.fn();
    render(
      <ExtensionsGroup
        config={config}
        update={update}
        api={api({
          status: () => Promise.resolve([row({ available: "v1.3.0" })]),
          install,
          allow,
        })}
      />,
    );
    await screen.findByText("v1.3.0 が利用可能");
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    const asks = await allowGroup("v1.3.0");
    expect(install).toHaveBeenCalledWith("me/docker.devhub", "v1.3.0");
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(
      within(asks).getByRole("button", { name: "v1.3.0 を許可" }),
    );
    await waitFor(() => {
      expect(update).toHaveBeenCalled();
    });
    expect(allow).toHaveBeenCalledWith("me/docker.devhub", "v1.3.0");
    const next = (update.mock.calls[0] as [typeof config])[0];
    expect(next.extensions["me/docker.devhub"]?.version).toBe("v1.3.0");
  });

  it("offers Update to a declared version other than the one installed", async () => {
    render(
      <ExtensionsGroup
        config={config}
        update={vi.fn()}
        api={api({
          status: () =>
            Promise.resolve([
              row({ state: "not-installed", installedTag: "v1.1.0" }),
            ]),
        })}
      />,
    );
    expect(
      await screen.findByRole("button", { name: "v1.2.0 に更新" }),
    ).toBeInTheDocument();
  });

  it("says why an install was refused, and Retry presses it again", async () => {
    const install = vi
      .fn<ExtensionsSettingsApi["install"]>()
      .mockRejectedValueOnce(new Error("the tag was moved"))
      .mockResolvedValueOnce(installed("v1.2.0"));
    const update = vi.fn();
    render(
      <ExtensionsGroup
        config={config}
        update={update}
        api={api({
          status: () => Promise.resolve([row({ state: "not-installed" })]),
          install,
        })}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "v1.2.0 をインストール" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "the tag was moved",
    );
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(await allowGroup("v1.2.0")).toHaveTextContent(
      "Docker v1.2.0 の要求:",
    );
    expect(install).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a failed part's reason, and Retry starts it again", async () => {
    const retry = vi.fn(() =>
      Promise.resolve([row({ runtime: { state: "running" } })]),
    );
    render(
      <ExtensionsGroup
        config={config}
        update={vi.fn()}
        api={api({
          status: () =>
            Promise.resolve([
              row({
                runtime: {
                  state: "failed",
                  message: "the machine part exited 1",
                },
              }),
            ]),
          retry,
        })}
      />,
    );
    expect(
      await screen.findByText("the machine part exited 1"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(retry).toHaveBeenCalledWith("me/docker.devhub");
    expect(await within(await card()).findByText("実行中")).toBeInTheDocument();
  });

  it("lists the manifest's problems with the person's settings", async () => {
    render(
      <ExtensionsGroup
        config={config}
        update={vi.fn()}
        api={api({
          status: () =>
            Promise.resolve([
              row({ problems: ["settings.interval: not an integer"] }),
            ]),
        })}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "settings.interval",
    );
  });
});

describe("the Settings window's Extensions screen", () => {
  it("is its own screen, and main can open the window at it", async () => {
    stubShellBridge();
    const { client } = testClient(config);
    let show: ((section: "Extensions") => void) | undefined;
    render(
      <SettingsApp
        client={{
          ...client,
          extensions: api({
            status: () => Promise.resolve([row({ state: "not-installed" })]),
          }),
          subscribeSection: (listener) => {
            show = listener;
            return () => undefined;
          },
        }}
      />,
    );
    const tab = await screen.findByRole("tab", { name: "拡張機能" });
    expect(tab).toHaveAttribute("aria-selected", "false");
    show?.("Extensions");
    await waitFor(() => {
      expect(tab).toHaveAttribute("aria-selected", "true");
    });
    expect(
      await screen.findByRole("button", { name: "v1.2.0 をインストール" }),
    ).toBeInTheDocument();
  });
});

describe("Settings ▸ Extensions, what does not match the settings", () => {
  const three = testConfig({
    extensions: {
      "me/fine.devhub": {
        version: "v1.0.0",
        enabled: true,
        secrets: {},
        hosts: {},
      },
      "me/new.devhub": {
        version: "v0.9.0",
        enabled: true,
        secrets: {},
        hosts: {},
      },
      "me/old.devhub": {
        version: "v0.9.0",
        enabled: true,
        secrets: {},
        hosts: {},
      },
      "me/waits.devhub": {
        version: "v2.0.0",
        enabled: true,
        secrets: {},
        hosts: {},
      },
    },
  });
  const rows = (): ExtensionStatusWire[] => [
    row({ repository: "me/fine.devhub", title: "Fine", version: "v1.0.0" }),
    row({
      repository: "me/new.devhub",
      title: "New",
      version: "v0.9.0",
      state: "not-installed",
    }),
    row({
      repository: "me/old.devhub",
      title: "Old",
      version: "v0.9.0",
      state: "not-installed",
      installedTag: "v0.7.0",
    }),
    row({
      repository: "me/waits.devhub",
      title: "Waits",
      version: "v2.0.0",
      state: "not-allowed",
      asks: ASKS,
    }),
    row({
      repository: "me/stray.devhub",
      title: undefined,
      version: "v3.0.0",
      state: "not-in-settings",
      enabled: false,
    }),
  ];

  it("names an untitled one by its repository once, not again under it", async () => {
    const bare = testConfig({
      extensions: {
        "me/bare.devhub": {
          version: "v1.0.0",
          enabled: true,
          secrets: {},
          hosts: {},
        },
      },
    });
    render(
      <ExtensionsGroup
        config={bare}
        update={vi.fn()}
        api={api({
          status: () =>
            Promise.resolve([
              row({
                repository: "me/bare.devhub",
                title: undefined,
                version: "v1.0.0",
                state: "not-installed",
              }),
            ]),
        })}
      />,
    );
    await card("me/bare.devhub");
    // Whole in the block and in its card (owner muted, repo stressed), and
    // not a third time under either.
    expect(document.querySelectorAll('[title="me/bare.devhub"]')).toHaveLength(
      2,
    );
    expect(await card("me/bare.devhub")).toHaveTextContent(
      /^me\/bare\.devhubv1\.0\.0未インストール/u,
    );
  });

  /**
   * The rows as main has them, each press changing them as main would:
   * Install leaves a version waiting on Allow, Allow makes it installed.
   */
  function stateful(fail?: string) {
    let current = rows();
    const change = (name: string, patch: Partial<ExtensionStatusWire>) => {
      current = current.map((one) =>
        one.repository === name ? { ...one, ...patch } : one,
      );
    };
    const order: string[] = [];
    const installing = deferred<ExtensionInstalledWire>();
    const install = vi.fn((name: string, tag: string) => {
      order.push(`install ${name} ${tag}`);
      const done = () => {
        change(name, {
          state: "not-allowed",
          installedTag: undefined,
          asks: ASKS,
        });
        return { ...installed(tag), repository: name };
      };
      return name === "me/new.devhub"
        ? installing.promise.then(done)
        : Promise.resolve(done());
    });
    const allow = vi.fn((name: string, tag: string) => {
      order.push(`allow ${name} ${tag}`);
      if (name === fail) {
        return Promise.reject(new Error(`${tag} asks for more than before`));
      }
      change(name, { state: "installed" });
      return Promise.resolve(current);
    });
    return {
      order,
      installing,
      install,
      allow,
      status: () => Promise.resolve(current),
    };
  }

  const all = () =>
    screen.getByRole("button", { name: "すべてインストール／更新" });

  it("lists them first with what is wrong and what the press does, and Install / update all installs and allows each in turn, in place", async () => {
    const main = stateful("me/old.devhub");
    const { container } = render(
      <ExtensionsGroup
        config={three}
        update={vi.fn()}
        api={api({
          status: main.status,
          install: main.install,
          allow: main.allow,
        })}
      />,
    );
    await card("New");
    const block = container.querySelector("[data-extension-sync]")!;
    expect(block).toHaveTextContent(
      "settings.toml の指定と異なる拡張機能が 3 件あります",
    );
    const items = [...container.querySelectorAll("[data-sync-item]")].map(
      (one) => [
        one.getAttribute("data-sync-item"),
        one.querySelector(".sf-badge")?.textContent,
        one.querySelector(".sf-extension-sync-what")?.textContent,
      ],
    );
    expect(items).toEqual([
      ["me/new.devhub", "未インストール", "v0.9.0 をインストールして許可"],
      ["me/old.devhub", "版が異なる: v0.7.0 → v0.9.0", "v0.9.0 に更新して許可"],
      ["me/waits.devhub", "許可が必要", "v2.0.0 を許可"],
    ]);
    // What one installed asks for is there already, folded.
    const waits = container.querySelector(
      '[data-sync-item="me/waits.devhub"]',
    )!;
    expect(waits.querySelector("details")).not.toHaveAttribute("open");
    expect(waits).toHaveTextContent("権限（machine 2）");
    // The cards below: the mismatched first, the one not in settings last.
    expect(
      [...container.querySelectorAll("[data-extension]")].map((one) =>
        one.getAttribute("data-extension"),
      ),
    ).toEqual([
      "me/new.devhub",
      "me/old.devhub",
      "me/waits.devhub",
      "me/fine.devhub",
    ]);
    expect(
      container.querySelector('[data-not-in-settings="me/stray.devhub"]'),
    ).toHaveTextContent("v3.0.0: 設定になし");
    // Nothing is installed or allowed before the press, and it can be pressed.
    expect(main.install).not.toHaveBeenCalled();
    expect(main.allow).not.toHaveBeenCalled();
    expect(all()).toBeEnabled();
    fireEvent.click(all());
    const first = container.querySelector('[data-sync-item="me/new.devhub"]')!;
    expect(first).toHaveTextContent("v0.9.0 をインストール中…");
    expect(
      container.querySelector('[data-sync-item="me/waits.devhub"]'),
    ).toHaveTextContent("待機中: v2.0.0 を許可");
    // Not pressable while it runs, and it says so beside it.
    expect(all()).toBeDisabled();
    expect(all()).toHaveAccessibleDescription(/処理中/u);
    expect(block).toHaveTextContent("（1 / 3 件目）");
    main.installing.resolve(installed("v0.9.0"));
    await waitFor(() => {
      expect(all()).toBeEnabled();
    });
    // In order; one installed already is allowed alone.
    expect(main.order).toEqual([
      "install me/new.devhub v0.9.0",
      "allow me/new.devhub v0.9.0",
      "install me/old.devhub v0.9.0",
      "allow me/old.devhub v0.9.0",
      "allow me/waits.devhub v2.0.0",
    ]);
    // Level-triggered: what matches now is gone from the block; what failed
    // stays, as it is now, with its sentence.
    await waitFor(() => {
      expect(
        [...container.querySelectorAll("[data-sync-item]")].map((one) =>
          one.getAttribute("data-sync-item"),
        ),
      ).toEqual(["me/old.devhub"]);
    });
    const old = container.querySelector('[data-sync-item="me/old.devhub"]')!;
    expect(old).toHaveTextContent("許可が必要");
    expect(old).toHaveTextContent("v0.9.0 asks for more than before");
    expect(block).toHaveTextContent(
      "settings.toml の指定と異なる拡張機能が 1 件あります",
    );
    expect(await card("New")).toHaveTextContent(
      "インストール済み・許可済み・使ったときに起動",
    );
  });

  it("is gone once everything matches, not left with what it was pressed on", async () => {
    const main = stateful();
    const { container } = render(
      <ExtensionsGroup
        config={three}
        update={vi.fn()}
        api={api({
          status: main.status,
          install: main.install,
          allow: main.allow,
        })}
      />,
    );
    await card("New");
    fireEvent.click(all());
    main.installing.resolve(installed("v0.9.0"));
    await waitFor(() => {
      expect(
        container.querySelector("[data-extension-sync]"),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: "すべてインストール／更新" }),
    ).not.toBeInTheDocument();
  });

  it("follows the rows, not the press: a change from elsewhere takes a row out of the block", async () => {
    let current = rows();
    const status = vi.fn(() => Promise.resolve(current));
    const { container, rerender } = render(
      <ExtensionsGroup
        config={three}
        saved={three.extensions}
        update={vi.fn()}
        api={api({ status })}
      />,
    );
    await card("New");
    expect(container.querySelectorAll("[data-sync-item]")).toHaveLength(3);
    // Installed and allowed elsewhere; the window reads the rows again.
    current = current.map((one) =>
      one.repository === "me/new.devhub" ? { ...one, state: "installed" } : one,
    );
    rerender(
      <ExtensionsGroup
        config={three}
        saved={{ ...three.extensions }}
        update={vi.fn()}
        api={api({ status })}
      />,
    );
    await waitFor(() => {
      expect(container.querySelectorAll("[data-sync-item]")).toHaveLength(2);
    });
  });

  it("has no such list when everything matches", async () => {
    render(<ExtensionsGroup config={config} update={vi.fn()} api={api({})} />);
    await screen.findByText(/使ったときに起動/u);
    expect(
      screen.queryByRole("button", { name: "すべてインストール／更新" }),
    ).not.toBeInTheDocument();
  });
});
