import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CONFIG_SCHEMA_VERSION,
  ConfigError,
  type Config,
  type ConfigPaths,
  type ConfiguredAgentProfile,
  ConfigStore,
  configOntoDocument,
  configToToml,
  maskConfig,
  defaultConfig,
  isSafeTmuxArgument,
  isValidSocketName,
  parseConfig,
  withoutReservedProfile,
  customThemesOf,
  themeSelectionOf,
  type ValidationCode,
  profilePresentation,
} from "./config.js";
import { chordKeyId } from "./chordKeys.js";
import {
  ORCHESTRATOR_LAUNCH_ID,
  PLAINTEXT_KEPT,
  reservedProfileProblem,
} from "./domain.js";
import { resolveBindings } from "./commands.js";
import { isValidFontFamily, MAX_FONT_FAMILY_LENGTH } from "./fontFamily.js";
import {
  makeScratchDir,
  removeScratchDir,
  skipUnlessHeld,
} from "./testScratch.js";

function codeOf(run: () => unknown): ValidationCode | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof ConfigError ? error.code : undefined;
  }
  return undefined;
}

const MINIMAL = "version = 1\n";
const EMPTY_FONT = 'version = 1\n[appearance]\nterminal_font_family = ""\n';

/** What a refusal says: its code, the key, and where it moved or why it went. */
function refusalOf(text: string): ConfigError["diagnostic"] | undefined {
  try {
    parseConfig(text);
  } catch (error) {
    return error instanceof ConfigError ? error.diagnostic : undefined;
  }
  return undefined;
}

function pathOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof ConfigError ? error.diagnostic.path : undefined;
  }
  return undefined;
}

describe("parsing", () => {
  it("fills every section from defaults when only the version is present", () => {
    const config = parseConfig(MINIMAL);
    expect(config).toEqual(defaultConfig());
  });

  it("reads the API switch, off by default, and the weekly switch point, 100 by default", () => {
    expect(defaultConfig().claude.api_switch).toBe(false);
    expect(defaultConfig().claude.api_switch_weekly_percent).toBe(100);
    const config = parseConfig(
      "version = 1\n[claude]\napi_switch = true\napi_switch_weekly_percent = 80\n",
    );
    expect(config.claude.api_switch).toBe(true);
    expect(config.claude.api_switch_weekly_percent).toBe(80);
    expect(configToToml(config)).toContain("api_switch_weekly_percent = 80");
    for (const bad of ["0", "101", "50.5"])
      expect(
        pathOf(() =>
          parseConfig(
            `version = 1\n[claude]\napi_switch_weekly_percent = ${bad}\n`,
          ),
        ),
      ).toBe("claude.api_switch_weekly_percent");
    // The retired name is not read as the new one.
    expect(
      pathOf(() => parseConfig("version = 1\n[claude]\napi_fallback = true\n")),
    ).toBe("claude.api_fallback");
  });

  it("reads [claude] accounts (Claude profiles) and api_keys (labels), empty by default", () => {
    expect(defaultConfig().claude.accounts).toEqual([]);
    expect(defaultConfig().claude.api_keys).toEqual([]);
    const profiles = `
[[agent_profiles]]
id = "claude-a"
display_name = "Claude A"
kind = "claude"
env = { CLAUDE_CONFIG_DIR = "/u/.claude" }

[[agent_profiles]]
id = "claude-b"
display_name = "Claude B"
kind = "claude"
env = { CLAUDE_CONFIG_DIR = "/u/.claude-b" }

[[agent_profiles]]
id = "codex"
display_name = "Codex"
kind = "codex"
`;
    const config = parseConfig(
      `version = 1\n[claude]\naccounts = ["claude-a", "claude-b"]\napi_keys = ["work", "personal"]\n${profiles}`,
    );
    expect(config.claude.accounts).toEqual(["claude-a", "claude-b"]);
    expect(config.claude.api_keys).toEqual(["work", "personal"]);
    const toml = configToToml(config);
    expect(toml).toContain('accounts = [ "claude-a", "claude-b" ]');
    expect(parseConfig(toml).claude).toEqual(config.claude);
    // Defaults are not written.
    expect(configToToml(defaultConfig())).not.toContain("accounts");
    for (const [bad, path] of [
      ['accounts = ["nobody"]', "claude.accounts"],
      ['accounts = ["codex"]', "claude.accounts"],
      ['accounts = ["claude-a", "claude-a"]', "claude.accounts"],
      ['accounts = "claude-a"', "claude.accounts"],
      ['api_keys = ["Work"]', "claude.api_keys"],
      ['api_keys = ["a.b"]', "claude.api_keys"],
      ['api_keys = ["w", "w"]', "claude.api_keys"],
    ] as const)
      expect(
        pathOf(() => parseConfig(`version = 1\n[claude]\n${bad}\n${profiles}`)),
      ).toBe(path);
  });

  it("refuses neovim_terminal_overlay, a key of the removed Neovim editor", () => {
    expect(
      pathOf(() =>
        parseConfig("version = 1\n[general]\nneovim_terminal_overlay = true\n"),
      ),
    ).toBe("general.neovim_terminal_overlay");
  });

  it("refuses the editor and the workbench keys, gone with VS Code, saying why", () => {
    for (const line of [
      'editor = "vscode"',
      'editor = "neovim"',
      "workbench_freeze = false",
      "workbench_discard_minutes = 0",
    ]) {
      const text = `version = 1\n[general]\n${line}\n`;
      expect(refusalOf(text)).toEqual({
        code: "unknown_key",
        path: `general.${line.split(" ")[0] ?? ""}`,
        hint: expect.stringMatching(
          /^removed: .*no VS Code.*; delete this key$/u,
        ),
      });
    }
  });

  it("knows no awake cap, hibernation time or default view any more", () => {
    for (const key of [
      "workbench_awake_max = 2",
      "workbench_hibernate_minutes = 10",
      'default_view = "editor"',
    ]) {
      expect(
        codeOf(() => parseConfig(`version = 1\n[general]\n${key}\n`)),
      ).toBe("unknown_key");
    }
  });

  it("leaves a row at the font's own line box, because the multiplier lands above the text and not around it", () => {
    // Measured in Electron at 12px, dpr 2, SauceCodePro Nerd Font Mono: at 1.2
    // the cell was 36 device px with 13 of clearance above the capitals and 1
    // below the descenders. xterm spends the multiplier as half-leading around
    // the font's bounding box, and that box already holds all of its slack
    // above the ink.
    expect(parseConfig(MINIMAL).appearance.terminalLineHeight).toBe(1);
    expect(defaultConfig().appearance.terminalLineHeight).toBe(1);
  });

  it("reads terminal_font_thicken, off unless it is said, and keeps it", () => {
    expect(parseConfig(MINIMAL).appearance.terminalFontThicken).toBe(false);
    expect(defaultConfig().appearance.terminalFontThicken).toBe(false);
    const on = parseConfig(
      "version = 1\n[appearance]\nterminal_font_thicken = true\n",
    );
    expect(on.appearance.terminalFontThicken).toBe(true);
    expect(configToToml(on)).toContain("terminal_font_thicken = true");
    expect(parseConfig(configToToml(on))).toEqual(on);
    expect(
      codeOf(() =>
        parseConfig(
          'version = 1\n[appearance]\nterminal_font_thicken = "yes"\n',
        ),
      ),
    ).toBe("invalid_type");
  });

  it("offers the four agents DevHub knows how to start", () => {
    expect(
      defaultConfig().agentProfiles.map((profile) => [
        profile.id,
        profile.kind,
        profile.command,
      ]),
    ).toEqual([
      ["codex", "codex", "codex"],
      ["claude", "claude", "claude"],
      // A screen manifest now, so a kind of its own — and a command that is
      // deliberately not the kind's name, because `cursor` is the editor.
      ["cursor", "cursor", "cursor-agent"],
      ["opencode", "opencode", "opencode"],
    ]);
  });

  it("reads a dated source, and defaults it to offering today before it exists", () => {
    const source = [
      "version = 1",
      "",
      "[[workspace_sources]]",
      'type = "date"',
      'id = "daily"',
      'path = "~/workspace/daily/YYYY/MMDD"',
      "",
    ].join("\n");
    expect(parseConfig(source).workspaceSources).toEqual([
      {
        type: "date",
        id: "daily",
        path: "~/workspace/daily/YYYY/MMDD",
        create_if_missing: true,
      },
    ]);
    // And it survives being written back out.
    expect(parseConfig(configToToml(parseConfig(source)))).toEqual(
      parseConfig(source),
    );
  });

  it("refuses a dated source whose brackets do not close", () => {
    const source = [
      "version = 1",
      "",
      "[[workspace_sources]]",
      'type = "date"',
      'id = "daily"',
      'path = "~/[YYYY"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("invalid_date_template");
  });

  it("refuses a dated source whose folder name would expand", () => {
    // The mistake that has no symptom: `summaries` contains `mm`, so the
    // picker would offer `~/Documents/su25aries/2026` and report it missing.
    const source = [
      "version = 1",
      "",
      "[[workspace_sources]]",
      'type = "date"',
      'id = "daily"',
      'path = "~/Documents/summaries/YYYY"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("ambiguous_date_token");
    // The diagnostic has to be actionable on its own: which source, which
    // segment, which token, and what to write instead.
    const where = pathOf(() => parseConfig(source)) ?? "";
    expect(where).toContain('source "daily"');
    expect(where).toContain('the segment "summaries"');
    expect(where).toContain("date token mm");
    expect(where).toContain("[summaries]");
  });

  it("takes a dated source that says which parts are text", () => {
    const dated = (path: string) =>
      [
        "version = 1",
        "",
        "[[workspace_sources]]",
        'type = "date"',
        'id = "daily"',
        `path = "${path}"`,
        "",
      ].join("\n");
    for (const path of [
      "~/Documents/[summaries]/YYYY",
      "~/YYYY-MM-DD",
      "~/workspace/daily/YYYY/MMDD",
    ]) {
      expect(() => parseConfig(dated(path))).not.toThrow();
    }
    expect(codeOf(() => parseConfig(dated("~/logsYYYY")))).toBe(
      "ambiguous_date_token",
    );
  });

  it("ships one action per thing that can fire one", () => {
    // Defaults rather than a fixed set: the wording is the person's, and a file
    // that lists actions replaces this list entirely. What DevHub decides is
    // that these things can happen — assigning an Issue, and the Smart
    // Buttons an Agent's pane offers while work is under way.
    const actions = parseConfig(MINIMAL).agentActions;
    expect(actions.map((action) => action.id)).toEqual([
      "issue_assignment",
      "commit_changes",
      "push_commits",
      "open_pull_request",
      "ready_draft_pull_request",
      "address_review_comments",
      "fix_ci",
      "send_ok",
    ]);
    for (const action of actions) {
      expect(action.display_name.length).toBeGreaterThan(0);
      expect(action.template.length).toBeGreaterThan(0);
    }
  });

  /**
   * The file adds to the actions DevHub ships rather than replacing them.
   *
   * This is the whole point of the shape. It used to be an array, and an array
   * is what a scope replaces whole — so every configuration that had ever saved
   * one action had thereby deleted every action added to DevHub afterwards, and
   * nobody had the commit, push or pull-request buttons.
   */
  it("adds the file's actions to the ones DevHub ships", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.issue.implement]",
      'display_name = "Work on it"',
      'template = "read {{ISSUE_URL}}"',
      "",
      "[agent_actions.issue.review]",
      'display_name = "Review it"',
      'template = "review {{ISSUE_URL}}"',
      "",
    ].join("\n");
    expect(
      parseConfig(source).agentActions.map((action) => action.display_name),
    ).toEqual([
      "Work on the Issue",
      "Work on it",
      "Review it",
      "Commit the changes",
      "Push the commits",
      "Open a pull request",
      "Get the draft PR ready",
      "Address review comments",
      "Fix CI",
      "OK",
    ]);
    expect(parseConfig(configToToml(parseConfig(source)))).toEqual(
      parseConfig(source),
    );
  });

  // The Smart Buttons say what they send, so a sheet asking a person to
  // approve the sentence on the button they just pressed is a second click,
  // not a safeguard. The Issue action's text is not on its button.
  it("sends the Smart Buttons without a review sheet", () => {
    const actions = defaultConfig().agentActions;
    const confirms = Object.fromEntries(
      actions.map((action) => [action.id, action.confirm_before_send]),
    );
    expect(confirms).toEqual({
      issue_assignment: true,
      commit_changes: false,
      push_commits: false,
      open_pull_request: false,
      ready_draft_pull_request: false,
      address_review_comments: false,
      fix_ci: false,
      send_ok: false,
    });
  });

  // `start = "draft" | "send"` was DevHub's own key for a while, and DevHub
  // wrote it into every file it saved: an Issue action now always sends, so
  // the key is retired — it loads, is named, and the next save drops it.
  it("loads an Issue action's retired start, names it, and drops it on save", () => {
    const source = [
      `version = ${String(CONFIG_SCHEMA_VERSION)}`,
      "",
      "[agent_actions.issue.issue_assignment]",
      'display_name = "Work on the Issue"',
      'template = "このIssueを読み、実装をしてください。\\n{{ISSUE_URL}}\\n"',
      "confirm_before_send = true",
      'start = "draft"',
      "order = 0",
      "",
      "[agent_actions.issue.implement_now]",
      'display_name = "Implement it now"',
      'template = "{{ISSUE_URL}}"',
      'start = "send"',
      "",
    ].join("\n");
    expect(refusalOf(source)).toMatchObject({
      code: "unknown_key",
      path: "agent_actions.issue.issue_assignment.start",
      hint: expect.stringContaining("confirm_before_send"),
    });
  });

  it("refuses a start on a Smart Button, which never had one", () => {
    const head = `version = ${String(CONFIG_SCHEMA_VERSION)}\n`;
    expect(
      codeOf(() =>
        parseConfig(
          `${head}[agent_actions.commit.commit_changes]\nstart = "draft"\n`,
        ),
      ),
    ).toBe("unknown_key");
  });

  // Every file DevHub has ever written says `true` for every action, because
  // that is what the default was and DevHub writes the whole table. A new
  // default nobody gets is not a default.
  it("reads an untouched built-in's stored true as the old default", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.commit.commit_changes]",
      'display_name = "Commit the changes"',
      "confirm_before_send = true",
      "",
    ].join("\n");
    const config = parseConfig(source);
    expect(
      config.agentActions.find((one) => one.id === "commit_changes")
        ?.confirm_before_send,
    ).toBe(false);
    // And the file is written forward, so the answer is migrated once rather
    // than argued with on every load.
    expect(config.version).toBe(CONFIG_SCHEMA_VERSION);
  });

  it("leaves a stored true alone once the file is in the new shape", () => {
    const source = [
      `version = ${String(CONFIG_SCHEMA_VERSION)}`,
      "",
      "[agent_actions.commit.commit_changes]",
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agentActions.find(
        (one) => one.id === "commit_changes",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("leaves a stored true alone on a built-in somebody has reworded", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.commit.commit_changes]",
      'template = "commit it my way"',
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agentActions.find(
        (one) => one.id === "commit_changes",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("leaves a stored true alone on an action somebody wrote", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.commit.commit_in_pieces]",
      'display_name = "Commit in pieces"',
      'template = "commit it in pieces"',
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agentActions.find(
        (one) => one.id === "commit_in_pieces",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("keeps the Issue action's sheet, which is where the text is", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.issue.issue_assignment]",
      "confirm_before_send = true",
      "",
    ].join("\n");
    expect(
      parseConfig(source).agentActions.find(
        (one) => one.id === "issue_assignment",
      )?.confirm_before_send,
    ).toBe(true);
  });

  it("takes the file's word about an action DevHub ships", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.commit.commit_changes]",
      'template = "commit it"',
      "confirm_before_send = false",
      "",
    ].join("\n");
    const action = parseConfig(source).agentActions.find(
      (one) => one.id === "commit_changes",
    );
    expect(action?.template).toBe("commit it");
    expect(action?.confirm_before_send).toBe(false);
    // The name it did not restate is still the one DevHub ships, rather than
    // an empty string that would validate as a nameless action.
    expect(action?.display_name).toBe("Commit the changes");
  });

  it("takes an action away only when the file says so", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.push.push_commits]",
      "enabled = false",
      "",
    ].join("\n");
    const actions = parseConfig(source).agentActions;
    expect(actions.map((one) => one.id)).toContain("push_commits");
    expect(actions.find((one) => one.id === "push_commits")?.enabled).toBe(
      false,
    );
  });

  it("reads the Smart Button triggers, and whether each action is a button", () => {
    const source = [
      "version = 3",
      "",
      "[agent_actions.ci_failing.fix_ci]",
      "button = false",
      "",
      "[agent_actions.unresolved_review_comments.answer_reviewers]",
      'display_name = "Answer the reviewers"',
      'template = "{{PR_URL}} has {{UNRESOLVED}} open threads"',
      "",
    ].join("\n");
    const config = parseConfig(source);
    const byId = (id: string) =>
      config.agentActions.find((one) => one.id === id);
    expect(byId("fix_ci")).toMatchObject({
      trigger: "ci_failing",
      button: false,
      confirm_before_send: false,
    });
    // Somebody's own action is a button unless it says otherwise, and is
    // reviewed unless it says otherwise, as every action somebody wrote is.
    expect(byId("answer_reviewers")).toMatchObject({
      trigger: "unresolved_review_comments",
      button: true,
      confirm_before_send: true,
    });
    // Every Smart Button DevHub ships is a button by default; the Issue flow
    // is not one.
    for (const action of defaultConfig().agentActions) {
      expect(action.button).toBe(action.trigger !== "issue");
    }
    expect(parseConfig(configToToml(config))).toEqual(config);
  });

  it("refuses `button` on an Issue action, which is not a button", () => {
    const source = [
      "version = 3",
      "",
      "[agent_actions.issue.issue_assignment]",
      "button = true",
      "",
    ].join("\n");
    expect(pathOf(() => parseConfig(source))).toBe(
      "agent_actions.issue.issue_assignment.button",
    );
  });

  it("refuses a trigger DevHub has no rule for", () => {
    const source = [
      "version = 3",
      "",
      "[agent_actions.deploy.ship_it]",
      'display_name = "Ship it"',
      'template = "ship"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBeDefined();
    expect(pathOf(() => parseConfig(source))).toBe("agent_actions.deploy");
  });

  it("puts a second action under a trigger after the one DevHub ships", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.commit.commit_in_pieces]",
      'display_name = "Commit in pieces"',
      'template = "commit each change on its own"',
      "",
    ].join("\n");
    expect(
      parseConfig(source)
        .agentActions.filter((one) => one.trigger === "commit")
        .map((one) => one.id),
    ).toEqual(["commit_changes", "commit_in_pieces"]);
  });

  it("orders a trigger's actions the way the file asks", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.commit.commit_in_pieces]",
      'display_name = "Commit in pieces"',
      'template = "one at a time"',
      "order = -1",
      "",
    ].join("\n");
    expect(
      parseConfig(source)
        .agentActions.filter((one) => one.trigger === "commit")
        .map((one) => one.id),
    ).toEqual(["commit_in_pieces", "commit_changes"]);
  });

  /**
   * The damage, and the repair. A file in the old shape is read as what it
   * meant — these actions, with these words — rather than as "and nothing
   * else", so the built-ins it had unwittingly deleted come back.
   */
  it("reads a file written in the old array shape, and restores what it dropped", () => {
    const source = [
      "version = 1",
      "",
      "[[agent_actions]]",
      'id = "issue_assignment"',
      'display_name = "Work on the Issue"',
      'template = "mine, edited"',
      "",
    ].join("\n");
    const actions = parseConfig(source).agentActions;
    expect(actions.map((one) => one.id)).toEqual([
      "issue_assignment",
      "commit_changes",
      "push_commits",
      "open_pull_request",
      "ready_draft_pull_request",
      "address_review_comments",
      "fix_ci",
      "send_ok",
    ]);
    // The person's own wording survives the move; the trigger comes back from
    // the id, which is all the old shape ever said about it.
    const issue = actions.find((one) => one.id === "issue_assignment");
    expect(issue?.template).toBe("mine, edited");
    expect(issue?.trigger).toBe("issue");
    expect(actions.find((one) => one.id === "push_commits")?.trigger).toBe(
      "push",
    );
    // And it is written back out in the new shape, so the next save is a file
    // that cannot lose an action again.
    expect(configToToml(parseConfig(source))).toContain(
      "[agent_actions.commit.commit_changes]",
    );
  });

  it("refuses two actions with one identifier", () => {
    // The flow's answer names an action by its id; two of them would make the
    // answer ambiguous.
    const source = [
      "version = 1",
      "",
      "[agent_actions.issue.same]",
      'display_name = "One"',
      'template = "a"',
      "",
      "[agent_actions.commit.same]",
      'display_name = "Two"',
      'template = "b"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("duplicate_identity");
  });

  it("loads a file with a profile under the orchestrator's own id, and runs without that one profile", () => {
    // The orchestrator's sessions launch under it: the profile is set aside,
    // with what names it, and the rest of the file is in use.
    const config = parseConfig(
      [
        "version = 1",
        "[appearance]",
        "terminal_font_size = 15",
        "[claude]",
        `accounts = ["${ORCHESTRATOR_LAUNCH_ID}", "claude-b"]`,
        "[orchestrator.purposes]",
        `solver = ["${ORCHESTRATOR_LAUNCH_ID}"]`,
        `chore = ["${ORCHESTRATOR_LAUNCH_ID}", "claude-b"]`,
        "[[agent_profiles]]",
        `id = "${ORCHESTRATOR_LAUNCH_ID}"`,
        'display_name = "Mine"',
        'kind = "claude"',
        'presentation = "gui"',
        "[[agent_profiles]]",
        'id = "claude-b"',
        'display_name = "B"',
        'kind = "claude"',
        'presentation = "gui"',
        "",
      ].join("\n"),
    );
    expect(config.agentProfiles.map((one) => one.id)).toEqual([
      ORCHESTRATOR_LAUNCH_ID,
      "claude-b",
    ]);
    const running = withoutReservedProfile(config);
    expect(running.setAside?.profile.display_name).toBe("Mine");
    expect(running.setAside?.purposes).toEqual(["chore", "solver"]);
    expect(running.setAside?.account).toBe(true);
    expect(
      reservedProfileProblem({
        displayName: "Mine",
        purposes: running.setAside!.purposes,
        account: running.setAside!.account,
      }),
    ).toContain(
      "DevHub also takes it out of [orchestrator.purposes] (chore, solver) and [claude] accounts.",
    );
    expect(
      reservedProfileProblem({
        displayName: "Mine",
        purposes: [],
        account: false,
      }),
    ).not.toContain("takes it out");
    expect(running.config.agentProfiles.map((one) => one.id)).toEqual([
      "claude-b",
    ]);
    expect(running.config.claude.accounts).toEqual(["claude-b"]);
    expect(running.config.orchestrator.purposes).toEqual({
      chore: ["claude-b"],
    });
    expect(running.config.appearance.terminalFontSize).toBe(15);
    // Without one, the settings are the same object.
    const plain = parseConfig("version = 1\n");
    expect(withoutReservedProfile(plain)).toEqual({ config: plain });
  });

  it("refuses an action with no name to show", () => {
    const source = [
      "version = 1",
      "",
      "[[agent_actions]]",
      'id = "nameless"',
      'display_name = "  "',
      'template = "a"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("invalid_profile");
  });

  it("refuses an unknown key rather than ignoring a typo", () => {
    expect(codeOf(() => parseConfig("version = 1\nnonsense = true\n"))).toBe(
      "unknown_key",
    );
    expect(
      codeOf(() => parseConfig("version = 1\n[general]\nnope = true\n")),
    ).toBe("unknown_key");
    expect(
      codeOf(() => parseConfig("version = 1\n[themes.Mine]\nnope = 1\n")),
    ).toBe("unknown_key");
  });

  it("refuses a retired key by name, as an unknown one, saying why it went", () => {
    expect(
      refusalOf('version = 1\n[appearance]\ncolor_scheme = "dark"\n'),
    ).toMatchObject({
      code: "unknown_key",
      path: "appearance.color_scheme",
      hint: expect.stringMatching(/^removed: .*; delete this key$/u),
    });
  });

  it("refuses runtimes.tmux: DevHub runs its own tmux, never a configured one", () => {
    expect(
      refusalOf('version = 1\n[runtimes]\ntmux = "/opt/homebrew/bin/tmux"\n'),
    ).toMatchObject({ code: "unknown_key", path: "runtimes.tmux" });
  });

  it("refuses a version it does not implement", () => {
    expect(
      codeOf(() =>
        parseConfig(`version = ${String(CONFIG_SCHEMA_VERSION + 1)}\n`),
      ),
    ).toBe("unsupported_version");
  });

  it("reports a syntax error as a parse diagnostic", () => {
    expect(codeOf(() => parseConfig("version = \n"))).toBe("parse");
  });

  it("rejects a runtime that is neither a path nor a bare command name", () => {
    expect(
      codeOf(() => parseConfig('version = 1\n[runtimes]\nshell = "bin/zsh"\n')),
    ).toBe("invalid_runtime");
    expect(
      parseConfig('version = 1\n[runtimes]\nshell = "~/bin/zsh"\n').runtimes
        .shell,
    ).toBe("~/bin/zsh");
  });

  it("allows only the two tmux arguments that cannot change targeting", () => {
    expect(isSafeTmuxArgument("-u")).toBe(true);
    expect(isSafeTmuxArgument("-2")).toBe(true);
    expect(isSafeTmuxArgument("-L")).toBe(false);
    expect(
      codeOf(() =>
        parseConfig('version = 1\n[runtimes]\ntmux_args = ["-L", "other"]\n'),
      ),
    ).toBe("forbidden_tmux_argument");
  });

  it("validates the socket name character set", () => {
    expect(isValidSocketName("devhub")).toBe(true);
    expect(isValidSocketName("dev/hub")).toBe(false);
    expect(isValidSocketName("")).toBe(false);
  });

  it("rejects appearance values outside the supported range", () => {
    expect(
      codeOf(() =>
        parseConfig("version = 1\n[appearance]\nterminal_font_size = 40\n"),
      ),
    ).toBe("invalid_appearance");
    expect(
      codeOf(() =>
        parseConfig('version = 1\n[appearance]\nsidebar_density = "roomy"\n'),
      ),
    ).toBe("invalid_appearance");
    expect(
      codeOf(() =>
        parseConfig('version = 1\n[appearance]\nmode = "midnight"\n'),
      ),
    ).toBe("invalid_appearance");
    expect(
      codeOf(() =>
        parseConfig('version = 1\n[appearance]\ntitle_bar = "floating"\n'),
      ),
    ).toBe("invalid_appearance");
  });

  describe("appearance.title_bar", () => {
    it("is a system title bar unless the file says otherwise", () => {
      expect(defaultConfig().appearance.titleBar).toBe("shown");
      expect(parseConfig("version = 1\n").appearance.titleBar).toBe("shown");
    });

    it("is read, kept and written back", () => {
      const config = parseConfig(
        'version = 1\n[appearance]\ntitle_bar = "hidden"\n',
      );
      expect(config.appearance.titleBar).toBe("hidden");
      expect(configToToml(config)).toContain('title_bar = "hidden"');
    });
  });

  describe("general.workbench", () => {
    it("is refused, saying there is no VS Code any more", () => {
      expect(
        refusalOf('version = 1\n[general]\nworkbench = "terminal"\n'),
      ).toMatchObject({
        code: "unknown_key",
        path: "general.workbench",
        hint: expect.stringContaining("no VS Code"),
      });
    });
  });

  describe("terminal.tmux_control_mode", () => {
    it("is refused, on or off: control mode is the only terminal", () => {
      for (const value of ["true", "false"])
        expect(
          refusalOf(`version = 1\n[terminal]\ntmux_control_mode = ${value}\n`),
        ).toMatchObject({
          code: "unknown_key",
          path: "terminal.tmux_control_mode",
          hint: expect.stringContaining("always tmux control clients"),
        });
    });
  });

  describe("terminal.remote_clipboard_read", () => {
    it("is on unless the file says otherwise, and is written back", () => {
      expect(defaultConfig().terminal.remoteClipboardRead).toBe(true);
      expect(parseConfig(MINIMAL).terminal.remoteClipboardRead).toBe(true);
      const off = parseConfig(
        "version = 1\n[terminal]\nremote_clipboard_read = false\n",
      );
      expect(off.terminal.remoteClipboardRead).toBe(false);
      expect(configToToml(off)).toContain("remote_clipboard_read = false");
      expect(
        codeOf(() =>
          parseConfig(
            'version = 1\n[terminal]\nremote_clipboard_read = "no"\n',
          ),
        ),
      ).toBe("invalid_type");
    });
  });

  describe("editor.options", () => {
    it("is empty unless the file says otherwise, and is written back", () => {
      expect(defaultConfig().editor.options).toEqual({});
      expect(parseConfig(MINIMAL).editor.options).toEqual({});
      const set = parseConfig(
        'version = 1\n[editor.options]\nts = 2\nignorecase = true\nqe = "\\\\"\n',
      );
      expect(set.editor.options).toEqual({
        ts: 2,
        ignorecase: true,
        qe: "\\",
      });
      expect(parseConfig(configToToml(set)).editor.options).toEqual(
        set.editor.options,
      );
    });

    it("refuses a value that is no boolean, integer or string, and an unknown key", () => {
      for (const bad of ["ts = 2.5", "ts = [1]", "ts = { a = 1 }"])
        expect(
          codeOf(() => parseConfig(`version = 1\n[editor.options]\n${bad}\n`)),
        ).toBe("invalid_type");
      expect(
        codeOf(() => parseConfig("version = 1\n[editor]\nnope = 1\n")),
      ).toBe("unknown_key");
    });
  });

  describe("editor.language_servers", () => {
    const server =
      'version = 1\n[editor.language_servers.rust-analyzer]\ncommand = ["rust-analyzer"]\nlanguages = ["rust"]\nroot_markers = ["Cargo.toml", ".git"]\ninit_options_section = "rust-analyzer"\n';
    const code = (text: string) => codeOf(() => parseConfig(text));
    const pathOf = (text: string): string | undefined => {
      try {
        parseConfig(text);
      } catch (error) {
        return error instanceof ConfigError ? error.diagnostic.path : undefined;
      }
      return undefined;
    };

    it("has none by default", () => {
      expect(defaultConfig().editor.languageServers).toEqual({});
      expect(parseConfig(MINIMAL).editor.languageServers).toEqual({});
    });

    it("reads a valid table and writes it back", () => {
      const config = parseConfig(server);
      expect(config.editor.languageServers["rust-analyzer"]).toEqual({
        command: ["rust-analyzer"],
        languages: ["rust"],
        rootMarkers: ["Cargo.toml", ".git"],
        rootRequired: false,
        disable: [],
        initOptionsSection: "rust-analyzer",
        personOnly: [],
      });
      expect(parseConfig(configToToml(config))).toEqual(config);
    });

    it("defaults root_markers", () => {
      const config = parseConfig(
        'version = 1\n[editor.language_servers.gopls]\ncommand = ["gopls", "serve"]\nlanguages = ["go"]\n',
      );
      expect(config.editor.languageServers["gopls"]).toEqual({
        command: ["gopls", "serve"],
        languages: ["go"],
        rootMarkers: [],
        rootRequired: false,
        disable: [],
        personOnly: [],
      });
    });

    it("refuses init_options, which are a section of editor-settings.toml (decision 24)", () => {
      let error: unknown;
      try {
        parseConfig(
          'version = 1\n[editor.language_servers.csharp_ls]\ncommand = ["csharp-ls"]\nlanguages = ["csharp"]\ninit_options = { AutomaticWorkspaceInit = true }\n',
        );
      } catch (caught) {
        error = caught;
      }
      expect((error as ConfigError).diagnostic).toMatchObject({
        code: "unknown_key",
        path: "editor.language_servers.csharp_ls.init_options",
      });
      expect((error as ConfigError).message).toMatch(
        /init_options_section = "csharp_ls"` and a `\[csharp_ls\]` table there/u,
      );
    });

    it("reads person_only, writes it back, and refuses a key with an empty part", () => {
      const source =
        'version = 1\n[editor.language_servers.rust_analyzer]\npackage = "rust-analyzer"\nlanguages = ["rust"]\nperson_only = ["rust-analyzer.check.overrideCommand", "rust-analyzer.cargo.extraEnv"]\n';
      const config = parseConfig(source);
      expect(
        config.editor.languageServers["rust_analyzer"]?.personOnly,
      ).toEqual([
        "rust-analyzer.check.overrideCommand",
        "rust-analyzer.cargo.extraEnv",
      ]);
      const saved = configToToml(config);
      expect(parseConfig(saved).editor.languageServers).toEqual(
        config.editor.languageServers,
      );
      expect(
        parseConfig(configOntoDocument(source, config)).editor.languageServers,
      ).toEqual(config.editor.languageServers);
      // None: written as none.
      expect(
        configToToml(
          parseConfig(
            'version = 1\n[editor.language_servers.gopls]\ncommand = ["gopls"]\nlanguages = ["go"]\n',
          ),
        ),
      ).not.toContain("person_only");
      expect(
        refusalOf(
          'version = 1\n[editor.language_servers.gopls]\ncommand = ["gopls"]\nlanguages = ["go"]\nperson_only = ["gopls..env"]\n',
        ),
      ).toMatchObject({
        code: "invalid_language_server",
        path: "editor.language_servers.gopls.person_only",
      });
    });

    it("refuses every empty table a past DevHub wrote, at once, naming each to delete", () => {
      // What `configDocument` of a past DevHub wrote for every server and
      // extension, empty or not.
      const diagnostic = refusalOf(
        [
          "version = 1",
          "[editor.language_servers.gopls]",
          'command = ["gopls"]',
          'languages = ["go"]',
          "[editor.language_servers.gopls.init_options]",
          '[editor.language_servers."ts.ls"]',
          'command = ["typescript-language-server", "--stdio"]',
          'languages = ["typescript"]',
          '[editor.language_servers."ts.ls".init_options]',
          '[extensions."o/r.x"]',
          'version = "v1"',
          '[extensions."o/r.x".settings]',
          "",
        ].join("\n"),
      );
      expect(diagnostic).toMatchObject({
        code: "unknown_key",
        path: "editor.language_servers.gopls.init_options",
      });
      expect(diagnostic?.hint).toContain(
        'delete each of [editor.language_servers.gopls.init_options], [editor.language_servers."ts.ls".init_options], [extensions."o/r.x".settings] (',
      );
      // Each kind's word once; a name with a dot is one part of its path.
      expect(diagnostic?.hint).toContain('`init_options_section = "gopls"`');
      expect(diagnostic?.hint).toContain(
        "moved: an extension's settings are in",
      );
    });

    it("refuses several keys at once under the first's own code when it has one", () => {
      const diagnostic = refusalOf(
        [
          "version = 1",
          "[orchestrator]",
          'profile = "claude"',
          "[editor.language_servers.gopls]",
          'command = ["gopls"]',
          'languages = ["go"]',
          "[editor.language_servers.gopls.init_options]",
          "",
        ].join("\n"),
      );
      expect(diagnostic).toMatchObject({
        code: "retired_orchestrator_profile",
        path: "orchestrator.profile",
      });
      expect(diagnostic?.hint).toContain(
        "delete each of orchestrator.profile, [editor.language_servers.gopls.init_options] (",
      );
    });

    it("refuses a moved key of a name with a dot in it, saying where it went", () => {
      expect(
        refusalOf(
          'version = 1\n[editor.language_servers."ts.ls"]\ncommand = ["x"]\nlanguages = ["typescript"]\ninit_options = { a = 1 }\n',
        ),
      ).toMatchObject({
        code: "unknown_key",
        path: 'editor.language_servers."ts.ls".init_options',
        hint: expect.stringContaining('`init_options_section = "ts.ls"`'),
      });
      expect(
        refusalOf(
          'version = 1\n[extensions."o/r.x"]\nversion = "v1"\nsettings = { a = 1 }\n',
        ),
      ).toMatchObject({
        code: "unknown_key",
        path: 'extensions."o/r.x".settings',
        hint: expect.stringContaining("moved: an extension's settings"),
      });
    });

    it("refuses settings, which are in editor-settings.toml (decision 24)", () => {
      let error: unknown;
      try {
        parseConfig(
          'version = 1\n[editor.language_servers.gopls]\ncommand = ["gopls"]\nlanguages = ["go"]\n[editor.language_servers.gopls.settings.gopls]\nstaticcheck = true\n',
        );
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).diagnostic).toMatchObject({
        code: "unknown_key",
        path: "editor.language_servers.gopls.settings",
      });
      expect((error as ConfigError).message).toMatch(
        /moved: a server's settings are in editor-settings\.toml beside this file/u,
      );
    });

    it("reads glob root markers, root_required and disable, and writes them back", () => {
      const config = parseConfig(
        'version = 1\n[editor.language_servers.denols]\ncommand = ["deno", "lsp"]\nlanguages = ["typescript"]\nroot_markers = ["deno.json", "*.csproj", "{a,b}.sln"]\nroot_required = true\ndisable = ["semanticTokens", "inlayHint", "codeLens", "documentHighlight"]\n',
      );
      expect(config.editor.languageServers["denols"]).toMatchObject({
        rootMarkers: ["deno.json", "*.csproj", "{a,b}.sln"],
        rootRequired: true,
        disable: [
          "semanticTokens",
          "inlayHint",
          "codeLens",
          "documentHighlight",
        ],
      });
      expect(parseConfig(configToToml(config))).toEqual(config);
    });

    it("refuses a glob with a slash, root_required without markers, and an unknown or repeated feature", () => {
      const head =
        'version = 1\n[editor.language_servers.ls]\ncommand = ["x"]\nlanguages = ["a"]\n';
      expect(code(`${head}root_markers = ["src/*.csproj"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(pathOf(`${head}root_markers = ["src/*.csproj"]\n`)).toBe(
        "editor.language_servers.ls.root_markers",
      );
      // a plain marker may still name a path
      expect(code(`${head}root_markers = [".vim/"]\n`)).toBeUndefined();
      expect(code(`${head}root_required = true\n`)).toBe(
        "invalid_language_server",
      );
      expect(pathOf(`${head}root_required = true\n`)).toBe(
        "editor.language_servers.ls.root_required",
      );
      expect(code(`${head}root_required = "yes"\n`)).toBe("invalid_type");
      expect(code(`${head}disable = ["semanticToken"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(pathOf(`${head}disable = ["semanticToken"]\n`)).toBe(
        "editor.language_servers.ls.disable",
      );
      expect(code(`${head}disable = ["hover", "hover"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(code(`${head}disable = "hover"\n`)).toBe("invalid_type");
    });

    it("takes a mason-registry package, with or without a command", () => {
      const config = parseConfig(
        'version = 1\n[editor.language_servers.lua]\npackage = "lua-language-server"\nversion = "3.19.2"\nlanguages = ["lua"]\n',
      );
      expect(config.editor.languageServers["lua"]).toMatchObject({
        command: [],
        package: "lua-language-server",
        version: "3.19.2",
      });
      const head =
        'version = 1\n[editor.language_servers.ls]\nlanguages = ["a"]\n';
      expect(code(`${head}version = "1"\ncommand = ["x"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(code(`${head}package = "a b"\n`)).toBe("invalid_language_server");
      expect(code(`${head}package = 1\n`)).toBe("invalid_type");
    });

    it("says each error with its field", () => {
      const head = "version = 1\n[editor.language_servers.ls]\n";
      expect(code(`${head}languages = ["a"]\n`)).toBe("missing_required_field");
      expect(pathOf(`${head}languages = ["a"]\n`)).toBe(
        "editor.language_servers.ls.command",
      );
      expect(code(`${head}command = ["x"]\n`)).toBe("missing_required_field");
      expect(code(`${head}command = "x"\nlanguages = ["a"]\n`)).toBe(
        "invalid_type",
      );
      expect(code(`${head}command = []\nlanguages = ["a"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(code(`${head}command = [""]\nlanguages = ["a"]\n`)).toBe(
        "invalid_language_server",
      );
      expect(code(`${head}command = ["x"]\nlanguages = []\n`)).toBe(
        "invalid_language_server",
      );
      expect(
        code(`${head}command = ["x"]\nlanguages = ["a"]\nnope = 1\n`),
      ).toBe("unknown_key");
      expect(
        code(`${head}command = ["x"]\nlanguages = ["a"]\nsettings = 1\n`),
      ).toBe("unknown_key");
      expect(
        code(
          'version = 1\n[editor.language_servers."a b"]\ncommand = ["x"]\nlanguages = ["a"]\n',
        ),
      ).toBe("invalid_language_server");
    });
  });

  describe("extensions", () => {
    const text =
      'version = 1\n[extensions."statiolake/docker.devhub"]\nversion = "v1.2.0"\nenabled = false\nsecrets = { token = "docker-hub-token" }\n[extensions."statiolake/docker.devhub".hosts]\n"build-box" = ["clipboard.read"]\n"build-box/toolchain" = []\n';
    const code = (body: string) =>
      codeOf(() => parseConfig(`version = 1\n[extensions."o/r"]\n${body}\n`));

    it("has none by default", () => {
      expect(defaultConfig().extensions).toEqual({});
      expect(parseConfig(MINIMAL).extensions).toEqual({});
    });

    it("reads a valid table and writes it back", () => {
      const config = parseConfig(text);
      expect(config.extensions["statiolake/docker.devhub"]).toEqual({
        version: "v1.2.0",
        enabled: false,
        secrets: { token: "docker-hub-token" },
        hosts: { "build-box": ["clipboard.read"], "build-box/toolchain": [] },
      });
      expect(parseConfig(configToToml(config))).toEqual(config);
    });

    it("is enabled unless it says otherwise", () => {
      expect(
        parseConfig('version = 1\n[extensions."o/r"]\nversion = "v1"\n')
          .extensions["o/r"]?.enabled,
      ).toBe(true);
    });

    it("says each error", () => {
      expect(code("")).toBe("missing_required_field");
      expect(code("version = 1")).toBe("invalid_type");
      expect(code('version = ""')).toBe("invalid_extension");
      expect(code('version = "v 1"')).toBe("invalid_extension");
      expect(code('version = "v1"\nenabled = "yes"')).toBe("invalid_type");
      expect(code('version = "v1"\nnope = 1')).toBe("unknown_key");
      // Moved to the settings tree, as a server's are.
      expect(code('version = "v1"\nsettings = { interval = 1 }')).toBe(
        "unknown_key",
      );
      expect(code('version = "v1"\nsecrets = { t = 1 }')).toBe("invalid_type");
      expect(code('version = "v1"\nsecrets = { t = "Not A Name" }')).toBe(
        "invalid_extension",
      );
      expect(code('version = "v1"\n[extensions."o/r".hosts]\nh = "x"')).toBe(
        "invalid_type",
      );
      // Keys and capability names, by `parseHostGrants` (XT1).
      expect(
        code('version = "v1"\n[extensions."o/r".hosts]\nlocal = ["secrets"]'),
      ).toBe("invalid_extension");
      expect(
        code('version = "v1"\n[extensions."o/r".hosts]\nh = ["clipboard"]'),
      ).toBe("invalid_extension");
      expect(code('version = "v1"\n[extensions."o/r".hosts]\n"h/x" = []')).toBe(
        "invalid_extension",
      );
      expect(
        codeOf(() =>
          parseConfig('version = 1\n[extensions.norepo]\nversion = "v1"\n'),
        ),
      ).toBe("invalid_extension");
    });
  });

  describe("terminal.mac_option_is_meta", () => {
    it("is off unless the file says otherwise", () => {
      expect(defaultConfig().terminal.macOptionIsMeta).toBe(false);
      expect(parseConfig(MINIMAL).terminal.macOptionIsMeta).toBe(false);
    });

    it("reads, keeps and writes back true, false and left", () => {
      for (const [written, read] of [
        ["true", true],
        ["false", false],
        ['"left"', "left"],
      ] as const) {
        const config = parseConfig(
          `version = 1\n[terminal]\nmac_option_is_meta = ${written}\n`,
        );
        expect(config.terminal.macOptionIsMeta).toBe(read);
        expect(configToToml(config)).toContain(
          `mac_option_is_meta = ${written}`,
        );
        expect(parseConfig(configToToml(config)).terminal.macOptionIsMeta).toBe(
          read,
        );
      }
    });

    it("refuses anything else, naming the key", () => {
      const text = 'version = 1\n[terminal]\nmac_option_is_meta = "right"\n';
      expect(codeOf(() => parseConfig(text))).toBe(
        "invalid_mac_option_is_meta",
      );
      expect(pathOf(() => parseConfig(text))).toBe(
        "terminal.mac_option_is_meta",
      );
      expect(
        codeOf(() =>
          parseConfig("version = 1\n[terminal]\nmac_option_is_meta = 1\n"),
        ),
      ).toBe("invalid_type");
      expect(
        codeOf(() => parseConfig("version = 1\n[terminal]\noption = true\n")),
      ).toBe("unknown_key");
    });
  });

  describe("[voice]", () => {
    it("is off, with small, unless the file says otherwise", () => {
      expect(defaultConfig().voice).toEqual({ enabled: false, model: "small" });
      expect(parseConfig(MINIMAL).voice).toEqual({
        enabled: false,
        model: "small",
      });
    });

    it("reads, keeps and writes back whether it is on and the model", () => {
      const config = parseConfig(
        'version = 1\n[voice]\nenabled = true\nmodel = "large-v3-turbo"\n',
      );
      expect(config.voice).toEqual({ enabled: true, model: "large-v3-turbo" });
      const written = configToToml(config);
      expect(written).toContain("enabled = true");
      expect(written).toContain('model = "large-v3-turbo"');
      expect(parseConfig(written).voice).toEqual(config.voice);
    });

    it("[web] is off on the loopback by default, and round-trips", () => {
      expect(parseConfig("version = 1\n").web).toEqual({
        enabled: false,
        host: "127.0.0.1",
        port: 8787,
      });
      const config = parseConfig(
        'version = 1\n[web]\nenabled = true\nhost = "100.64.0.1"\nport = 9000\n',
      );
      expect(config.web).toEqual({
        enabled: true,
        host: "100.64.0.1",
        port: 9000,
      });
      expect(parseConfig(configToToml(config)).web).toEqual(config.web);
    });

    it("[web] refuses a port out of range and an unknown key", () => {
      const text = "version = 1\n[web]\nport = 70000\n";
      expect(pathOf(() => parseConfig(text))).toBe("web.port");
      expect(
        codeOf(() => parseConfig('version = 1\n[web]\ntoken = "x"\n')),
      ).toBe("unknown_key");
    });

    it("refuses a model DevHub does not know, and an unknown key", () => {
      const text = 'version = 1\n[voice]\nmodel = "tiny"\n';
      expect(codeOf(() => parseConfig(text))).toBe("invalid_voice_model");
      expect(pathOf(() => parseConfig(text))).toBe("voice.model");
      expect(
        codeOf(() => parseConfig("version = 1\n[voice]\nenabled = 1\n")),
      ).toBe("invalid_type");
      expect(
        codeOf(() => parseConfig("version = 1\n[voice]\nauto = true\n")),
      ).toBe("unknown_key");
    });
  });

  it("scrolls an Agent pane three lines a notch until told otherwise", () => {
    // One at a time is what xterm.js gives on its own, and it is far heavier
    // than every other terminal on the machine.
    expect(defaultConfig().appearance.terminalScrollSensitivity).toBe(3);
    const parsed = parseConfig(
      "version = 1\n[appearance]\nterminal_scroll_sensitivity = 5.5\n",
    );
    expect(parsed.appearance.terminalScrollSensitivity).toBe(5.5);
    expect(configOntoDocument("version = 1\n", parsed)).toContain(
      "terminal_scroll_sensitivity = 5.5",
    );
    for (const value of ["0", "-2", "1000"]) {
      expect(
        codeOf(() =>
          parseConfig(
            `version = 1\n[appearance]\nterminal_scroll_sensitivity = ${value}\n`,
          ),
        ),
      ).toBe("invalid_appearance");
    }
  });

  it("carries the three appearances, and defaults to following the OS", () => {
    expect(defaultConfig().appearance.mode).toBe("auto");
    for (const mode of ["auto", "light", "dark"]) {
      const parsed = parseConfig(
        `version = 1\n[appearance]\nmode = "${mode}"\n`,
      );
      expect(parsed.appearance.mode).toBe(mode);
      // A save has to state it, or choosing Light would last until the next one.
      expect(configOntoDocument("version = 1\n", parsed)).toContain(
        `mode = "${mode}"`,
      );
    }
  });

  it("keeps the retired colour scheme retired, now that a mode exists", () => {
    // The two are not the same setting: `color_scheme` asked what colour DevHub
    // should paint itself, which the workbench theme answers, and `mode` asks
    // which appearance the process runs in. An old file must not have its dead
    // key quietly revived as the new one.
    const text = 'version = 1\n[appearance]\ncolor_scheme = "dark"\n';
    // The refusal points at the setting that replaced it, so the person is
    // not left to guess which of the two DevHub meant.
    expect(refusalOf(text)?.hint).toContain("appearance.mode");
  });

  it("takes any font family CSS would take", () => {
    // The four spellings a person actually types: a bare name, a name with a
    // space, a fallback list, and a quoted name. None of them is DevHub's
    // business to second-guess — CSS resolves the name, and falls back when it
    // cannot.
    for (const family of [
      "Menlo",
      "SF Mono",
      "JetBrains Mono, Menlo, monospace",
      '"Fira Code"',
      "ui-monospace",
    ]) {
      expect(isValidFontFamily(family)).toBe(true);
      const document = `version = 1\n[appearance]\nterminal_font_family = ${JSON.stringify(family)}\n`;
      expect(parseConfig(document).appearance.terminalFontFamily).toBe(family);
    }
  });

  it("names the font family itself when it is the value that is wrong", () => {
    // Not "appearance": the diagnostic is what the Settings window turns into
    // a sentence, so it has to carry which key was refused.
    expect(codeOf(() => parseConfig(EMPTY_FONT))).toBe("invalid_font_family");
    expect(pathOf(() => parseConfig(EMPTY_FONT))).toBe(
      "appearance.terminal_font_family",
    );
    expect(isValidFontFamily("")).toBe(false);
    expect(isValidFontFamily("   ")).toBe(false);
    expect(isValidFontFamily("Men\u0000lo")).toBe(false);
    expect(isValidFontFamily("M".repeat(MAX_FONT_FAMILY_LENGTH + 1))).toBe(
      false,
    );
    expect(isValidFontFamily("M".repeat(MAX_FONT_FAMILY_LENGTH))).toBe(true);
  });

  it("rejects a duplicate identity in either array", () => {
    const sources = [
      "version = 1",
      "[[workspace_sources]]",
      'type = "command"',
      'id = "one"',
      'command = ["a"]',
      "[[workspace_sources]]",
      'type = "command"',
      'id = "one"',
      'command = ["b"]',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(sources))).toBe("duplicate_identity");
  });

  it("rejects a filesystem source that mixes directory and git kinds", () => {
    const source = [
      "version = 1",
      "[[workspace_sources]]",
      'type = "filesystem"',
      'id = "mixed"',
      'path = "~/dev"',
      'kinds = ["directory", "git_repository"]',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(source))).toBe("invalid_workspace_kind");
  });

  it("rejects an environment key that is not an environment name", () => {
    const profile = [
      "version = 1",
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      'kind = "codex"',
      "[agent_profiles.env]",
      '"not a name" = "x"',
      "",
    ].join("\n");
    expect(codeOf(() => parseConfig(profile))).toBe("invalid_environment_key");
  });

  describe("a profile's secrets", () => {
    const profile = (...lines: string[]) =>
      [
        "version = 1",
        "[[agent_profiles]]",
        'id = "cursor"',
        'display_name = "Cursor"',
        'kind = "cursor"',
        ...lines,
        "",
      ].join("\n");

    it("are each variable's name in the secret store, and come back as written", () => {
      const config = parseConfig(
        profile(
          'secrets = { CURSOR_API_KEY = "cursor-api-key" }',
          'env = { CURSOR_MODE = "x" }',
        ),
      );
      const [cursor] = config.agentProfiles;
      expect(cursor?.secrets).toEqual({ CURSOR_API_KEY: "cursor-api-key" });
      expect(parseConfig(configToToml(config))).toEqual(config);
      // None: not written, so a profile without stays as it was.
      const none = parseConfig(profile());
      expect(none.agentProfiles[0]).not.toHaveProperty("secrets");
      expect(configToToml(none)).not.toContain("secrets");
    });

    it("refuse a name the store would not hold, and a variable that is in env too", () => {
      expect(
        codeOf(() =>
          parseConfig(profile('secrets = { CURSOR_API_KEY = "Not A Name" }')),
        ),
      ).toBe("invalid_profile_secret");
      expect(
        codeOf(() =>
          parseConfig(
            profile(
              'secrets = { CURSOR_CREDENTIAL = "cursor-api-key" }',
              'env = { CURSOR_CREDENTIAL = "x" }',
            ),
          ),
        ),
      ).toBe("invalid_profile_secret");
      expect(
        codeOf(() =>
          parseConfig(profile('secrets = { "not a name" = "cursor-api-key" }')),
        ),
      ).toBe("invalid_environment_key");
      expect(
        codeOf(() => parseConfig(profile("secrets = { CURSOR_API_KEY = 1 }"))),
      ).toBe("invalid_type");
    });

    it.each([
      "CURSOR_API_KEY",
      "GH_TOKEN",
      "token",
      "MY_SECRET",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_ACCESS_KEY",
      "DB_PASSWORD",
      "PRIVATE_KEY",
      "OPENAI_KEY",
      "OPENAI_APIKEY",
      "PRIMARY_KEY",
      "ROUTING_KEY",
      "AWS_BEARER_TOKEN_BEDROCK",
      "GITHUB_PAT",
      "AZURE_CREDENTIALS",
      "DB_CREDENTIAL",
    ])(
      "load a profile with a key under %s in plain env, and refuse to write one",
      (name) => {
        const config = parseConfig(profile(`env = { ${name} = "sk-x" }`));
        // Loaded: the rest of the file works; the profile is refused at its
        // start (`plaintextSecretsProblem`).
        expect(config.agentProfiles[0]?.env).toEqual({ [name]: "sk-x" });
        expect(codeOf(() => configToToml(config))).toBe("plaintext_secret");
      },
    );

    it.each(["--api-key", "--token"])(
      "load a profile that gives a key as %s, and refuse to write one",
      (flag) => {
        const config = parseConfig(profile(`args = ["${flag}=sk-x"]`));
        expect(config.agentProfiles[0]?.args).toEqual([`${flag}=sk-x`]);
        expect(codeOf(() => configToToml(config))).toBe("plaintext_secret");
        const apart = parseConfig(profile(`args = ["${flag}", "sk-x"]`));
        expect(codeOf(() => configToToml(apart))).toBe("plaintext_secret");
      },
    );

    it("write an empty value under a key's name: it takes away an inherited one", () => {
      const config = parseConfig(profile('env = { OPENAI_API_KEY = "" }'));
      expect(parseConfig(configToToml(config)).agentProfiles[0]?.env).toEqual({
        OPENAI_API_KEY: "",
      });
    });

    it.each([
      "TOKENIZERS_PARALLELISM",
      "SECRETS_DIR",
      "API_KEY_FILE",
      "PAD_TOKEN",
      "EOS_TOKEN",
      "MAX_TOKEN",
      "NEXT_TOKEN",
      "PAGE_TOKEN",
      "SORT_KEY",
      "PUBLIC_KEY",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "CACHE_KEY",
      "PARTITION_KEY",
      "IDEMPOTENCY_KEY",
      "NO_SECRET",
      "MAX_TOKENS",
      "KEYBOARD",
    ])("write %s in env: it is not named like a key", (name) => {
      const config = parseConfig(profile(`env = { ${name} = "x" }`));
      expect(parseConfig(configToToml(config)).agentProfiles[0]?.env).toEqual({
        [name]: "x",
      });
    });
  });
});

describe("round trip", () => {
  it("re-parses to the same config", () => {
    const config = defaultConfig();
    expect(parseConfig(configToToml(config))).toEqual(config);
  });

  it("empties a collection and fills it again, re-parsing each time", () => {
    // Sources of its own rather than the defaults': the subject is the round
    // trip through an emptied collection, and the default list is empty on
    // purpose, so borrowing it would leave nothing to empty.
    const full = configToToml({
      ...defaultConfig(),
      workspaceSources: [
        {
          type: "filesystem",
          id: "dev",
          path: "~/dev",
          min_depth: 1,
          max_depth: 2,
          kinds: ["git_repository"],
          include_hidden: false,
          exclude_names: [],
        },
        {
          type: "date",
          id: "daily",
          path: "~/daily/YYYY/MMDD",
          create_if_missing: true,
        },
      ],
    });
    const config = parseConfig(full);
    expect(config.workspaceSources.length).toBeGreaterThan(0);

    const emptied = configOntoDocument(full, {
      ...config,
      workspaceSources: [],
    });
    expect(emptied).not.toContain("[[workspace_sources]]");
    expect(parseConfig(emptied).workspaceSources).toEqual([]);
    // Emptying one collection leaves the other alone.
    expect(parseConfig(emptied).agentProfiles).toEqual(config.agentProfiles);

    const refilled = configOntoDocument(emptied, {
      ...parseConfig(emptied),
      workspaceSources: config.workspaceSources,
    });
    expect(parseConfig(refilled)).toEqual(config);
  });

  /**
   * The one place `kind` and `command` are not interchangeable.
   *
   * Codex and Claude are run by a program with the kind's own name, so the
   * defaulting rule reads as "the command is the kind" and nothing notices.
   * Cursor breaks that: `cursor-agent` is the Agent, and `cursor` is the
   * editor's launcher, which exists and starts successfully. Getting this
   * wrong would not raise "command not found" — it would open an editor in a
   * pane DevHub was watching for an Agent's screen.
   */
  it("defaults a cursor profile to cursor-agent, not cursor", () => {
    const source = [
      "version = 1",
      "",
      "[[agent_profiles]]",
      'id = "cursor"',
      'display_name = "Cursor"',
      'kind = "cursor"',
      "args = []",
      "",
      "[agent_profiles.env]",
      "",
    ].join("\n");
    const parsed = parseConfig(source);
    expect(parsed.agentProfiles[0]?.kind).toBe("cursor");
    expect(parsed.agentProfiles[0]?.command).toBe("cursor-agent");
  });

  /** A command written down wins over the kind's default, as for any kind. */
  it("lets a cursor profile name its own command", () => {
    const source = [
      "version = 1",
      "",
      "[[agent_profiles]]",
      'id = "cursor"',
      'display_name = "Cursor"',
      'kind = "cursor"',
      'command = "/opt/example/cursor-agent"',
      "args = []",
      "",
      "[agent_profiles.env]",
      "",
    ].join("\n");
    expect(parseConfig(source).agentProfiles[0]?.command).toBe(
      "/opt/example/cursor-agent",
    );
  });

  /**
   * The user's existing config says `kind = "custom"` for Cursor. Adding the
   * `cursor` kind must not make that file stop parsing: `custom` stays a real
   * member, and a profile that names a command keeps working untouched.
   */
  it("still accepts a cursor profile left on the custom kind", () => {
    const source = [
      "version = 1",
      "",
      "[[agent_profiles]]",
      'id = "cursor"',
      'display_name = "Cursor"',
      'kind = "custom"',
      'command = "cursor-agent"',
      "args = []",
      "",
      "[agent_profiles.env]",
      "",
    ].join("\n");
    const parsed = parseConfig(source);
    expect(parsed.agentProfiles[0]?.kind).toBe("custom");
    expect(parsed.agentProfiles[0]?.command).toBe("cursor-agent");
  });

  describe("a profile's presentation", () => {
    const profile = (kind: string, presentation?: string) =>
      [
        "version = 1",
        "",
        "[[agent_profiles]]",
        'id = "agent"',
        'display_name = "Agent"',
        `kind = "${kind}"`,
        ...(kind === "custom" ? ['command = "my-agent"'] : []),
        ...(presentation === undefined
          ? []
          : [`presentation = "${presentation}"`]),
        "",
        "[agent_profiles.env]",
        "",
      ].join("\n");

    const current = (source: string) =>
      source.replace("version = 1", "version = 3");
    const effective = (source: string) => {
      const config = parseConfig(source);
      return profilePresentation(config.agentProfiles[0]!, config.agents);
    };

    it("follows the app-wide default when the file does not say", () => {
      expect(
        parseConfig(current(profile("claude"))).agentProfiles[0]?.presentation,
      ).toBeUndefined();
      expect(effective(current(profile("claude")))).toBe("tui");
      const gui = current(profile("claude")).replace(
        "version = 3",
        'version = 3\n[agents]\ndefault_presentation = "gui"',
      );
      expect(effective(gui)).toBe("gui");
    });

    it("is a terminal for a kind without a GUI even when the default is GUI", () => {
      const source = current(profile("custom")).replace(
        "version = 3",
        'version = 3\n[agents]\ndefault_presentation = "gui"',
      );
      expect(effective(source)).toBe("tui");
    });

    it("overrides the app-wide default when the profile says", () => {
      const source = current(profile("codex", "tui")).replace(
        "version = 3",
        'version = 3\n[agents]\ndefault_presentation = "gui"',
      );
      expect(effective(source)).toBe("tui");
    });

    it("refuses an app-wide default that is neither, naming the key", () => {
      const source =
        'version = 3\n[agents]\ndefault_presentation = "sideways"\n';
      expect(codeOf(() => parseConfig(source))).toBe("invalid_profile");
      expect(pathOf(() => parseConfig(source))).toBe(
        "agents.default_presentation",
      );
    });

    it("takes the `tui` every older file wrote for the default it was, once", () => {
      // Before version 3 every save wrote `presentation = "tui"` on every
      // profile; read as an override it would pin them all to a terminal.
      const old = profile("claude", "tui").replace(
        "version = 1",
        'version = 2\n[agents]\ndefault_presentation = "gui"',
      );
      expect(parseConfig(old).agentProfiles[0]?.presentation).toBeUndefined();
      expect(effective(old)).toBe("gui");
      // A GUI somebody chose is theirs.
      expect(
        parseConfig(profile("claude", "gui")).agentProfiles[0]?.presentation,
      ).toBe("gui");
      // And the written file is the current version, so it happens once.
      const saved = configOntoDocument(old, parseConfig(old));
      expect(saved).toContain(`version = ${String(CONFIG_SCHEMA_VERSION)}`);
      expect(saved).not.toContain('presentation = "tui"');
    });

    it("writes the app-wide default, and no presentation for a profile that follows it", () => {
      const source = current(profile("codex"));
      const config = parseConfig(source);
      const saved = configOntoDocument(source, {
        ...config,
        agents: { ...config.agents, default_presentation: "gui" },
      });
      expect(saved).toContain('default_presentation = "gui"');
      expect(saved).not.toMatch(/^presentation = /m);
      expect(effective(saved)).toBe("gui");
    });

    it("is GUI when a Claude or Codex profile asks for it", () => {
      expect(
        parseConfig(profile("claude", "gui")).agentProfiles[0]?.presentation,
      ).toBe("gui");
      expect(
        parseConfig(profile("codex", "gui")).agentProfiles[0]?.presentation,
      ).toBe("gui");
    });

    it.each(["custom"])(
      "refuses GUI on a %s profile, naming the key",
      (kind) => {
        const source = profile(kind, "gui");
        expect(codeOf(() => parseConfig(source))).toBe("invalid_profile");
        expect(pathOf(() => parseConfig(source))).toBe(
          "agent_profiles[0].presentation",
        );
      },
    );

    it("refuses a presentation that is neither", () => {
      const source = profile("claude", "sideways");
      expect(codeOf(() => parseConfig(source))).toBe("invalid_profile");
      expect(pathOf(() => parseConfig(source))).toBe(
        "agent_profiles[0].presentation",
      );
    });

    it("refuses one that is not a string", () => {
      const source = profile("claude").replace(
        'kind = "claude"',
        'kind = "claude"\npresentation = true',
      );
      expect(codeOf(() => parseConfig(source))).toBe("invalid_type");
      expect(pathOf(() => parseConfig(source))).toBe(
        "agent_profiles[0].presentation",
      );
    });

    it("is written back, and read back the same", () => {
      const source = profile("codex");
      const config = parseConfig(source);
      const saved = configOntoDocument(source, {
        ...config,
        agentProfiles: config.agentProfiles.map((one) => ({
          ...one,
          presentation: "gui" as const,
        })),
      });
      expect(saved).toContain('presentation = "gui"');
      expect(parseConfig(saved).agentProfiles[0]?.presentation).toBe("gui");
    });

    it("is not written as GUI for a kind that has none", () => {
      const source = profile("custom");
      const config = parseConfig(source);
      expect(
        codeOf(() =>
          configOntoDocument(source, {
            ...config,
            agentProfiles: config.agentProfiles.map((one) => ({
              ...one,
              presentation: "gui" as const,
            })),
          }),
        ),
      ).toBe("invalid_profile");
    });
  });

  it("switches a profile to a custom runtime and still re-parses", () => {
    // A profile block written with its `env` as a sub-table heading, which is
    // how the shipped defaults are saved.
    const source = [
      "version = 1",
      "",
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      'kind = "codex"',
      "args = []",
      "",
      "[agent_profiles.env]",
      "",
      "[[agent_profiles]]",
      'id = "claude"',
      'display_name = "Claude"',
      'kind = "claude"',
      "args = []",
      "",
      "[agent_profiles.env]",
      "",
    ].join("\n");
    const config = parseConfig(source);
    const saved = configOntoDocument(source, {
      ...config,
      agentProfiles: config.agentProfiles.map((profile) =>
        profile.id === "claude"
          ? { ...profile, kind: "custom" as const, command: "my-agent" }
          : profile,
      ),
    });
    const reparsed = parseConfig(saved);
    expect(reparsed.agentProfiles.map((profile) => profile.kind)).toEqual([
      "codex",
      "custom",
    ]);
    expect(reparsed.agentProfiles[1].command).toBe("my-agent");
  });

  /**
   * A hand-written file spells a profile without `[agent_profiles.env]` — it
   * has no variables, so why write the heading? A save gives every profile an
   * `env` table, and that table has to land inside the block it belongs to,
   * spelled the way TOML spells "this element's": `[agent_profiles.env]`
   * directly under its own `[[agent_profiles]]`. It used to be written at the
   * end of the file as `[agent_profiles.0.env]`, which is a key named `0`, and
   * the next read refused the whole file.
   */
  it("saves every field of hand-written profiles that have no env table", () => {
    const source = [
      "version = 1",
      "",
      "# mine",
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      'kind = "codex"',
      "",
      "[[agent_profiles]]",
      'id = "claude"',
      'display_name = "Claude"',
      'kind = "claude"',
      "",
      "[scratch]",
      'daily = "~/work/YYYYMMDD"',
      "",
    ].join("\n");
    const config = parseConfig(source);
    const edited: ConfiguredAgentProfile[] = [
      {
        id: "codex",
        display_name: "Codex, edited",
        kind: "claude" as const,
        command: "/opt/example/claude",
        args: ["--verbose", "--model", "example"],
        env: { EXAMPLE_VALUE: "dummy", OTHER: "2" },
        presentation: "gui" as const,
      },
      {
        id: "claude",
        display_name: "Claude",
        kind: "custom" as const,
        command: "my-agent",
        args: [],
        env: { ONLY_THE_SECOND: "yes" },
        presentation: "tui" as const,
      },
    ];
    const saved = configOntoDocument(source, {
      ...config,
      agentProfiles: edited,
    });
    expect(saved).not.toMatch(/agent_profiles\.\d/u);
    const reparsed = parseConfig(saved);
    expect(reparsed.agentProfiles).toEqual(edited);
    expect(reparsed.scratch.daily).toBe("~/work/YYYYMMDD");
    expect(saved).toContain("# mine");
    // Saving what was just read changes nothing.
    expect(configOntoDocument(saved, reparsed)).toBe(saved);
  });

  it("saves a document it did not change back byte for byte", () => {
    const full = configToToml(defaultConfig());
    expect(configOntoDocument(full, parseConfig(full))).toBe(full);
  });

  it("empties every collection at once and still re-parses", () => {
    const full = configToToml(defaultConfig());
    const emptied = configOntoDocument(full, {
      ...parseConfig(full),
      workspaceSources: [],
      agentProfiles: [],
    });
    const reparsed = parseConfig(emptied);
    expect(reparsed.workspaceSources).toEqual([]);
    expect(reparsed.agentProfiles).toEqual([]);
  });

  /**
   * The save is a projection of the model, not an accretion onto the file.
   *
   * An action lives under a heading named after its id, and a heading is not a
   * key-value pair — so a heading nobody claims used to be left exactly where
   * it was while the model's version was written beside it. Renaming an id
   * produced two actions out of one, and the extra one came back on the next
   * read as an entry nobody had ever written.
   */
  it("removes the table of an action that is no longer in the model", () => {
    const source = [
      "version = 1",
      "",
      "# why this one exists",
      "[agent_actions.issue.mine]",
      'display_name = "Mine"',
      'template = "do it"',
      "confirm_before_send = true",
      "enabled = true",
      "order = 1",
      "",
    ].join("\n");
    const config = parseConfig(source);
    const written = configOntoDocument(source, {
      ...config,
      agentActions: config.agentActions.map((action) =>
        action.id === "mine" ? { ...action, id: "renamed" } : action,
      ),
    });
    expect(
      parseConfig(written).agentActions.map((action) => action.id),
    ).toEqual(
      config.agentActions.map((action) =>
        action.id === "mine" ? "renamed" : action.id,
      ),
    );
    expect(written).not.toContain("[agent_actions.issue.mine]");
    // The comment was about that table and goes with it, the way a removed
    // key's trailing comment does.
    expect(written).not.toContain("# why this one exists");
  });

  it("keeps the rest of the file when a stale action's table goes", () => {
    const source = [
      "# my configuration",
      "version = 1",
      "",
      "[appearance]",
      "# I like it large",
      "terminal_font_size = 19",
      "",
      "[agent_actions.issue.gone]",
      'display_name = "Gone"',
      'template = "x"',
      "confirm_before_send = true",
      "enabled = true",
      "order = 9",
      "",
    ].join("\n");
    const config = parseConfig(source);
    const written = configOntoDocument(source, {
      ...config,
      agentActions: config.agentActions.filter(
        (action) => action.id !== "gone",
      ),
    });
    expect(written).toContain("# my configuration");
    expect(written).toContain("# I like it large");
    expect(written).toContain("terminal_font_size = 19");
    expect(written).not.toContain("[agent_actions.issue.gone]");
    expect(parseConfig(written).appearance.terminalFontSize).toBe(19);
  });

  /**
   * Ids DevHub generates are UUIDs now, but an id is opaque either way: a file
   * that spells one as a slug somebody typed is a file that keeps spelling it
   * that way, because nothing reads meaning out of it any more.
   */
  it("round trips a file whose action ids are hand-written slugs", () => {
    const source = [
      "version = 1",
      "",
      "[agent_actions.issue.implement]",
      'display_name = "Work on it"',
      'template = "implement {{ISSUE_URL}}"',
      "confirm_before_send = true",
      "enabled = true",
      "order = 0",
      "",
      "[agent_actions.issue.review]",
      'display_name = "Review it"',
      'template = "review {{ISSUE_URL}}"',
      "confirm_before_send = true",
      "enabled = true",
      "order = 1",
      "",
    ].join("\n");
    const config = parseConfig(source);
    const written = configOntoDocument(source, config);
    expect(parseConfig(written).agentActions).toEqual(config.agentActions);
    expect(written).toContain("[agent_actions.issue.implement]");
    expect(written).toContain("[agent_actions.issue.review]");
  });
});

describe("store", () => {
  let directory: string;
  let path: string;
  let paths: ConfigPaths;

  beforeEach(() => {
    directory = makeScratchDir("config");
    path = join(directory, "settings.toml");
    paths = { file: path };
  });

  afterEach(() => {
    removeScratchDir(directory);
  });

  it("writes the defaults when there is no file yet", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    expect(loaded.config).toEqual(defaultConfig());
    expect(parseConfig(await readFile(path, "utf8"))).toEqual(defaultConfig());
  });

  it("reports an unchanged file without re-adopting it", async () => {
    const store = new ConfigStore(paths);
    await store.load();
    const outcome = await store.reload();
    expect(outcome.kind).toBe("unchanged");
  });

  it("adopts an external edit and reports it applied", async () => {
    const store = new ConfigStore(paths);
    await store.load();
    await writeFile(
      path,
      "version = 1\n[appearance]\nterminal_font_size = 15\n",
    );
    const outcome = await store.reload();
    expect(outcome.kind).toBe("applied");
    if (outcome.kind !== "applied") return;
    expect(outcome.loaded.config.appearance.terminalFontSize).toBe(15);
  });

  describe("a key the file gives as plain text, through the Settings window", () => {
    const FILE = [
      "version = 1",
      "[orchestrator]",
      'env = { GH_TOKEN = "ghp-orchestrator" }',
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      'kind = "codex"',
      'args = ["--api-key", "sk-arg", "-m", "o3"]',
      'env = { OPENAI_API_KEY = "sk-env" }',
      "",
    ].join("\n");
    const VALUES = ["ghp-orchestrator", "sk-arg", "sk-env"];

    async function loadedMasked() {
      await writeFile(path, FILE);
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const shown = maskConfig(loaded.config);
      for (const value of VALUES)
        expect(JSON.stringify(shown)).not.toContain(value);
      return { store, loaded, shown };
    }

    it("is kept as written when the page sends its mark back", async () => {
      const { store, loaded, shown } = await loadedMasked();
      const saved = await store.save(loaded.revision, {
        ...shown,
        appearance: { ...shown.appearance, terminalFontSize: 15 },
      });
      expect(saved.config.appearance.terminalFontSize).toBe(15);
      expect(saved.config.agentProfiles[0]?.env).toEqual({
        OPENAI_API_KEY: "sk-env",
      });
      expect(saved.config.agentProfiles[0]?.args).toEqual([
        "--api-key",
        "sk-arg",
        "-m",
        "o3",
      ]);
      expect(saved.config.orchestrator.env).toEqual({
        GH_TOKEN: "ghp-orchestrator",
      });
      const text = await readFile(path, "utf8");
      expect(text).not.toContain(PLAINTEXT_KEPT);
      for (const value of VALUES) expect(text).toContain(value);
    });

    it("is refused when the page puts a value in place of the mark, in env, in args or in the orchestrator's env", async () => {
      const { store, loaded, shown } = await loadedMasked();
      const profile = shown.agentProfiles[0]!;
      const attempts: Config[] = [
        {
          ...shown,
          agentProfiles: [
            { ...profile, env: { OPENAI_API_KEY: "sk-typed-in" } },
          ],
        },
        {
          ...shown,
          agentProfiles: [
            { ...profile, args: ["--api-key", "sk-typed-in", "-m", "o3"] },
          ],
        },
        {
          ...shown,
          orchestrator: { ...shown.orchestrator, env: { GH_TOKEN: "ghp-new" } },
        },
        {
          ...shown,
          orchestrator: {
            ...shown.orchestrator,
            env: { GH_TOKEN: PLAINTEXT_KEPT, OTHER_TOKEN: "x" },
          },
        },
      ];
      for (const changed of attempts)
        await expect(
          store.save(loaded.revision, changed),
        ).rejects.toMatchObject({ code: "plaintext_secret" });
    });

    it("is refused when the mark has no key of the file to come back to, under any name", async () => {
      const { store, loaded, shown } = await loadedMasked();
      const profile = shown.agentProfiles[0]!;
      const attempts: Config[] = [
        // Renamed: the file has no OPENAI_KEY.
        {
          ...shown,
          agentProfiles: [{ ...profile, env: { OPENAI_KEY: PLAINTEXT_KEPT } }],
        },
        // Under a name that is no key's: never written down.
        {
          ...shown,
          agentProfiles: [{ ...profile, env: { NOTE: PLAINTEXT_KEPT } }],
        },
        // Another profile: the file has no key of its.
        {
          ...shown,
          agentProfiles: [{ ...profile, id: "codex-2" }],
        },
        // The flag moved to one the file does not give.
        {
          ...shown,
          agentProfiles: [
            { ...profile, args: ["--token", PLAINTEXT_KEPT, "-m", "o3"] },
          ],
        },
      ];
      for (const changed of attempts)
        await expect(
          store.save(loaded.revision, changed),
        ).rejects.toMatchObject({ code: "plaintext_secret" });
      expect(await readFile(path, "utf8")).toBe(FILE);
    });

    it("is refused when an argument keeps its flag and changes its value", async () => {
      const { store, loaded } = await loadedMasked();
      const profile = loaded.config.agentProfiles[0]!;
      await expect(
        store.save(loaded.revision, {
          ...loaded.config,
          agentProfiles: [
            { ...profile, args: ["--api-key=sk-other", "-m", "o3"] },
          ],
        }),
      ).rejects.toMatchObject({ code: "plaintext_secret" });
      // The same flag and value, spelt joined: the same key, kept.
      const saved = await store.save(loaded.revision, {
        ...loaded.config,
        agentProfiles: [{ ...profile, args: ["--api-key=sk-arg", "-m", "o3"] }],
      });
      expect(saved.config.agentProfiles[0]?.args[0]).toBe("--api-key=sk-arg");
    });
  });

  describe("a profile under the orchestrator's own id", () => {
    const MINE = [
      "version = 1",
      "[[agent_profiles]]",
      `id = "${ORCHESTRATOR_LAUNCH_ID}"`,
      'display_name = "Mine"',
      'kind = "codex"',
      "",
    ].join("\n");

    it("is refused when a save would add it", async () => {
      await writeFile(path, "version = 1\n");
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const [made] = parseConfig(MINE).agentProfiles;
      await expect(
        store.save(loaded.revision, {
          ...loaded.config,
          agentProfiles: [made!],
        }),
      ).rejects.toMatchObject({
        code: "reserved_profile_id",
        diagnostic: { path: "agent_profiles[0].id" },
      });
      expect(await readFile(path, "utf8")).toBe("version = 1\n");
    });

    it("the file already has does not stop a save of anything else, nor its rename", async () => {
      await writeFile(path, MINE);
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const saved = await store.save(loaded.revision, {
        ...loaded.config,
        appearance: { ...loaded.config.appearance, terminalFontSize: 15 },
      });
      expect(saved.config.appearance.terminalFontSize).toBe(15);
      expect(saved.config.agentProfiles[0]?.id).toBe(ORCHESTRATOR_LAUNCH_ID);
      const renamed = await store.save(saved.revision, {
        ...saved.config,
        agentProfiles: [{ ...saved.config.agentProfiles[0]!, id: "mine" }],
      });
      expect(renamed.config.agentProfiles[0]?.id).toBe("mine");
    });
  });

  describe("the mark, between profiles and within one", () => {
    const TWO = [
      "version = 1",
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      'kind = "codex"',
      'args = ["--token", "tk-1", "-x", "--token=tk-2"]',
      'env = { OPENAI_API_KEY = "sk-codex" }',
      "[[agent_profiles]]",
      'id = "codex-2"',
      'display_name = "Codex two"',
      'kind = "codex"',
      'env = { OPENAI_API_KEY = "sk-codex-2", OPENAI_BASE_URL = "https://b.test" }',
      "[[agent_profiles]]",
      'id = "plain"',
      'display_name = "Plain"',
      'kind = "codex"',
      "",
    ].join("\n");

    async function shownTwo() {
      await writeFile(path, TWO);
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      return { store, loaded, shown: maskConfig(loaded.config) };
    }

    it("is refused copied to a profile of the file that has no key under that name", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agentProfiles;
      await expect(
        store.save(loaded.revision, {
          ...shown,
          agentProfiles: [
            codex!,
            two!,
            { ...plain!, env: { OPENAI_API_KEY: PLAINTEXT_KEPT } },
          ],
        }),
      ).rejects.toMatchObject({
        code: "plaintext_secret",
        diagnostic: { path: "agent_profiles[2].env.OPENAI_API_KEY" },
      });
      expect(await readFile(path, "utf8")).toBe(TWO);
    });

    it("comes back as the file's value of the id it is under: ids swapped move no key between them", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agentProfiles;
      const saved = await store.save(loaded.revision, {
        ...shown,
        agentProfiles: [
          { ...two!, id: "codex", args: [] },
          { ...codex!, id: "codex-2", args: [] },
          plain!,
        ],
      });
      const byId = new Map(
        saved.config.agentProfiles.map((profile) => [profile.id, profile.env]),
      );
      expect(byId.get("codex")?.["OPENAI_API_KEY"]).toBe("sk-codex");
      expect(byId.get("codex-2")?.["OPENAI_API_KEY"]).toBe("sk-codex-2");
    });

    it("of a flag given twice comes back in the file's order, wherever the other arguments go", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agentProfiles;
      expect(codex!.args).toEqual([
        "--token",
        PLAINTEXT_KEPT,
        "-x",
        `--token=${PLAINTEXT_KEPT}`,
      ]);
      const saved = await store.save(loaded.revision, {
        ...shown,
        agentProfiles: [
          {
            ...codex!,
            args: [
              "-x",
              "--token",
              PLAINTEXT_KEPT,
              `--token=${PLAINTEXT_KEPT}`,
            ],
          },
          two!,
          plain!,
        ],
      });
      expect(saved.config.agentProfiles[0]?.args).toEqual([
        "-x",
        "--token",
        "tk-1",
        "--token=tk-2",
      ]);
    });

    it("is the mark only whole: a value with its words inside, under no key's name, is a value", async () => {
      const { store, loaded, shown } = await shownTwo();
      const [codex, two, plain] = shown.agentProfiles;
      const saved = await store.save(loaded.revision, {
        ...shown,
        agentProfiles: [
          codex!,
          two!,
          { ...plain!, env: { NOTE: `see ${PLAINTEXT_KEPT} below` } },
        ],
      });
      expect(saved.config.agentProfiles[2]?.env).toEqual({
        NOTE: `see ${PLAINTEXT_KEPT} below`,
      });
    });

    it("given by the file itself as a value is said as that, and nothing is saved until the file says otherwise", async () => {
      const file = [
        "version = 1",
        "[[agent_profiles]]",
        'id = "codex"',
        'display_name = "Codex"',
        'kind = "codex"',
        `env = { NOTE = "${PLAINTEXT_KEPT}" }`,
        "",
      ].join("\n");
      await writeFile(path, file);
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const shown = maskConfig(loaded.config);
      await expect(
        store.save(loaded.revision, {
          ...shown,
          appearance: { ...shown.appearance, terminalFontSize: 15 },
        }),
      ).rejects.toMatchObject({
        code: "plaintext_mark_in_file",
        diagnostic: { path: "agent_profiles[0].env.NOTE" },
      });
      expect(await readFile(path, "utf8")).toBe(file);
    });
  });

  it("saves other settings over a profile the file already gives a key in plain text, and adds no new one", async () => {
    await writeFile(
      path,
      [
        "version = 1",
        "[[agent_profiles]]",
        'id = "codex"',
        'display_name = "Codex"',
        'kind = "codex"',
        'env = { OPENAI_API_KEY = "sk-old" }',
        "",
      ].join("\n"),
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const resized = {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminalFontSize: 15 },
    };
    const saved = await store.save(loaded.revision, resized);
    expect(saved.config.appearance.terminalFontSize).toBe(15);
    expect(saved.config.agentProfiles[0]?.env).toEqual({
      OPENAI_API_KEY: "sk-old",
    });
    const changed = {
      ...saved.config,
      agentProfiles: saved.config.agentProfiles.map((each) => ({
        ...each,
        env: { OPENAI_API_KEY: "sk-new" },
      })),
    };
    await expect(store.save(saved.revision, changed)).rejects.toMatchObject({
      code: "plaintext_secret",
    });
    const added = {
      ...saved.config,
      agentProfiles: saved.config.agentProfiles.map((each) => ({
        ...each,
        env: { ...each.env, GH_TOKEN: "ghp-x" },
      })),
    };
    await expect(store.save(saved.revision, added)).rejects.toMatchObject({
      code: "plaintext_secret",
    });
  });

  it("keeps the last good config and records the diagnostic when the file breaks", async () => {
    const store = new ConfigStore(paths);
    const good = await store.load();
    await writeFile(path, "version = 1\nnonsense = true\n");
    await expect(store.reload()).rejects.toBeInstanceOf(ConfigError);
    expect(store.current()).toEqual(good);
    expect(store.lastDiagnostic()?.code).toBe("unknown_key");
  });

  /**
   * A broken file on the *first* read used to leave the diagnostic empty, so
   * the Settings window had nothing to show and the person was told only that
   * DevHub was unconfigured.
   */
  it("records the diagnostic when the file is already broken at load", async () => {
    await writeFile(path, "version = 1\nnonsense = true\n");
    const store = new ConfigStore(paths);
    await expect(store.load()).rejects.toBeInstanceOf(ConfigError);
    expect(store.lastDiagnostic()?.code).toBe("unknown_key");
  });

  it("refuses a save over a file that changed underneath it", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    await writeFile(
      path,
      "version = 1\n[appearance]\nterminal_font_size = 15\n",
    );
    const failure = await store.save(loaded.revision, loaded.config).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ConfigError);
    expect((failure as ConfigError).code).toBe("conflict");
  });

  it("saves over the revision it was given and returns the new one", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const next = {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminalFontSize: 16 },
    };
    const saved = await store.save(loaded.revision, next);
    expect(saved.config.appearance.terminalFontSize).toBe(16);
    // The revision names the file's bytes, so reading it fresh agrees.
    expect(saved.revision).toBe((await new ConfigStore(paths).load()).revision);
  });

  /**
   * The first save over a file written before `agent_actions` became a table.
   *
   * It failed outright: the old `[[agent_actions]]` blocks stayed where they
   * were and the new `[agent_actions.<trigger>.<id>]` was written beside them,
   * which defines one key twice and does not parse. Nothing in the Settings
   * window could be changed at all until the file was edited by hand.
   */
  it("saves over a file written in the old array shape", async () => {
    await writeFile(
      path,
      [
        "version = 1",
        "",
        "[[agent_actions]]",
        'id = "issue_assignment"',
        'display_name = "Work on the Issue"',
        'template = "mine, edited"',
        "",
      ].join("\n"),
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const saved = await store.save(loaded.revision, loaded.config);
    const text = await readFile(path, "utf8");
    expect(text).not.toContain("[[agent_actions]]");
    expect(text).toContain("[agent_actions.issue.issue_assignment]");
    expect(parseConfig(text).agentActions).toEqual(saved.config.agentActions);
    // The position within its trigger, counted from the first one.
    expect(text).toContain("order = 0");
    expect(text).not.toContain("order = -1");
  });

  it("resets a section back to the defaults", async () => {
    await writeFile(
      path,
      ["version = 1", "", "[appearance]", "terminal_font_size = 19", ""].join(
        "\n",
      ),
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const reset = await store.resetScope(loaded.revision, ["appearance"]);
    expect(reset.config.appearance).toEqual(defaultConfig().appearance);
    // The default is spelled out in the file, not left as an absence: the file
    // states the whole configuration, and what has gone is the 19.
    expect(await readFile(path, "utf8")).not.toContain("= 19");
  });

  it("leaves the sections a reset does not name alone", async () => {
    await writeFile(
      path,
      [
        "version = 1",
        "",
        "[appearance]",
        "terminal_font_size = 19",
        "",
        "[runtimes]",
        'shell = "/bin/bash"',
        "",
      ].join("\n"),
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    const reset = await store.resetScope(loaded.revision, ["appearance"]);
    expect(reset.config.appearance).toEqual(defaultConfig().appearance);
    expect(reset.config.runtimes.shell).toBe("/bin/bash");
  });
});

describe("saving over a hand-written file", () => {
  let directory: string;
  let path: string;
  let paths: ConfigPaths;

  beforeEach(() => {
    directory = makeScratchDir("config-roundtrip");
    path = join(directory, "settings.toml");
    paths = { file: path };
  });

  afterEach(() => {
    removeScratchDir(directory);
  });

  it("keeps the comments, grouping and order the person wrote", async () => {
    const handWritten = [
      "# My DevHub config. Do not reformat.",
      "version = 1",
      "",
      "# Small on this display.",
      "[appearance]",
      "terminal_font_size = 13",
      'terminal_font_family = "SF Mono"',
      "",
      "[runtimes]",
      'shell = "/bin/zsh"   # not fish, on purpose',
      "",
    ].join("\n");
    await writeFile(path, handWritten, { mode: 0o600 });

    const store = new ConfigStore(paths);
    const loaded = await store.load();
    await store.save(loaded.revision, {
      ...loaded.config,
      appearance: { ...loaded.config.appearance, terminalFontSize: 15 },
    });

    const saved = await readFile(path, "utf8");
    expect(saved).toContain("# My DevHub config. Do not reformat.");
    expect(saved).toContain("# Small on this display.");
    expect(saved).toContain("# not fish, on purpose");
    expect(saved).toContain("terminal_font_size = 15");
    expect(saved).toContain('terminal_font_family = "SF Mono"');

    // Every line the person wrote is still there, in the order they wrote it,
    // byte for byte apart from the one value that changed.
    const lines = saved.split("\n");
    const written = handWritten
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) =>
        line.replace("terminal_font_size = 13", "terminal_font_size = 15"),
      )
      // The version is the other line a save is allowed to change: a file in
      // an older shape is read, migrated and written forward, once. See
      // `withoutTheOldConfirmDefault`.
      .map((line) =>
        line === "version = 1"
          ? `version = ${String(CONFIG_SCHEMA_VERSION)}`
          : line,
      );
    const positions = written.map((line) => lines.indexOf(line));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));

    // A section the file left implicit is written out, because a save states
    // the whole config — the same as the Rust's document merge. What it never
    // does is rewrite what was already there.
    expect(saved).toContain('theme = "light:DevHub Light,dark:DevHub Dark"');
    expect(parseConfig(saved).appearance.terminalFontSize).toBe(15);
  });

  it("saves every font family spelling and keeps the comments around it", async () => {
    const handWritten = [
      "# My DevHub config. Do not reformat.",
      "version = 1",
      "",
      "[appearance]",
      'terminal_font_family = "ui-monospace"',
      "",
    ].join("\n");

    for (const family of [
      "SF Mono",
      "Menlo",
      "JetBrains Mono, Menlo, monospace",
      '"Fira Code"',
    ]) {
      await writeFile(path, handWritten, { mode: 0o600 });
      const store = new ConfigStore(paths);
      const loaded = await store.load();
      const saved = await store.save(loaded.revision, {
        ...loaded.config,
        appearance: {
          ...loaded.config.appearance,
          terminalFontFamily: family,
        },
      });

      expect(saved.config.appearance.terminalFontFamily).toBe(family);
      const text = await readFile(path, "utf8");
      expect(text).toContain("# My DevHub config. Do not reformat.");
      // Read back through the parser rather than matched as text: a quoted
      // name only survives if the escaping and the parsing agree.
      expect(parseConfig(text).appearance.terminalFontFamily).toBe(family);
    }
  });
});

describe("the files a configuration can arrive from", () => {
  let directory: string;
  let paths: ConfigPaths;

  beforeEach(() => {
    directory = makeScratchDir("config-arrival");
    paths = {
      file: join(directory, "settings.toml"),
      local: join(directory, "settings.local.toml"),
      legacy: join(directory, "config.toml"),
    };
  });

  afterEach(() => {
    removeScratchDir(directory);
  });

  const localPath = () => paths.local as string;
  const legacyPath = () => paths.legacy as string;

  it("takes the pre-split file over as the settings file, once", async () => {
    await writeFile(
      legacyPath(),
      "version = 1\n[appearance]\nterminal_font_size = 21\n",
    );

    const loaded = await new ConfigStore(paths).load();
    expect(loaded.config.appearance.terminalFontSize).toBe(21);
    expect(await readFile(paths.file, "utf8")).toContain(
      "terminal_font_size = 21",
    );
    // Gone, rather than left behind for DevHub to keep half-reading.
    await expect(readFile(legacyPath(), "utf8")).rejects.toThrow();
  });

  it("leaves the pre-split file alone once there is a settings file", async () => {
    await writeFile(
      legacyPath(),
      "version = 1\n[appearance]\nterminal_font_size = 21\n",
    );
    await writeFile(
      paths.file,
      "version = 1\n[appearance]\nterminal_font_size = 9\n",
    );

    const loaded = await new ConfigStore(paths).load();
    expect(loaded.config.appearance.terminalFontSize).toBe(9);
    expect(await readFile(legacyPath(), "utf8")).toContain("21");
  });

  it("does nothing when there is no per-machine file to fold in", async () => {
    await writeFile(
      paths.file,
      "version = 1\n[appearance]\nterminal_font_size = 12\n",
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    expect(store.lastMigration().kind).toBe("nothing-to-migrate");
    expect(loaded.config.appearance.terminalFontSize).toBe(12);
  });

  it("folds the per-machine file in and renames it away", async () => {
    await writeFile(
      paths.file,
      '# Mine.\nversion = 1\n[appearance]\nterminal_font_size = 12\nsidebar_density = "comfortable"\n',
    );
    await writeFile(
      localPath(),
      "version = 1\n[appearance]\nterminal_font_size = 20\n",
    );

    const store = new ConfigStore(paths);
    const loaded = await store.load();
    expect(store.lastMigration().kind).toBe("migrated");
    // Local's word, over what the file said, with everything else kept.
    expect(loaded.config.appearance.terminalFontSize).toBe(20);
    expect(loaded.config.appearance.sidebarDensity).toBe("comfortable");
    const text = await readFile(paths.file, "utf8");
    expect(text).toContain("terminal_font_size = 20");
    expect(text).toContain("# Mine.");
    await expect(readFile(localPath(), "utf8")).rejects.toThrow();
    expect(await readFile(`${localPath()}.migrated`, "utf8")).toContain(
      "terminal_font_size = 20",
    );
  });

  it("folds a per-machine file in when there is no settings file at all", async () => {
    await writeFile(
      localPath(),
      'version = 1\n[runtimes]\nshell = "/bin/bash"\n',
    );
    const loaded = await new ConfigStore(paths).load();
    expect(loaded.config.runtimes.shell).toBe("/bin/bash");
    expect(await readFile(paths.file, "utf8")).toContain("/bin/bash");
  });

  it("folds in once: a second start finds nothing to do", async () => {
    await writeFile(paths.file, "version = 1\n");
    await writeFile(
      localPath(),
      "version = 1\n[appearance]\nterminal_font_size = 20\n",
    );
    await new ConfigStore(paths).load();

    // The renamed file is not read again, so a later edit to it changes nothing.
    await writeFile(
      `${localPath()}.migrated`,
      "version = 1\n[appearance]\nterminal_font_size = 9\n",
    );
    const second = new ConfigStore(paths);
    const loaded = await second.load();
    expect(second.lastMigration().kind).toBe("nothing-to-migrate");
    expect(loaded.config.appearance.terminalFontSize).toBe(20);
  });

  it("fails the start when the fold cannot be written", async (context) => {
    skipUnlessHeld(context);
    await writeFile(paths.file, "version = 1\n");
    await writeFile(localPath(), "version = 1\n");
    // A directory where the temporary file has to go: the write cannot succeed
    // and must not be reported as a start on a configuration nobody has.
    await chmod(directory, 0o500);
    try {
      await expect(new ConfigStore(paths).load()).rejects.toThrow();
    } finally {
      await chmod(directory, 0o700);
    }
    // The old file is still there, so the next start can try again.
    expect(await readFile(localPath(), "utf8")).toContain("version = 1");
  });

  it("fails the start when the per-machine file will not parse", async () => {
    await writeFile(paths.file, "version = 1\n");
    await writeFile(localPath(), "this is not = = toml\n");
    const failure = await new ConfigStore(paths).load().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect((failure as ConfigError).code).toBe("parse");
  });
});

describe("the keyboard, as the file spells it", () => {
  it("has no overrides at all by default", () => {
    // Overrides and not the whole table: a file that stated every chord would
    // delete whatever DevHub adds next, which is the bug `agent_actions` had to
    // be reshaped to fix.
    expect(defaultConfig().keybindings).toEqual({
      prefix: "Cmd+q",
      chords: {},
    });
  });

  it("reads a prefix and a table of second strokes", () => {
    const config = parseConfig(`
version = 1

[keybindings]
prefix = "Ctrl+q"

[keybindings.chords]
"Shift+n" = "previous_workspace"
g = ""
`);
    expect(config.keybindings.prefix).toBe("Ctrl+q");
    // Stored exactly as the file spells it; the normalising happens where the
    // table is resolved, so nothing rewrites a person's spelling underneath
    // them.
    expect(config.keybindings.chords).toEqual({
      "Shift+n": "previous_workspace",
      g: "",
    });
  });

  it("survives a round trip through the document", () => {
    const config = parseConfig(`
version = 1

[keybindings.chords]
"Cmd+j" = "next_tab"
`);
    expect(parseConfig(configToToml(config)).keybindings).toEqual(
      config.keybindings,
    );
  });

  it("keeps the file the person wrote when only a chord changed", () => {
    const source = `# mine
version = 1

[keybindings.chords]
"Cmd+j" = "next_tab"
`;
    const config = parseConfig(source);
    const written = configOntoDocument(source, {
      ...config,
      keybindings: {
        ...config.keybindings,
        chords: { "Cmd+j": "previous_tab" },
      },
    });
    expect(written).toContain("# mine");
    expect(written).toContain("previous_tab");
  });

  it("refuses a command id DevHub does not have", () => {
    expect(
      codeOf(() =>
        parseConfig(`version = 1\n[keybindings.chords]\ng = "teleport"\n`),
      ),
    ).toBe("unknown_command");
  });

  it("refuses a modifier that is not one", () => {
    expect(
      codeOf(() =>
        parseConfig(`version = 1\n[keybindings]\nprefix = "Hyper+q"\n`),
      ),
    ).toBe("invalid_keybinding");
  });

  it("reads a stroke written as a character or as Shift and its base", () => {
    // The character is the stroke; `Shift+[` is the multiplexer's spelling of
    // the same thing. Both have to land on one binding, or a file written one
    // way and a file written the other would be two different keyboards.
    const asCharacter = parseConfig(
      `version = 1\n[keybindings.chords]\n"{" = "next_tab"\n`,
    );
    const asShifted = parseConfig(
      `version = 1\n[keybindings.chords]\n"Shift+[" = "next_tab"\n`,
    );
    const commandFor = (config: ReturnType<typeof parseConfig>) =>
      resolveBindings(config.keybindings).bindings.find(
        (binding) => chordKeyId(binding.key) === "{",
      )?.commandId;
    expect(commandFor(asCharacter)).toBe("next_tab");
    expect(commandFor(asShifted)).toBe("next_tab");
    // And the same for the two ways of writing Settings' own key.
    for (const written of ["<", "Shift+,"]) {
      const config = parseConfig(
        `version = 1\n[keybindings.chords]\n"${written}" = "next_tab"\n`,
      );
      expect(
        resolveBindings(config.keybindings).bindings.find(
          (binding) => chordKeyId(binding.key) === "<",
        )?.commandId,
        written,
      ).toBe("next_tab");
    }
  });

  it("refuses two spellings of one key, because a key does one thing", () => {
    // `Shift+n` and `N` are the same stroke written two ways, which is exactly
    // what makes a duplicate possible to write by accident.
    expect(
      codeOf(() =>
        parseConfig(
          `version = 1\n[keybindings.chords]\n"Shift+n" = "next_tab"\n"N" = "previous_tab"\n`,
        ),
      ),
    ).toBe("duplicate_identity");
  });

  it("refuses a value that is not a command id at all", () => {
    expect(
      codeOf(() => parseConfig(`version = 1\n[keybindings.chords]\ng = 3\n`)),
    ).toBe("invalid_type");
  });

  it("refuses an unknown key under [keybindings], like everywhere else", () => {
    expect(
      codeOf(() => parseConfig(`version = 1\n[keybindings]\nsuffix = "x"\n`)),
    ).toBe("unknown_key");
  });
});

/**
 * The section a person is meant to write lines into.
 *
 * `[keybindings.chords]` is the one table in `settings.toml` whose whole
 * purpose is to be added to by hand, and DevHub used to write it as
 * `chords = {}` — so the first thing anybody did to it, adding a
 * `[keybindings.chords]` heading underneath, defined the key twice and the
 * whole file stopped parsing. The store kept the last configuration that
 * worked and said `config: parse`, which is the right behaviour for a broken
 * file and no help at all when DevHub wrote the trap itself.
 */
describe("the chords table, written so it can be added to", () => {
  let directory: string;
  let paths: ConfigPaths;

  beforeEach(() => {
    directory = makeScratchDir("config-chords");
    paths = { file: join(directory, "settings.toml") };
  });

  afterEach(() => {
    removeScratchDir(directory);
  });

  it("writes a heading for an empty table, not a one-line marker", async () => {
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    await store.save(loaded.revision, defaultConfig());
    const written = await readFile(paths.file, "utf8");
    expect(written).toContain("[keybindings.chords]");
    expect(written).not.toContain("chords = {}");
  });

  it("takes a section appended by hand, and applies it", async () => {
    const store = new ConfigStore(paths);
    const first = await store.load();
    await store.save(first.revision, defaultConfig());

    // Exactly what a person would do to the file DevHub just wrote: find the
    // heading and put a line under it.
    const written = await readFile(paths.file, "utf8");
    await writeFile(
      paths.file,
      written.replace(
        "[keybindings.chords]",
        '[keybindings.chords]\n"Shift+n" = "previous_workspace"\ng = ""',
      ),
    );

    const reloaded = await new ConfigStore(paths).load();
    expect(reloaded.config.keybindings.chords).toEqual({
      "Shift+n": "previous_workspace",
      g: "",
    });
  });

  it("rewrites a file the old version wrote, on the next save", async () => {
    // `chords = {}` is what DevHub wrote before this; a file carrying it still
    // loads, and the next save spells it the way a person can extend.
    await writeFile(
      paths.file,
      'version = 1\n\n[keybindings]\nprefix = "Cmd+q"\nchords = {}\n',
    );
    const store = new ConfigStore(paths);
    const loaded = await store.load();
    expect(loaded.config.keybindings).toEqual({ prefix: "Cmd+q", chords: {} });

    await store.save(loaded.revision, loaded.config);
    const written = await readFile(paths.file, "utf8");
    expect(written).not.toContain("chords = {}");
    expect(written).toContain("[keybindings.chords]");
    // And it is still the same configuration, spelled differently.
    expect(parseConfig(written).keybindings).toEqual(loaded.config.keybindings);
  });
});

describe("where new projects go, as [projects] directory says", () => {
  const projectsSetting = (line: string): string =>
    ["version = 1", "", "[projects]", line, ""].join("\n");

  it("is unset when the file does not mention it", () => {
    expect(parseConfig(MINIMAL).projects).toEqual({ directory: undefined });
    // And an unset value writes no table back, so the file stays as it was.
    expect(configToToml(defaultConfig())).not.toContain("[projects]");
  });

  it("reads an absolute path, ~/ and ~ as written, and writes them back", () => {
    for (const directory of ["/srv/code", "~/dev/new", "~"]) {
      const config = parseConfig(projectsSetting(`directory = "${directory}"`));
      expect(config.projects).toEqual({ directory });
      expect(parseConfig(configToToml(config))).toEqual(config);
    }
  });

  it("takes no date tokens: a token-looking folder is a folder name", () => {
    expect(
      parseConfig(projectsSetting('directory = "~/dev/YYYY"')).projects,
    ).toEqual({ directory: "~/dev/YYYY" });
  });

  it("refuses an empty or relative value, naming the key", () => {
    for (const directory of ["", "dev/new", "./dev", "~user/dev"]) {
      const source = projectsSetting(`directory = "${directory}"`);
      expect(
        codeOf(() => parseConfig(source)),
        directory,
      ).toBe("invalid_project_directory");
      expect(
        pathOf(() => parseConfig(source)),
        directory,
      ).toBe("projects.directory");
    }
  });

  it("refuses a value that is not a string, and a key it does not know", () => {
    expect(codeOf(() => parseConfig(projectsSetting("directory = 3")))).toBe(
      "invalid_type",
    );
    expect(
      codeOf(() => parseConfig(projectsSetting('clone_into = "~/dev"'))),
    ).toBe("unknown_key");
  });

  it("drops the table when a save unsets it", () => {
    const written = projectsSetting('directory = "~/dev/new"');
    const unset = configOntoDocument(written, {
      ...parseConfig(written),
      projects: { directory: undefined },
    });
    expect(unset).not.toContain("directory");
    expect(parseConfig(unset).projects).toEqual({ directory: undefined });
  });
});

describe("the colour theme, as [appearance] theme and [themes.*] say", () => {
  const version = `version = ${String(CONFIG_SCHEMA_VERSION)}`;
  const palette = Array.from(
    { length: 16 },
    (_, i) => `"#${(i * 16).toString(16).padStart(2, "0").repeat(3)}"`,
  ).join(", ");

  it("is DevHub's own pair when the file says nothing", () => {
    const config = parseConfig(`${version}\n`);
    expect(config.appearance.theme).toBe("light:DevHub Light,dark:DevHub Dark");
    expect(themeSelectionOf(config)).toEqual({
      light: "DevHub Light",
      dark: "DevHub Dark",
    });
    expect(config.themes).toEqual([]);
  });

  it("reads one name, or a light/dark pair, and writes it back as written", () => {
    const one = parseConfig(`${version}\n[appearance]\ntheme = "Nord"\n`);
    expect(themeSelectionOf(one)).toEqual({ light: "Nord", dark: "Nord" });
    const pair = parseConfig(
      `${version}\n[appearance]\ntheme = "dark: Catppuccin Mocha , light:Catppuccin Latte"\n`,
    );
    expect(themeSelectionOf(pair)).toEqual({
      light: "Catppuccin Latte",
      dark: "Catppuccin Mocha",
    });
    expect(configToToml(pair)).toContain(
      'theme = "dark: Catppuccin Mocha , light:Catppuccin Latte"',
    );
  });

  it("refuses a theme value it cannot read, at its key", () => {
    for (const value of [
      "",
      "light:Nord",
      "light:A,light:B",
      "light:A,dusk:B",
    ]) {
      const source = `${version}\n[appearance]\ntheme = "${value}"\n`;
      expect(codeOf(() => parseConfig(source))).toBe("invalid_theme");
      expect(pathOf(() => parseConfig(source))).toBe("appearance.theme");
    }
  });

  it("reads a custom theme, fills what it leaves out where it is used, and writes back only what it said", () => {
    const source = [
      version,
      "[appearance]",
      'theme = "Mine"',
      "",
      '[themes."Mine"]',
      'background = "#101010"',
      'foreground = "#EEE"',
      `palette = [${palette}]`,
      "",
    ].join("\n");
    const config = parseConfig(source);
    expect(config.themes).toEqual([
      {
        name: "Mine",
        background: "#101010",
        foreground: "#EEE",
        palette: expect.any(Array) as unknown,
      },
    ]);
    const [mine] = customThemesOf(config);
    expect(mine?.foreground).toBe("#eeeeee");
    expect(mine?.cursor).toBe("#eeeeee");
    expect(mine?.cursorText).toBe("#101010");
    expect(mine?.selectionBackground).toMatch(/^#[0-9a-f]{6}$/);
    const saved = configToToml(config);
    expect(saved).toContain("[themes.Mine]");
    expect(saved).not.toContain("cursor_text");
    expect(parseConfig(saved).themes).toEqual(config.themes);
    const over = configOntoDocument(source, config);
    expect(over).toContain(
      '[themes."Mine"]\nbackground = "#101010"\nforeground = "#EEE"',
    );
    expect(parseConfig(over).themes).toEqual(config.themes);
  });

  it("refuses a custom theme's retired Neovim colorscheme and plugin, by name", () => {
    const source = [
      version,
      '[themes."Min Dark"]',
      'background = "#1f1f1f"',
      'foreground = "#bbbbbb"',
      `palette = [${palette}]`,
      'neovim_colorscheme = "min-dark"',
      'neovim_plugin = "statiolake/min-theme.nvim"',
      "",
    ].join("\n");
    // Both at once, so one edit clears them.
    expect(refusalOf(source)).toMatchObject({
      code: "unknown_key",
      path: 'themes."Min Dark".neovim_colorscheme',
      hint: expect.stringContaining(
        'delete each of themes."Min Dark".neovim_colorscheme, themes."Min Dark".neovim_plugin (',
      ),
    });
    expect(refusalOf(source)?.hint).toContain("no Neovim");
  });

  it("refuses a custom theme's bad field by its path", () => {
    const theme = (lines: string[]) =>
      [version, '[themes."Mine"]', ...lines, ""].join("\n");
    const cases: [string[], string, string][] = [
      [
        [`foreground = "#fff"`, `palette = [${palette}]`],
        "missing_required_field",
        "themes.Mine.background",
      ],
      [
        [
          `background = "black"`,
          `foreground = "#fff"`,
          `palette = [${palette}]`,
        ],
        "invalid_theme",
        "themes.Mine.background",
      ],
      [
        [`background = "#000"`, `foreground = "#fff"`, `palette = ["#000"]`],
        "invalid_theme",
        "themes.Mine.palette",
      ],
      [
        [
          `background = "#000"`,
          `foreground = "#fff"`,
          `palette = [${palette.replace('"#000000"', '"red"')}]`,
        ],
        "invalid_theme",
        "themes.Mine.palette[0]",
      ],
      [
        [
          `background = "#000"`,
          `foreground = "#fff"`,
          `palette = [${palette}]`,
          `bold = "#fff"`,
        ],
        "unknown_key",
        "themes.Mine.bold",
      ],
    ];
    for (const [lines, code, path] of cases) {
      expect(codeOf(() => parseConfig(theme(lines)))).toBe(code);
      expect(pathOf(() => parseConfig(theme(lines)))).toBe(path);
    }
  });

  it("refuses a file that still names the VS Code theme keys, saying what replaced them", () => {
    for (const line of [
      'theme_dark = "Dark 2026"',
      'theme_light = "Light 2026"',
      'terminal_theme = "vscode"',
    ])
      expect(refusalOf(`${version}\n[appearance]\n${line}\n`)).toMatchObject({
        code: "unknown_key",
        path: `appearance.${line.split(" ")[0] ?? ""}`,
        hint: expect.stringContaining("[themes.<name>]"),
      });
  });
});

describe("the model and effort new sessions start on, as [agents.claude] and [agents.codex] say", () => {
  const source = (lines: string) =>
    `version = ${String(CONFIG_SCHEMA_VERSION)}\n${lines}\n`;

  it("names a concrete model and effort for each CLI when the file does not say", () => {
    const { agents } = parseConfig(source(""));
    for (const cli of ["claude", "codex"] as const) {
      expect(agents[cli].model).not.toBe("");
      expect(agents[cli].effort).not.toBe("");
    }
  });

  it("reads each key, the other keeping its default, and writes them back as read", () => {
    const text = source(
      '[agents.claude]\neffort = "max"\n[agents.codex]\nmodel = "gpt-x"',
    );
    const config = parseConfig(text);
    expect(config.agents.claude).toEqual({
      model: defaultConfig().agents.claude.model,
      effort: "max",
    });
    expect(config.agents.codex.model).toBe("gpt-x");
    const saved = configOntoDocument(text, {
      ...config,
      agents: { ...config.agents, claude: { model: "haiku", effort: "low" } },
    });
    expect(parseConfig(saved).agents.claude).toEqual({
      model: "haiku",
      effort: "low",
    });
    expect(parseConfig(saved).agents.codex.model).toBe("gpt-x");
  });

  it("refuses an effort Claude does not take and a model that is not one word, naming the key", () => {
    const effort = source('[agents.claude]\neffort = "ultra"');
    expect(codeOf(() => parseConfig(effort))).toBe("invalid_cli_default");
    expect(pathOf(() => parseConfig(effort))).toBe("agents.claude.effort");
    const model = source('[agents.codex]\nmodel = "two words"');
    expect(codeOf(() => parseConfig(model))).toBe("invalid_cli_default");
    expect(pathOf(() => parseConfig(model))).toBe("agents.codex.model");
  });

  it("refuses a key it does not know", () => {
    const text = source('[agents.claude]\nmodle = "opus"');
    expect(codeOf(() => parseConfig(text))).toBe("unknown_key");
    expect(pathOf(() => parseConfig(text))).toBe("agents.claude.modle");
  });
});

describe("going on after a usage limit, as [agents] says", () => {
  const withAgents = (lines: string) =>
    `version = ${String(CONFIG_SCHEMA_VERSION)}\n[agents]\n${lines}\n`;

  it("is on, with 続けて, when the file does not say", () => {
    const { agents } = parseConfig(
      `version = ${String(CONFIG_SCHEMA_VERSION)}\n`,
    );
    expect(agents.resume_after_limit).toBe(true);
    expect(agents.resume_after_limit_message).toBe("続けて");
    expect(defaultConfig().agents.resume_after_limit_message).toBe("続けて");
  });

  it("auto-compacts by default, also for a file without the keys, and keeps an explicit false", () => {
    const bare = parseConfig(
      `version = ${String(CONFIG_SCHEMA_VERSION)}\n[agents]\n`,
    ).agents;
    expect(bare.auto_compact_before_cache_expiry).toBe(true);
    expect(bare.auto_compact_min_tokens).toBe(100_000);
    expect(bare.auto_compact_lead_seconds).toBe(60);
    const off = parseConfig(
      withAgents(
        "auto_compact_before_cache_expiry = false\nauto_compact_min_tokens = 5000",
      ),
    ).agents;
    expect(off.auto_compact_before_cache_expiry).toBe(false);
    expect(off.auto_compact_min_tokens).toBe(5000);
  });

  it("reads both keys, and writes them back as read", () => {
    const source = withAgents(
      'resume_after_limit = false\nresume_after_limit_message = "Please go on"',
    );
    const config = parseConfig(source);
    expect(config.agents.resume_after_limit).toBe(false);
    expect(config.agents.resume_after_limit_message).toBe("Please go on");
    const saved = configOntoDocument(source, {
      ...config,
      agents: {
        ...config.agents,
        resume_after_limit_message: "続けてください",
      },
    });
    expect(parseConfig(saved).agents).toEqual({
      ...config.agents,
      resume_after_limit_message: "続けてください",
    });
  });

  it("refuses an empty message, naming the key", () => {
    for (const message of ['""', '"   "', '"a\\u0000b"']) {
      const source = withAgents(`resume_after_limit_message = ${message}`);
      expect(codeOf(() => parseConfig(source))).toBe("invalid_resume_message");
      expect(pathOf(() => parseConfig(source))).toBe(
        "agents.resume_after_limit_message",
      );
    }
  });

  it("refuses a switch that is not true or false", () => {
    const source = withAgents('resume_after_limit = "yes"');
    expect(codeOf(() => parseConfig(source))).toBe("invalid_type");
    expect(pathOf(() => parseConfig(source))).toBe("agents.resume_after_limit");
  });
});

describe("[browser]", () => {
  it("defaults to OFF: Agents get nothing until the person says", () => {
    expect(parseConfig(MINIMAL).browser).toEqual({ mode: "off" });
  });

  it("reads and writes the mode", () => {
    const config = parseConfig('version = 1\n[browser]\nmode = "full"\n');
    expect(config.browser).toEqual({ mode: "full" });
    expect(configToToml(config)).toContain('mode = "full"');
  });

  it("refuses a mode it does not know, and the old two switches", () => {
    expect(
      codeOf(() => parseConfig('version = 1\n[browser]\nmode = "all"\n')),
    ).toBe("invalid_type");
    expect(
      codeOf(() =>
        parseConfig("version = 1\n[browser]\nsecret_containers = true\n"),
      ),
    ).not.toBe(undefined);
  });
});
