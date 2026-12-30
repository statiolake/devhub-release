import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseManifest } from "./manifestCheck.js";
import { SAMPLE, valid, docker } from "./manifest.testKit.js";
import {
  partsForEvent,
  type GrantedPlace,
  type GrantedPlaces,
  runsFolderCode,
} from "./manifest.js";

describe("what a manifest means", () => {
  it("activates the part that handles each event", () => {
    const sample = parseManifest(readFileSync(SAMPLE, "utf8"));
    if (sample.kind === "refused") throw new Error("sample");
    const its = sample.value.manifest;
    // Implied: the sample lists neither.
    expect(its.activation).not.toContain("page");
    expect(partsForEvent(its, "page")).toEqual(["ui"]);
    expect(partsForEvent(its, "command")).toEqual(["ui"]);
    expect(partsForEvent(its, "language:rust")).toEqual(["toolchain"]);
    expect(partsForEvent(its, "startup")).toEqual([]);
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

  const unlinked: GrantedPlaces = (paths) =>
    Promise.resolve(paths.map((at) => ({ inFolder: false, at })));
  const root = "/home/user/work/api";
  const starts = (path: string, placesOf = unlinked) =>
    runsFolderCode(
      machine({ exec: ["make"], fs: { read: [path] } }),
      root,
      placesOf,
    );

  it("is so of one given the folder that starts programs, and of no other", async () => {
    const given = ["${root}", "${root}/src", "${git}", "/home/user", root];
    for (const path of given) {
      expect(await starts(path)).toBe(true);
      const read = { fs: { read: [path] } };
      expect(
        await runsFolderCode(machine(read, ["terminal"]), root, unlinked),
      ).toBe(true);
      expect(await runsFolderCode(machine(read), root, unlinked)).toBe(false);
    }
    // However the path that reaches it is spelled.
    for (const path of [
      "/home/user/",
      "/home//user",
      "/home/./user",
      "/home/user/work/a*",
      "/home/*",
      "/etc/../home/user",
      "${extension}/../..",
      // Its text ends elsewhere, but `link` may be one into the folder.
      "/srv/link/../tools",
    ])
      expect(await starts(path)).toBe(true);
    for (const path of [
      "${extension}/bin",
      "/etc",
      "/etc/*",
      "/home/user/wo",
      "/home/user/work/a/*",
    ])
      expect(await starts(path)).toBe(false);
  });

  it("is told by where its machine says a path is, not by its text alone", async () => {
    const say =
      (place: GrantedPlace): GrantedPlaces =>
      ([folder]) =>
        Promise.resolve([{ inFolder: true, at: folder! }, place]);
    for (const [path, place, given] of [
      ["/opt/api", { inFolder: true, at: root }, true],
      ["/opt/through", { inFolder: true, at: "/srv" }, true],
      ["/opt/gone", { inFolder: true }, true],
      // Around the folder.
      ["/opt/all", { inFolder: false, at: "/home/user" }, true],
      ["/opt/all/a*", { inFolder: false, at: "/home/user/work" }, true],
      ["/opt/all/b*", { inFolder: false, at: "/home/user/work" }, false],
      ["/opt/other", { inFolder: false, at: "/srv" }, false],
      ["/opt/gone", { inFolder: false }, false],
    ] as const)
      expect(await starts(path, say(place))).toBe(given);
  });

  it("is so where a path's place cannot be told, and asks nothing where it need not", async () => {
    const untold = vi.fn<GrantedPlaces>(() => Promise.resolve(undefined));
    expect(await starts("/etc", untold)).toBe(true);
    expect(untold).toHaveBeenCalled();
    untold.mockClear();
    expect(await starts("${extension}/bin", untold)).toBe(false);
    expect(await starts("${root}", untold)).toBe(true);
    expect(
      await runsFolderCode(machine({ fs: { read: ["/etc"] } }), root, untold),
    ).toBe(false);
    expect(untold).not.toHaveBeenCalled();
  });
});
