import { describe, expect, it } from "vitest";
import {
  configDocument,
  defaultConfig,
  interpretConfig,
  observeConfigKeys,
  parseConfigText,
  RETIRED_KEYS,
} from "./config.js";
import { configKeyReferences } from "./configReference.js";
import { configSkillText } from "../main/agent/configSkill.js";
import { checkSettingsText } from "./config.js";

/** What each `[]` entry needs besides the key under test, and what each `*` is. */
function contextFor(key: string): {
  readonly path: readonly (string | number)[];
  readonly base: Record<string, unknown>;
} {
  const parts = key.split(".");
  const path: (string | number)[] = [];
  let base: Record<string, unknown> = {};
  for (const [index, part] of parts.entries()) {
    if (part === "*") {
      path.push(
        parts[0] === "themes"
          ? "T"
          : parts[0] === "editor"
            ? "ls"
            : parts[0] === "extensions"
              ? "o/r"
              : parts[0] === "agent_actions"
                ? index === 1
                  ? "always"
                  : "send_ok"
                : "timer.review_plan",
      );
      continue;
    }
    if (part.endsWith("[]")) {
      path.push(part.slice(0, -2), 0);
      continue;
    }
    path.push(part);
  }
  const leaf = parts.at(-1) ?? "";
  if (key.startsWith("themes."))
    base = {
      background: "#000000",
      foreground: "#ffffff",
      palette: Array.from({ length: 16 }, () => "#808080"),
    };
  else if (key.startsWith("editor.language_servers."))
    base = { command: ["ls"], languages: ["rust"] };
  else if (key.startsWith("extensions.")) base = { version: "v1" };
  else if (key.startsWith("agent_profiles[]."))
    base = { id: "p", kind: "claude", display_name: "P" };
  else if (key.startsWith("workspace_sources[]."))
    base = ["create_if_missing"].includes(leaf)
      ? { id: "d", type: "date", path: "~/d/YYYYMMDD" }
      : ["command", "timeout_ms"].includes(leaf)
        ? { id: "c", type: "command", command: ["true"] }
        : { id: "f", type: "filesystem", path: "~/src" };
  else if (/^orchestrator\.github\.(quiet|blocked)_lanes\[\]\./u.test(key))
    base = { project: "o/1", status: "Parked" };
  else if (key.startsWith("orchestrator.timers[]."))
    base = { name: "t", interval: "30m" };
  return { path, base };
}

function documentWith(key: string, example: string): Record<string, unknown> {
  const value = (parseConfigText(`x = ${example}`) as { x: unknown }).x;
  const { path, base } = contextFor(key);
  // Every file says its shape; DevHub refuses one that does not.
  const document: Record<string, unknown> = { version: 4 };
  // It must name a profile shown as a GUI.
  if (key.startsWith("orchestrator.purposes."))
    document["agents"] = { default_presentation: "gui" };
  let cursor: Record<string, unknown> | unknown[] = document;
  const parentDepth = path.length - 1;
  for (let at = 0; at < parentDepth; at++) {
    const step = path[at]!;
    const next = path[at + 1]!;
    const isEntry = at === parentDepth - 1;
    const container = cursor as Record<string | number, unknown>;
    if (container[step] === undefined)
      container[step] =
        typeof next === "number" ? [] : isEntry ? { ...base } : {};
    cursor = container[step] as Record<string, unknown>;
  }
  (cursor as Record<string | number, unknown>)[path[parentDepth]!] = value;
  return document;
}

/** A path the parser checks, in the reference's spelling. */
function normalized(prefix: string): string {
  const plain = prefix.replace(/\[\d+\]/gu, "[]");
  if (plain.startsWith("themes.")) return "themes.*";
  if (plain.startsWith("editor.language_servers."))
    return "editor.language_servers.*";
  if (plain.startsWith("extensions.")) return "extensions.*";
  if (plain.startsWith("agent_actions.") && plain.split(".").length === 3)
    return "agent_actions.*.*";
  return plain;
}

describe("the /devhub-config reference", () => {
  const entries = configKeyReferences();
  const documented = new Set(entries.map((entry) => entry.key));

  it("names each key once", () => {
    expect(documented.size).toBe(entries.length);
  });

  it("gives every key an example DevHub's parser loads", () => {
    for (const entry of entries)
      expect(
        () => interpretConfig(documentWith(entry.key, entry.example)),
        entry.key,
      ).not.toThrow();
  });

  it("states the real default", () => {
    const defaults = defaultConfig();
    for (const entry of entries) {
      if (entry.default === undefined) continue;
      expect(
        interpretConfig(documentWith(entry.key, entry.default)),
        entry.key,
      ).toEqual(defaults);
    }
  });

  it("covers every key the parser takes, and only those", () => {
    const allowed = new Map<string, Set<string>>();
    const observe = (prefix: string, keys: readonly string[]) => {
      const at = normalized(prefix);
      const set = allowed.get(at) ?? new Set<string>();
      for (const key of keys) set.add(key);
      allowed.set(at, set);
    };
    observeConfigKeys(observe, () => {
      interpretConfig(configDocument(defaultConfig()));
      for (const entry of entries)
        interpretConfig(documentWith(entry.key, entry.example));
    });
    const real = new Set<string>();
    // The triggers are names, like a theme's: said in the skill's prose.
    for (const [prefix, keys] of allowed)
      for (const key of keys)
        real.add(
          prefix === ""
            ? key
            : prefix === "agent_actions"
              ? "agent_actions.*"
              : `${prefix}.${key}`,
        );
    const text = configSkillText("/x/bin/devhub");
    for (const trigger of allowed.get("agent_actions") ?? [])
      expect(text).toContain(trigger);
    const undocumented = [...real].filter(
      (key) =>
        !documented.has(key) &&
        // A table is documented by its keys.
        ![...documented].some(
          (one) => one.startsWith(`${key}.`) || one.startsWith(`${key}[].`),
        ) &&
        !Object.keys(RETIRED_KEYS).includes(key),
    );
    expect(undocumented).toEqual([]);
    const unknown = [...documented].filter((key) => !real.has(key));
    expect(unknown).toEqual([]);
  });

  it("is what the skill says, with every retired key", () => {
    const text = configSkillText("/x/bin/devhub");
    for (const entry of entries) {
      const leaf = entry.key.split(/\.|\[\]\./u).at(-1)!;
      expect(
        text
          .split("\n")
          .some(
            (line) => line.startsWith("- `") && line.includes(`${leaf} = `),
          ),
        entry.key,
      ).toBe(true);
    }
    for (const key of Object.keys(RETIRED_KEYS))
      expect(text).toContain(`\`${key}\``);
    expect(text).toContain('"/x/bin/devhub" --tell settings check');
  });

  it("explains blocked_lanes in full: what it does, matching, where the names come from, an example, and the lane rule", () => {
    const text = configSkillText("/x/bin/devhub");
    const line = text
      .split("\n")
      .find((one) => one.startsWith("- `blocked_lanes = "))!;
    expect(line).toBeDefined();
    expect(line).toContain(
      "A gate (task gate new) may be added only for a blocked task or one with no card",
    );
    expect(line).toContain("blocked_no_gate");
    expect(line).toContain("Matched as quiet_lanes is");
    expect(line).toContain("Status on a GitHub Project");
    expect(line).toContain("copy the column titles");
    expect(line).toContain(
      'Example: blocked_lanes = [{ project = "my-org/7", status = "Blocked" }].',
    );
    expect(line).toContain("renamed from blocking_lanes, which is refused");
    expect(
      checkSettingsText(
        'version = 4\n[orchestrator.github]\nblocked_lanes = [{ project = "my-org/7", status = "Blocked" }]\n',
      ).ok,
    ).toBe(true);
    expect(
      checkSettingsText(
        'version = 4\n[orchestrator.github]\nblocked_lanes = ["Blocked"]\n',
      ).ok,
    ).toBe(false);
  });

  it("shows the two lane lists together in one example block under [orchestrator.github], one the check passes", () => {
    const text = configSkillText("/x/bin/devhub");
    const block = /```toml\n(\[orchestrator\.github\][\s\S]*?)```/u.exec(
      text,
    )?.[1];
    expect(block).toBeDefined();
    for (const list of ["quiet_lanes", "blocked_lanes"])
      expect(block).toContain(`${list} = [`);
    expect(checkSettingsText(`version = 4\n${block!}`).ok).toBe(true);
  });

  it("refuses the old keys in the check, saying where they moved", () => {
    expect(
      checkSettingsText(
        'version = 4\n[orchestrator]\nblocking_lanes = ["Blocked"]\n',
      ).problem,
    ).toMatch(
      /unknown_key at orchestrator\.blocking_lanes: moved to \[orchestrator\.github\] blocked_lanes/u,
    );
    expect(
      checkSettingsText(
        'version = 4\n[orchestrator.github]\nblocking_lanes = [{ project = "my-org/7", status = "Blocked" }]\n',
      ).problem,
    ).toMatch(
      /unknown_key at orchestrator\.github\.blocking_lanes: renamed to blocked_lanes/u,
    );
    expect(
      checkSettingsText(
        'version = 4\n[orchestrator]\nin_progress_lane = "Doing"\n',
      ).problem,
    ).toMatch(
      /unknown_key at orchestrator\.in_progress_lane: removed: DevHub no longer moves cards/u,
    );
    expect(
      checkSettingsText(
        'version = 4\n[orchestrator.github]\nin_progress_lanes = [{ project = "my-org/7", status = "In Progress" }]\n',
      ).problem,
    ).toMatch(
      /unknown_key at orchestrator\.github\.in_progress_lanes: removed: DevHub no longer moves cards/u,
    );
  });

  it("says under [orchestrator] that DevHub owns orchestration and the root's skill only adds domain knowledge", () => {
    const text = configSkillText("/x/bin/devhub");
    const section = text.slice(text.indexOf("### [orchestrator] "));
    const note = section.split("\n")[1]!;
    expect(note).toContain("DevHub owns how the orchestrator works");
    expect(note).toContain("only adds domain knowledge");
    expect(note).toContain("lanes");
    expect(note).toContain("/devhub-orchestrator");
  });
});

describe("settings check", () => {
  it("passes the defaults, refuses a bad value, reports a retired key", () => {
    expect(checkSettingsText("version = 4\n")).toEqual({
      ok: true,
      retired: [],
    });
    expect(checkSettingsText("").problem).toBe(
      "unsupported_version at version",
    );
    expect(
      checkSettingsText('version = 4\n[appearance]\nmode = "dim"\n').problem,
    ).toMatch(/^invalid_appearance at appearance/u);
    const retired = checkSettingsText(
      'version = 4\n[general]\neditor = "code"\n',
    );
    expect(retired.ok).toBe(true);
    expect(retired.retired.map((one) => one.key)).toEqual(["general.editor"]);
    expect(checkSettingsText("[general\n").ok).toBe(false);
  });
});
