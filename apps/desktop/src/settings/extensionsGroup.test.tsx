// @vitest-environment jsdom

/**
 * Settings ▸ Editor ▸ Extensions: state, problems, "available" with Update
 * (which installs, then writes `version` into the draft), and the refusal's
 * own sentence when an install fails.
 */

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ExtensionStatusWire,
  ExtensionsSettingsApi,
} from "../ipc/extensions";
import { ExtensionsGroup } from "./ExtensionsGroup";
import { testConfig } from "./testHarness";

afterEach(cleanup);

const config = testConfig({
  extensions: {
    "me/docker.devhub": {
      version: "v1.2.0",
      enabled: true,
      settings: {},
      secrets: {},
      hosts: {},
    },
  },
});

const row = (patch: Partial<ExtensionStatusWire>): ExtensionStatusWire => ({
  repository: "me/docker.devhub",
  state: "installed",
  title: "Docker",
  version: "v1.2.0",
  enabled: true,
  problems: [],
  ...patch,
});

describe("Settings ▸ Editor ▸ Extensions", () => {
  it("shows an update, installs it, and only then writes the version to the draft", async () => {
    const install = vi.fn(() => Promise.resolve([row({ version: "v1.3.0" })]));
    const api: ExtensionsSettingsApi = {
      status: () => Promise.resolve([row({ available: "v1.3.0" })]),
      install,
    };
    const update = vi.fn();
    render(<ExtensionsGroup config={config} update={update} api={api} />);
    await screen.findByText("v1.3.0 available");
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => {
      expect(update).toHaveBeenCalled();
    });
    expect(install).toHaveBeenCalledWith("me/docker.devhub", "v1.3.0");
    const next = (update.mock.calls[0] as [typeof config])[0];
    expect(next.extensions["me/docker.devhub"]?.version).toBe("v1.3.0");
  });

  it("says why an install was refused and leaves the version alone", async () => {
    const api: ExtensionsSettingsApi = {
      status: () => Promise.resolve([row({ state: "not-installed" })]),
      install: () => Promise.reject(new Error("the tag was moved")),
    };
    const update = vi.fn();
    render(<ExtensionsGroup config={config} update={update} api={api} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Install v1.2.0" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "the tag was moved",
    );
    expect(update).not.toHaveBeenCalled();
  });

  it("lists the manifest's problems with the person's settings", async () => {
    const api: ExtensionsSettingsApi = {
      status: () =>
        Promise.resolve([
          row({ problems: ["settings.interval: not an integer"] }),
        ]),
      install: () => Promise.resolve([]),
    };
    render(<ExtensionsGroup config={config} update={vi.fn()} api={api} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "settings.interval",
    );
  });
});
