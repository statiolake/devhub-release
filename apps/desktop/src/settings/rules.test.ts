/**
 * A field of a collection's entry refuses exactly what a save would, over a
 * corpus of values: what it says is asked of the entry's declaration
 * (`configTables/`), so that a field whose rule went missing would let
 * through what `validateConfig` does not.
 */

import { anAgentProfileId } from "../model/ids.testKit.js";
import { aConfiguredAgentProfile } from "../model/configTables/agentProfiles.testKit.js";
import { aFilesystemSource } from "../model/configTables/workspaceSources.testKit.js";
import { describe, expect, it } from "vitest";
import { defaultConfig, validateConfig, type Config } from "../model/config.js";
import {
  AGENT_PROFILES,
  type ConfiguredAgentProfile,
} from "../model/configTables/agentProfiles.js";
import {
  newSource,
  WORKSPACE_SOURCES,
  type DateSource,
  type FilesystemSource,
  type WorkspaceKind,
  type WorkspaceSource,
} from "../model/configTables/workspaceSources.js";
import {
  choiceOf,
  entryProblem,
  workspaceKindsOf,
  MATCH_CHOICES,
} from "./rules";

/** Everything a free-text field in this window plausibly receives. */
const CORPUS = [
  "",
  " ",
  "a",
  "abc",
  "ABC",
  "Abc",
  "a-b_c",
  "a.b",
  "1abc",
  "-lead",
  "_lead",
  "with space",
  "~",
  "~/dev",
  "~user",
  "/usr/local/bin/git",
  "x/y",
  "node_modules",
  "*.log",
  "a[1]",
  "~/YYYY/[DD]",
  "~/YYYY/[DD",
  "~/YYYY/DD]",
  "a{b}",
  "a?b",
  "a\\b",
  "VAR_1",
  "1VAR",
  "-u",
  "-2",
  "-x",
  "a".repeat(64),
  "a".repeat(65),
  "a\u0000b",
];

const SOURCE: FilesystemSource = aFilesystemSource({
  id: "source",
  path: "~/dev",
  min_depth: 1,
  max_depth: 2,
  kinds: ["git_repository"],
});

const DATED: DateSource = {
  type: "date",
  id: "daily",
  path: "~/workspace/daily/YYYY/MMDD",
  create_if_missing: true,
};

const PROFILE: ConfiguredAgentProfile = aConfiguredAgentProfile({
  id: anAgentProfileId("agent"),
  display_name: "Agent",
  kind: "codex",
  command: "codex",
});

function base(): Config {
  return {
    ...defaultConfig(),
    workspace_sources: [SOURCE],
    agent_profiles: [PROFILE],
  };
}

/** Whether the loader would take this config at all. */
function accepted(config: Config): boolean {
  try {
    validateConfig(config);
    return true;
  } catch {
    // The verdict is the whole answer here; which code it refused with is
    // `config.test.ts`'s subject, not this one's.
    return false;
  }
}

const sourceProblem = (next: WorkspaceSource, among = [SOURCE]) =>
  entryProblem(WORKSPACE_SOURCES, among, 0, next, "ソース");
const profileProblem = (next: ConfiguredAgentProfile) =>
  entryProblem(AGENT_PROFILES, [PROFILE], 0, next, "プロファイル");

/**
 * One field against the save, over the whole corpus. What is compared names
 * the value and both verdicts, so that the 19th string that fails can be read.
 */
function sources(place: (value: string) => WorkspaceSource) {
  for (const value of CORPUS) {
    const source = place(value);
    expect({ value, taken: sourceProblem(source) === undefined }).toEqual({
      value,
      taken: accepted({ ...base(), workspace_sources: [source] }),
    });
  }
}

function profiles(place: (value: string) => ConfiguredAgentProfile) {
  for (const value of CORPUS) {
    const profile = place(value);
    expect({ value, taken: profileProblem(profile) === undefined }).toEqual({
      value,
      taken: accepted({ ...base(), agent_profiles: [profile] }),
    });
  }
}

describe("what the fields of an entry refuse", () => {
  it("is what a save refuses of a source", () => {
    sources((id) => ({ ...SOURCE, id }));
    sources((path) => ({ ...SOURCE, path }));
    sources((path) => ({ ...DATED, path }));
    sources((name) => ({ ...SOURCE, exclude_names: [name] }));
  });

  it("is what a save refuses of a profile", () => {
    profiles((id) => ({ ...PROFILE, id: anAgentProfileId(id) }));
    profiles((display_name) => ({ ...PROFILE, display_name }));
    profiles((command) => ({ ...PROFILE, command }));
    profiles((key) => ({ ...PROFILE, env: { [key]: "value" } }));
    profiles((argument) => ({ ...PROFILE, args: [argument] }));
  });

  it("says why in words for the field", () => {
    expect(profileProblem({ ...PROFILE, description: "a".repeat(301) })).toBe(
      "300 文字以内。",
    );
    expect(profileProblem({ ...PROFILE, display_name: " " })).toBe(
      "空白だけの名前は使えません。",
    );
    expect(sourceProblem({ ...SOURCE, max_depth: 17 })).toContain("16");
    expect(sourceProblem({ ...SOURCE, max_depth: 0 })).toBeDefined();
    expect(
      sourceProblem({ ...SOURCE, max_depth: Number("abc") }),
    ).toBeDefined();
    expect(
      sourceProblem({ ...SOURCE, id: "other" }, [
        SOURCE,
        { ...SOURCE, id: "other" },
      ]),
    ).toBe("その識別子はほかのソースで使われています。");
  });

  it("does not blame what is typed for what was wrong before", () => {
    const wrong = { ...SOURCE, max_depth: 40 };
    expect(sourceProblem({ ...wrong, path: "~/src" }, [wrong])).toBeUndefined();
    expect(sourceProblem({ ...wrong, path: "src" }, [wrong])).toBeDefined();
  });
});

describe("a new source", () => {
  it("is one a save takes, whatever its type", () => {
    for (const type of ["filesystem", "command", "date"] as const)
      expect(
        accepted({ ...base(), workspace_sources: [newSource(type, "new")] }),
        type,
      ).toBe(true);
  });
});

describe("what a filesystem source can look for", () => {
  it("offers every set of kinds the loader accepts, and no other", () => {
    for (const [choice] of MATCH_CHOICES) {
      const kinds = workspaceKindsOf(choice);
      expect(
        accepted({ ...base(), workspace_sources: [{ ...SOURCE, kinds }] }),
        choice,
      ).toBe(true);
      // Round trip: what the popup shows for a config is the choice that
      // produced it, so opening and closing the window changes nothing.
      expect(choiceOf(kinds)).toBe(choice);
    }
  });

  it("cannot express the combination the loader refuses", () => {
    // Three independent checkboxes could: "Any folder" plus "Git repositories"
    // is a config that saves and then comes back refused, naming `kinds`.
    const mixed: WorkspaceKind[] = ["directory", "git_repository"];
    expect(
      accepted({ ...base(), workspace_sources: [{ ...SOURCE, kinds: mixed }] }),
    ).toBe(false);
    expect(
      MATCH_CHOICES.map(([choice]) => workspaceKindsOf(choice)),
    ).not.toContainEqual(mixed);
  });
});
