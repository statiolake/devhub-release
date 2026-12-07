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
import { ExtensionsGroup, stateWords } from "./ExtensionsGroup";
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

const ASKS = [{ role: "machine", items: ["terminal", "runs docker"] }];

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
    expect(stateWords(row({ state: "not-installed" }))).toBe("not installed");
    expect(
      stateWords(row({ state: "not-installed", installedTag: "v1.1.0" })),
    ).toBe("v1.1.0 is installed; the settings name v1.2.0");
    expect(stateWords(row({ state: "not-allowed" }))).toBe(
      "installed, not allowed yet: it does not run",
    );
    expect(stateWords(row({ runtime: { state: "running" } }))).toBe("running");
    expect(stateWords(row({ runtime: { state: "failed" } }))).toBe("failed");
    expect(stateWords(row({ runtime: { state: "idle" } }))).toBe(
      "installed and allowed; starts when used",
    );
    expect(stateWords(row({ enabled: false }))).toBe(
      "installed and allowed, turned off",
    );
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
    expect(
      await screen.findByText("me/docker.devhub v1.2.0: not installed."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Install v1.2.0" }));
    expect(install).toHaveBeenCalledWith("me/docker.devhub", "v1.2.0");
    // Working, at once, and the button cannot be pressed twice.
    expect(screen.getByRole("status")).toHaveTextContent("Installing v1.2.0…");
    expect(
      screen.getByRole("button", { name: "Install v1.2.0" }),
    ).toBeDisabled();
    installing.resolve(installed("v1.2.0"));
    const asks = await screen.findByRole("group");
    expect(asks).toHaveTextContent("Docker v1.2.0 asks for:");
    expect(asks).toHaveTextContent("machine: terminal; runs docker");
    expect(allow).not.toHaveBeenCalled();
    fireEvent.click(within(asks).getByRole("button", { name: "Allow v1.2.0" }));
    expect(allow).toHaveBeenCalledWith("me/docker.devhub", "v1.2.0");
    expect(
      await screen.findByText(
        "me/docker.devhub v1.2.0: installed and allowed; starts when used.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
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
    const asks = await screen.findByRole("group");
    expect(asks).toHaveTextContent("runs docker");
    expect(
      screen.queryByRole("button", { name: "Not now" }),
    ).not.toBeInTheDocument();
    fireEvent.click(within(asks).getByRole("button", { name: "Allow v1.2.0" }));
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
    await screen.findByText("v1.3.0 available");
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    const asks = await screen.findByRole("group");
    expect(install).toHaveBeenCalledWith("me/docker.devhub", "v1.3.0");
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(within(asks).getByRole("button", { name: "Allow v1.3.0" }));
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
      await screen.findByRole("button", { name: "Update to v1.2.0" }),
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
      await screen.findByRole("button", { name: "Install v1.2.0" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "the tag was moved",
    );
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("group")).toHaveTextContent(
      "Docker v1.2.0 asks for:",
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
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledWith("me/docker.devhub");
    expect(
      await screen.findByText("me/docker.devhub v1.2.0: running."),
    ).toBeInTheDocument();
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
    const tab = await screen.findByRole("tab", { name: "Extensions" });
    expect(tab).toHaveAttribute("aria-selected", "false");
    show?.("Extensions");
    await waitFor(() => {
      expect(tab).toHaveAttribute("aria-selected", "true");
    });
    expect(
      await screen.findByRole("button", { name: "Install v1.2.0" }),
    ).toBeInTheDocument();
  });
});
