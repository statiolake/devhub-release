import { describe, expect, it } from "vitest";
import type { Capability } from "../../../../../packages/extension-api/devhub.js";
import { valid, docker } from "./manifest.testKit.js";
import {
  effectiveCapabilities,
  partPlace,
  parseHostGrants,
  checkHostGrants,
  accessOf,
  type PartPlace,
} from "./capabilities.js";

describe("what a manifest means", () => {
  it("counts a ui part's server as host.exec", () => {
    const manifest = valid({
      ...docker(),
      parts: {
        ...(docker().parts as object),
        ui: {
          main: "dist/ui.js",
          capabilities: ["page", "languages", "secrets"],
          servers: [
            {
              id: "copilot",
              command: ["node", "server/main.js"],
              languages: ["typescript"],
            },
          ],
        },
      },
    });
    expect(effectiveCapabilities("ui", manifest.parts.ui!)).toContain(
      "host.exec",
    );
    expect(
      effectiveCapabilities("machine", manifest.parts.machine!),
    ).not.toContain("host.exec");
  });
});

describe("per-host grants", () => {
  const manifest = valid({
    ...docker(),
    parts: {
      ...(docker().parts as object),
      machine: {
        main: "dist/machine.js",
        capabilities: ["clipboard.read", "ui.read"],
      },
      toolchain: { main: "dist/toolchain.js", capabilities: ["agents.send"] },
    },
  });

  it("places each part", () => {
    const ssh = { kind: "ssh", host: "build-box" } as const;
    const local = { kind: "local" } as const;
    expect(partPlace("ui", ssh, true)).toEqual({ kind: "local" });
    expect(partPlace("machine", local, true)).toEqual({ kind: "local" });
    expect(partPlace("toolchain", local, false)).toEqual({ kind: "local" });
    expect(partPlace("toolchain", local, true)).toEqual({
      kind: "remote",
      hostKey: "local/toolchain",
      container: true,
    });
    expect(partPlace("machine", ssh, true)).toEqual({
      kind: "remote",
      hostKey: "build-box",
    });
    expect(partPlace("toolchain", ssh, false)).toEqual({
      kind: "remote",
      hostKey: "build-box",
    });
    expect(partPlace("toolchain", ssh, true)).toEqual({
      kind: "remote",
      hostKey: "build-box/toolchain",
      container: true,
    });
  });

  it("reads the table and checks it against the manifest", () => {
    const { grants, problems } = parseHostGrants({
      "build-box": ["clipboard.read", "ui.read"],
      "build-box/toolchain": ["agents.send", "secrets"],
      "local/toolchain": [],
    });
    expect(problems).toEqual([]);
    expect(
      checkHostGrants(manifest, grants).map((p) => `${p.path}: ${p.message}`),
    ).toEqual([
      `hosts."build-box"[1]: "ui.read" は許可のときに与えられます。ホストごとに与えるのは、ホストによって変わる機能だけです`,
      `hosts."build-box/toolchain"[1]: "docker" の toolchain パートは "secrets" を宣言していないため、何も与えません`,
    ]);
  });

  it("refuses keys and names that are not grants", () => {
    const { problems } = parseHostGrants({
      local: ["clipboard.read"],
      "a/b": [],
      "build-box": ["fs"],
      x: "clipboard.read",
    });
    expect(problems.map((p) => p.path)).toEqual([
      `hosts."local"`,
      `hosts."a/b"`,
      `hosts."build-box"[0]`,
      `hosts."x"`,
    ]);
  });

  it("grants a host-sensitive capability to a remote part only by its host's line", () => {
    const machine = manifest.parts.machine!;
    const { grants } = parseHostGrants({ "build-box": ["clipboard.read"] });
    const remote = { kind: "remote", hostKey: "other" } as const;
    const on = (
      capability: Capability,
      place: PartPlace,
      approved: readonly Capability[] = [capability],
    ) => accessOf("machine", machine, approved, capability, place, grants);
    expect(on("clipboard.read", { kind: "local" })).toEqual({
      kind: "granted",
    });
    expect(on("ui.read", remote)).toEqual({ kind: "granted" });
    expect(on("clipboard.read", remote)).toEqual({
      kind: "byHostsLine",
      line: `"other" = ["clipboard.read"]`,
    });
    expect(
      on("clipboard.read", { kind: "remote", hostKey: "build-box" }),
    ).toEqual({ kind: "granted" });
    // Not declared, or not approved: nothing grants it.
    expect(on("terminal", { kind: "local" })).toEqual({ kind: "undeclared" });
    expect(on("clipboard.read", { kind: "local" }, [])).toEqual({
      kind: "unapproved",
    });
  });

  it("has a capability of this machine's alone nowhere else, whatever is approved and granted", () => {
    const grants = new Map([["build-box", ["page"] as const]]);
    const on = (place: PartPlace) =>
      accessOf("ui", manifest.parts.ui, ["page"], "page", place, grants);
    expect(on({ kind: "local" })).toEqual({ kind: "granted" });
    expect(on({ kind: "remote", hostKey: "build-box" })).toEqual({
      kind: "notThere",
    });
  });
});
