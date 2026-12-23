import { describe, expect, it } from "vitest";
import { docker, type Draft, valid } from "./manifest.testKit.js";
import {
  extensionPartSettings,
  extensionSettingDeclarations,
} from "./extensionSettings.js";

describe("an extension's settings in the settings tree", () => {
  /** One published when a manifest said what a repository may not set: it loads, and that is read by nothing. */
  const manifest = () => {
    const draft = structuredClone(docker()) as Draft;
    draft.settings.interval.scope = "workspace";
    draft.settings.proxy = {
      scope: "person",
      type: "string",
      default: "",
      description: "a proxy",
    };
    draft.parts.ui.servers = [
      {
        id: "copilot",
        command: ["copilot"],
        languages: ["*"],
        personOnly: ["http", "github-enterprise"],
      },
    ];
    return valid(draft);
  };

  it("reads a part's settings under the extension's name, else the default", () => {
    const none = { global: {}, languages: {} };
    expect(
      extensionPartSettings(
        manifest(),
        { docker: { interval: 250 }, other: { proxy: "x" } },
        none,
      ),
    ).toEqual({ global: { interval: 250, proxy: "" }, languages: {} });
    expect(extensionPartSettings(manifest(), {}, none)).toEqual({
      global: { interval: 5000, proxy: "" },
      languages: {},
    });
  });
  it("reads a language's values, this run's over the files', for a setting that admits the language scope", () => {
    const draft = structuredClone(docker()) as Draft;
    draft.settings.enabled = {
      scope: "person",
      scopes: ["global", "language", "buffer"],
      type: "boolean",
      default: true,
      description: "on",
    };
    const declared = valid(draft);
    expect(
      extensionPartSettings(
        declared,
        {
          docker: { enabled: false, interval: 9 },
          language: {
            typescript: { docker: { enabled: true, interval: 1 } },
            markdown: { docker: { enabled: true } },
          },
        },
        {
          global: {},
          languages: { markdown: { "docker.enabled": false } },
        },
      ),
    ).toEqual({
      global: { interval: 9, enabled: false },
      // `interval` admits no language scope: its language value is not read.
      languages: {
        typescript: { enabled: true },
        markdown: { enabled: false },
      },
    });
  });

  it("declares each setting as DevHub's are, keyed by the extension's name, with its scopes", () => {
    const draft = structuredClone(docker()) as Draft;
    draft.settings.enabled = {
      scope: "person",
      scopes: ["global", "language", "buffer"],
      type: "boolean",
      default: true,
      description: "on",
    };
    expect(extensionSettingDeclarations([valid(draft)])).toEqual([
      {
        key: "docker.interval",
        schema: {
          type: "number",
          integer: true,
          description: "Poll while shown, ms",
        },
        default: 5000,
        scopes: ["global"],
        description: "Poll while shown, ms",
      },
      {
        key: "docker.enabled",
        schema: { type: "boolean", description: "on" },
        default: true,
        scopes: ["global", "language", "buffer"],
        description: "on",
      },
    ]);
  });
});
