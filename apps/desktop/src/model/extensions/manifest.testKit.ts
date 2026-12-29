/** The manifests the extension model's tests read. */

import type { ExtensionManifest } from "./manifest.js";
import { validateManifest, describeProblems } from "./manifestCheck.js";

export const SAMPLE = new URL(
  "../../../../../packages/extension-api/test/sample/manifest.json",
  import.meta.url,
);

/** The design's own example (`docs/extensions.md`, "What an extension is"), in the chord grammar. */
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
  if (!result.ok) throw new Error(describeProblems(result.problems));
  return result.manifest;
}

/**
 * A manifest being broken on purpose: any key, any shape, which is what
 * the validator is for.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Draft = Record<string, any>;

/** The sample extension's `manifest.json`: a test names what its case is about. */
export const manifestText = (over: Readonly<Record<string, unknown>>): string =>
  JSON.stringify({
    name: "sample",
    title: "Sample",
    version: "1.0.0",
    apiVersion: 5,
    activation: [],
    ...over,
  });
