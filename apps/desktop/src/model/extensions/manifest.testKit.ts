import type { ExtensionManifest } from "./manifest.js";
import { validateManifest, describeProblems } from "./manifestCheck.js";

export const SAMPLE = new URL(
  "../../../../../packages/extension-api/test/sample/manifest.json",
  import.meta.url,
);

/**
 * The design's own example (`docs/extensions.md`, "What an extension is"), in
 * the chord grammar.
 */
export function docker(): Record<string, unknown> {
  return {
    name: "docker",
    title: "Docker",
    version: "1.2.0",
    apiVersion: 5,
    activation: ["startup", "language:rust"],
    command: {
      palette: [{ id: "open", title: "Docker: Show Containers" }],
    },
    page: { title: "Docker", icon: "container" },
    parts: {
      ui: {
        main: "dist/ui.js",
        capabilities: [
          "page",
          "ui.ask",
          "clipboard.write",
          "workspaces.attach",
          "secrets",
        ],
      },
      machine: {
        main: "dist/machine.js",
        node: { exec: ["docker"], fs: { read: ["${root}"] } },
        capabilities: ["ui.read", "ui.notify", "terminal", "editor.write"],
      },
    },
    secrets: [{ slot: "token", description: "…", part: "ui" }],
    settings: {
      interval: {
        type: "integer",
        default: 5000,
        description: "Poll while shown, ms",
      },
    },
  };
}

export function valid(value: unknown): ExtensionManifest {
  const result = validateManifest(value);
  if (result.kind === "refused")
    throw new Error(describeProblems(result.refusal));
  return result.value.manifest;
}

/** Any key, any shape: the validator is for what is broken. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Draft = Record<string, any>;

/** The sample extension's `manifest.json`. */
export const manifestText = (over: Readonly<Record<string, unknown>>): string =>
  JSON.stringify({
    name: "sample",
    title: "Sample",
    version: "1.0.0",
    apiVersion: 5,
    activation: [],
    ...over,
  });

/** The manifest of `manifestText`'s extension. */
export const aManifest = (
  over: Readonly<Record<string, unknown>>,
): ExtensionManifest => valid(JSON.parse(manifestText(over)));
