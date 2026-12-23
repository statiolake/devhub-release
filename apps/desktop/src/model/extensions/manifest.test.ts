import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseManifest } from "./manifestCheck.js";
import { SAMPLE, valid, docker } from "./manifest.testKit.js";
import { partsForEvent, runsFolderCode } from "./manifest.js";

describe("what a manifest means", () => {
  it("activates the part that handles each event", () => {
    const sample = parseManifest(readFileSync(SAMPLE, "utf8"));
    if (!sample.ok) throw new Error("sample");
    // Implied: the sample lists neither.
    expect(sample.manifest.activation).not.toContain("page");
    expect(partsForEvent(sample.manifest, "page")).toEqual(["ui"]);
    expect(partsForEvent(sample.manifest, "command")).toEqual(["ui"]);
    expect(partsForEvent(sample.manifest, "language:rust")).toEqual([
      "toolchain",
    ]);
    // Not among its events.
    expect(partsForEvent(sample.manifest, "startup")).toEqual([]);
    const manifest = valid(docker());
    expect(partsForEvent(manifest, "startup")).toEqual(["ui", "machine"]);
    // No server takes rust: every part.
    expect(partsForEvent(manifest, "language:rust")).toEqual(["ui", "machine"]);
  });

  it("takes a manifest with no activation: it starts when it is used, and not before", () => {
    const draft = docker();
    delete draft.activation;
    const manifest = valid(draft);
    expect(manifest.activation).toEqual([]);
    expect(partsForEvent(manifest, "page")).toEqual(["ui"]);
    expect(partsForEvent(manifest, "command")).toEqual(["ui"]);
    expect(partsForEvent(manifest, "startup")).toEqual([]);
    expect(partsForEvent(manifest, "language:rust")).toEqual([]);
    // No page, no command: neither event starts anything.
    const bare = valid({
      ...draft,
      page: undefined,
      command: undefined,
      parts: {
        machine: { main: "dist/machine.js", capabilities: [] },
      },
      secrets: [],
    });
    expect(partsForEvent(bare, "page")).toEqual([]);
    expect(partsForEvent(bare, "command")).toEqual([]);
  });
});

describe("whether a part can run the folder's code", () => {
  const machine = (
    node: Record<string, unknown>,
    capabilities: string[] = [],
  ) => {
    const draft = docker();
    const manifest = valid({
      ...draft,
      parts: {
        ui: (draft.parts as Record<string, unknown>)["ui"],
        machine: { main: "dist/machine.js", capabilities, node },
      },
    });
    return manifest.parts.machine!;
  };

  it("is so of one given the folder that starts programs, and of no other", () => {
    const root = "/home/user/work/api";
    const given = ["${root}", "${root}/src", "${git}", "/home/user", root];
    for (const path of given) {
      expect(
        runsFolderCode(machine({ exec: ["make"], fs: { read: [path] } }), root),
      ).toBe(true);
      expect(
        runsFolderCode(machine({ fs: { read: [path] } }, ["terminal"]), root),
      ).toBe(true);
      // It reads and draws.
      expect(runsFolderCode(machine({ fs: { read: [path] } }), root)).toBe(
        false,
      );
    }
    // It starts programs, and is given nothing of the folder.
    for (const path of ["${extension}/bin", "/etc"])
      expect(
        runsFolderCode(
          machine({ exec: ["docker"], fs: { read: [path] } }),
          root,
        ),
      ).toBe(false);
  });
});
