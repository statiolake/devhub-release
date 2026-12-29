// @vitest-environment jsdom

/**
 * The two collections, as list and inspector.
 *
 * What is asserted is the shape rather than the pixels: one entry is selected
 * at a time, the inspector is that entry's, the arrows move the selection, `+`
 * appends and selects what it appended, `−` removes the selected one and
 * nothing else, and a collection with nothing in it says so instead of showing
 * an empty form.
 *
 * Also here: the combination the config refuses cannot be reached. The old
 * three-checkbox "Match" control could be ticked into `["directory",
 * "git_repository"]`, which saves and comes back refused; the popup that
 * replaced it has no such position.
 */

import { anAgentProfileId } from "../model/ids.testKit";
import { aConfiguredAgentProfile } from "../model/configTables/agentProfiles.testKit";
import { aFilesystemSource } from "../model/configTables/workspaceSources.testKit";
import { withDefault } from "../model/settingsReset";
import { defaultConfig } from "../model/config";
import { ACTION_TRIGGERS } from "../model/agentActions";
import { BUILT_IN_CLI_DEFAULTS } from "../model/cliDefaults";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../model/config";
import { MATCH_CHOICES } from "./rules";
import { SettingsApp } from "./SettingsApp";
import {
  keyInList,
  testClient,
  testConfig,
  TEST_SAVE_QUIET_MS,
} from "./settings.testKit";
import { installRoleKeys } from "../shell/accessibility/roleKeys";

// As the page's document has them.
installRoleKeys(document);

afterEach(cleanup);

// jsdom implements no layout, so it has no `scrollIntoView`. Keeping the
// selected row visible is the picker's job, not this file's subject.
Element.prototype.scrollIntoView = vi.fn();

const SOURCES: Config["workspace_sources"] = [
  aFilesystemSource({
    id: "personal",
    min_depth: 1,
    max_depth: 2,
    kinds: ["git_repository"],
  }),
  {
    type: "command",
    id: "ghq",
    command: ["ghq", "list", "-p"],
    timeout_ms: 2000,
  },
];

/** The same list with a date source after it, for the tests about that form. */
const WITH_DATED: Config["workspace_sources"] = [
  ...SOURCES,
  {
    type: "date",
    id: "daily",
    path: "~/workspace/daily/YYYY/MMDD",
    create_if_missing: true,
  },
];

async function open(
  section: string,
  config: Config,
  agentPrograms?: Parameters<typeof testClient>[1],
) {
  const { saves, resets, client } = testClient(config, agentPrograms);
  render(<SettingsApp client={client} />);
  fireEvent.click(await screen.findByRole("tab", { name: section }));
  return { saves, resets };
}

// Scoped to the source list: a popup button's `<option>` elements carry the
// same role, and the window has several of those.
const list = () => screen.getByRole("listbox");
const options = () => within(list()).queryAllByRole("option");
const selected = () =>
  options().find((option) => option.getAttribute("aria-selected") === "true");

describe("a collection of workspace sources", () => {
  it("selects the first entry and shows that entry's form", async () => {
    await open("ワークスペース", testConfig({ workspace_sources: SOURCES }));

    expect(options()).toHaveLength(2);
    expect(selected()).toHaveTextContent("personal");
    expect(screen.getByLabelText("ワークスペースのソースの識別子")).toHaveValue(
      "personal",
    );
    // The other entry's fields are not on screen at all — that is the whole
    // difference from the stacked forms this replaced.
    expect(
      screen.queryByLabelText("コマンドのタイムアウト"),
    ).not.toBeInTheDocument();
  });

  it("moves the selection with the arrow keys", async () => {
    await open("ワークスペース", testConfig({ workspace_sources: SOURCES }));

    keyInList("ArrowDown");

    expect(selected()).toHaveTextContent("ghq");
    // A command source is a different form, not the same form with fields
    // greyed out.
    expect(screen.getByLabelText("コマンドのタイムアウト")).toHaveValue("2000");
    expect(
      screen.queryByLabelText("ワークスペースのルートのパス"),
    ).not.toBeInTheDocument();

    keyInList("ArrowUp");
    expect(selected()).toHaveTextContent("personal");
  });

  it("never has what is typed for one entry in a field of the next, and a renamed entry keeps its field", async () => {
    const { saves } = await open(
      "ワークスペース",
      testConfig({ workspace_sources: SOURCES }),
    );
    const id = () => screen.getByLabelText("ワークスペースのソースの識別子");

    // No value, so it is not committed as the field is left.
    fireEvent.change(id(), { target: { value: "" } });
    fireEvent.blur(id());
    expect(id()).toHaveValue("");
    // Asked about before it goes; kept, it stays where it was typed.
    keyInList("ArrowDown");
    fireEvent.click(screen.getByRole("button", { name: "移動しない" }));
    expect(id()).toHaveValue("");
    keyInList("ArrowDown");
    fireEvent.click(screen.getByRole("button", { name: "捨てて移動" }));
    expect(id()).toHaveValue("ghq");
    fireEvent.blur(id());
    expect(saves).toEqual([]);
    keyInList("ArrowUp");
    expect(id()).toHaveValue("personal");

    const field = id();
    fireEvent.change(field, { target: { value: "mine" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await vi.waitFor(() => {
      expect(saves.at(-1)?.workspace_sources[0]?.id).toBe("mine");
    });
    expect(id()).toBe(field);
    expect(selected()).toHaveTextContent("mine");
  });

  it("shows a date source as its own form, and saves what is typed there", async () => {
    // A third kind of source, not a folder source with the depth fields
    // hidden: what it needs is a template and one switch.
    const { saves } = await open(
      "ワークスペース",
      testConfig({ workspace_sources: WITH_DATED }),
    );
    keyInList("ArrowDown");
    keyInList("ArrowDown");
    expect(selected()).toHaveTextContent("daily");
    expect(
      screen.queryByLabelText("コマンドのタイムアウト"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("ワークスペースのルートのパス"),
    ).not.toBeInTheDocument();

    const field = screen.getByLabelText("日付付きワークスペースのパス");
    expect(field).toHaveValue("~/workspace/daily/YYYY/MMDD");
    fireEvent.change(field, { target: { value: "~/notes/YYYY-MM-DD" } });
    fireEvent.blur(field);

    await vi.waitFor(() => {
      const saved = saves.at(-1)?.workspace_sources.at(2);
      expect(saved?.type === "date" ? saved.path : undefined).toBe(
        "~/notes/YYYY-MM-DD",
      );
    });
  });

  it("refuses a template whose brackets do not close", async () => {
    await open("ワークスペース", testConfig({ workspace_sources: WITH_DATED }));
    keyInList("ArrowDown");
    keyInList("ArrowDown");

    const field = screen.getByLabelText("日付付きワークスペースのパス");
    fireEvent.change(field, { target: { value: "~/notes/[YYYY" } });
    fireEvent.blur(field);
    expect(field).toBeInvalid();
  });

  it("appends a source, selects it, and gives it an identifier nobody has", async () => {
    const { saves } = await open(
      "ワークスペース",
      testConfig({ workspace_sources: SOURCES }),
    );

    fireEvent.click(screen.getByRole("button", { name: "ソースを追加" }));

    expect(options()).toHaveLength(3);
    expect(selected()).toHaveTextContent("source-1");
    await vi.waitFor(() => {
      expect(saves.at(-1)?.workspace_sources.map((item) => item.id)).toEqual([
        "personal",
        "ghq",
        "source-1",
      ]);
    });
  });

  it("starts a source at the Git repositories of the home folder, the rest as a file that says nothing of it", async () => {
    const { saves } = await open(
      "ワークスペース",
      testConfig({ workspace_sources: [] }),
    );

    fireEvent.click(
      screen.getAllByRole("button", { name: "ソースを追加" })[0]!,
    );

    await vi.waitFor(() => {
      expect(saves.at(-1)?.workspace_sources).toEqual([
        {
          type: "filesystem",
          id: "source-1",
          path: "~",
          min_depth: 1,
          max_depth: 2,
          kinds: ["git_repository"],
          include_hidden: false,
          exclude_names: [
            ".git",
            "node_modules",
            "target",
            "dist",
            "build",
            ".cache",
          ],
        },
      ]);
    });
  });

  it("removes the selected source and nothing else", async () => {
    const { saves } = await open(
      "ワークスペース",
      testConfig({ workspace_sources: SOURCES }),
    );

    keyInList("End");
    fireEvent.click(screen.getByRole("button", { name: "ソースを削除" }));

    expect(options()).toHaveLength(1);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.workspace_sources.map((item) => item.id)).toEqual([
        "personal",
      ]);
    });
  });

  it("says the collection is empty instead of showing an empty form", async () => {
    await open("ワークスペース", testConfig({ workspace_sources: [] }));

    expect(options()).toHaveLength(0);
    expect(
      screen.getByText("ワークスペースのソースがありません"),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText("ワークスペースのソースの識別子"),
    ).not.toBeInTheDocument();
    // The empty state carries the one action that resolves it.
    expect(
      screen.getAllByRole("button", { name: "ソースを追加" }).length,
    ).toBeGreaterThan(0);
  });

  it("adds a name to the ignore list only once it has been typed", async () => {
    const { saves } = await open(
      "ワークスペース",
      testConfig({ workspace_sources: SOURCES }),
    );

    fireEvent.click(screen.getByRole("button", { name: "名前を追加" }));
    const blank = screen.getByLabelText("除外する名前（追加）");

    // Appending "" to the list would ask DevHub to accept an empty exclusion:
    // refused, with a notice about a value nobody had typed, before the person
    // reached the keyboard.
    await new Promise((resolve) => setTimeout(resolve, TEST_SAVE_QUIET_MS));
    expect(saves).toEqual([]);

    fireEvent.change(blank, { target: { value: "dist" } });
    fireEvent.keyDown(blank, { key: "Enter" });

    await vi.waitFor(() => {
      const source = saves.at(-1)?.workspace_sources[0];
      expect(source?.type === "filesystem" ? source.exclude_names : []).toEqual(
        ["dist"],
      );
    });
  });

  it("takes the blank row away again when it is left empty", async () => {
    const { saves } = await open(
      "ワークスペース",
      testConfig({ workspace_sources: SOURCES }),
    );

    fireEvent.click(screen.getByRole("button", { name: "名前を追加" }));
    fireEvent.blur(screen.getByLabelText("除外する名前（追加）"));

    expect(
      screen.queryByLabelText("除外する名前（追加）"),
    ).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, TEST_SAVE_QUIET_MS));
    expect(saves).toEqual([]);
  });

  it("cannot be asked for a combination of kinds the config refuses", async () => {
    await open("ワークスペース", testConfig({ workspace_sources: SOURCES }));

    const popup = screen.getByLabelText("一致させる対象");
    expect(
      within(popup)
        .getAllByRole("option")
        .map((option) => (option as HTMLOptionElement).value),
    ).toEqual(MATCH_CHOICES.map(([choice]) => choice));
  });
});

describe("a collection of agent profiles", () => {
  const PROFILES: Config["agent_profiles"] = [
    aConfiguredAgentProfile({
      id: anAgentProfileId("codex"),
      display_name: "Codex",
      kind: "codex",
      command: "codex",
    }),
    {
      id: anAgentProfileId("claude"),
      display_name: "Claude",
      kind: "claude",
      command: "claude",
      args: ["--verbose"],
      env: { TOKEN: "x" },
    },
  ];

  it("is the same shape as the other one", async () => {
    await open("エージェント", testConfig({ agent_profiles: PROFILES }));

    expect(options()).toHaveLength(2);
    expect(selected()).toHaveTextContent("Codex");

    keyInList("ArrowDown");
    expect(screen.getByLabelText("エージェントの表示名")).toHaveValue("Claude");
    expect(screen.getByLabelText("引数 1")).toHaveValue("--verbose");
  });

  it("marks the one whose command is not on this machine, in the list and at its command", async () => {
    await open("エージェント", testConfig({ agent_profiles: PROFILES }), {
      codex: { kind: "absolute_path", value: "/usr/local/bin/codex" },
      claude: {
        kind: "unavailable",
        configured: "claude",
        lookup: { kind: "path", directories: ["/usr/local/bin"] },
      },
    });
    const [codex, claude] = options();
    expect(codex).not.toHaveTextContent("コマンドが見つからない");
    expect(claude).toHaveTextContent("コマンドが見つからない");
    expect(screen.queryByText(/claude が見つかりません/u)).toBeNull();
    const said = vi.spyOn(console, "error");
    fireEvent.click(claude!);
    expect(
      screen.getByText(/PATH に claude が見つかりません。/u),
    ).toBeInTheDocument();
    expect(screen.getByText("/usr/local/bin")).toBeInTheDocument();
    // A help holds the list of places where a page may have one.
    expect(said).not.toHaveBeenCalled();
    said.mockRestore();
  });

  it("starts the new kind's own program when the kind is changed, and keeps one the person chose", async () => {
    const { saves } = await open(
      "エージェント",
      testConfig({
        agent_profiles: [
          { ...PROFILES[0]! },
          {
            ...PROFILES[1]!,
            command: "~/bin/claude",
            advisor: "opus",
            bare: true,
          },
        ],
      }),
    );
    const kind = () => screen.getByLabelText("エージェントのランタイム");

    fireEvent.change(kind(), { target: { value: "cursor" } });
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_profiles[0]).toMatchObject({
        kind: "cursor",
        command: "cursor-agent",
      });
    });

    fireEvent.click(options()[1]!);
    fireEvent.change(kind(), { target: { value: "codex" } });
    await vi.waitFor(() => {
      const saved = saves.at(-1)?.agent_profiles[1];
      expect(saved).toMatchObject({
        kind: "codex",
        command: "~/bin/claude",
        bare: true,
      });
      // What only Claude takes would refuse the save.
      expect(saved).not.toHaveProperty("advisor");
    });
  });

  it("takes an emptied command as the kind's own program", async () => {
    const { saves } = await open(
      "エージェント",
      testConfig({
        agent_profiles: [{ ...PROFILES[0]!, command: "/opt/codex" }],
      }),
    );
    const command = screen.getByLabelText("エージェントのコマンド");
    fireEvent.change(command, { target: { value: "" } });
    fireEvent.keyDown(command, { key: "Enter" });
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_profiles[0]?.command).toBe("codex");
    });
  });

  it("keeps a renamed variable where it was", async () => {
    const { saves } = await open(
      "エージェント",
      testConfig({
        agent_profiles: [
          aConfiguredAgentProfile({
            id: anAgentProfileId("codex"),
            display_name: "Codex",
            kind: "codex",
            command: "codex",
            env: { FIRST: "1", SECOND: "2" },
          }),
        ],
      }),
    );

    const name = screen.getByLabelText("環境変数 1 の名前");
    fireEvent.change(name, { target: { value: "RENAMED" } });
    fireEvent.keyDown(name, { key: "Enter" });

    await vi.waitFor(() => {
      expect(Object.keys(saves.at(-1)?.agent_profiles[0].env ?? {})).toEqual([
        "RENAMED",
        "SECOND",
      ]);
    });
  });

  it("adds a variable once it has a name, its value typed next in the same row", async () => {
    const { saves } = await open(
      "エージェント",
      testConfig({ agent_profiles: PROFILES }),
    );
    fireEvent.click(screen.getByRole("button", { name: "変数を追加" }));
    const name = screen.getByLabelText("環境変数 1 の名前");
    fireEvent.change(name, { target: { value: "EDITOR" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_profiles[0]?.env).toEqual({ EDITOR: "" });
    });
    expect(screen.getByLabelText("環境変数 1 の名前")).toBe(name);
  });

  // Nothing chooses a terminal or a GUI.
  it("offers no choice of how a profile's agents are shown, in the profile or app-wide", async () => {
    await open("エージェント", testConfig({ agent_profiles: PROFILES }));
    expect(screen.queryByLabelText("エージェントの表示方法")).toBeNull();
  });

  it("offers no app-wide default of how agents are shown", async () => {
    await open("一般", testConfig({}));
    expect(
      screen.queryByLabelText("エージェントのデフォルトの表示方法"),
    ).toBeNull();
  });

  it("says in the runtime's help that every kind but custom starts as a GUI", async () => {
    await open("エージェント", testConfig({ agent_profiles: PROFILES }));
    expect(
      screen.getByText(
        "DevHub が状態を読み取る方法を決める。その他（custom）はターミナルで、それ以外は GUI で起動する。",
      ),
    ).toBeInTheDocument();
  });

  it("turns going on after a usage limit off, and edits its message, refusing an empty one", async () => {
    const { saves } = await open("一般", testConfig({}));
    fireEvent.click(screen.getByLabelText("上限後に再開"));
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agents.resume_after_limit).toBe(false);
    });
    const field = screen.getByLabelText("使用上限のリセット後に送るメッセージ");
    expect(field).toHaveValue("続けて");
    fireEvent.change(field, { target: { value: "   " } });
    fireEvent.blur(field);
    expect(field).toBeInvalid();
    fireEvent.change(field, { target: { value: "Please go on" } });
    fireEvent.blur(field);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agents.resume_after_limit_message).toBe(
        "Please go on",
      );
    });
  });

  it("edits the commands asked about, and names the profiles they do not reach", async () => {
    const profile = (
      display_name: string,
      kind: "claude" | "codex",
      args: string[],
    ) => ({
      id: anAgentProfileId(display_name.toLowerCase()),
      display_name,
      kind,
      command: kind,
      args,
      env: {},
    });
    const { saves } = await open(
      "一般",
      testConfig({
        agent_profiles: [
          profile("Reached", "claude", []),
          profile("Filed", "claude", ["--settings", "own.json"]),
          profile("Other", "codex", []),
        ],
      }),
    );
    expect(screen.getByText(/「Other」には効かない/u)).toHaveTextContent(
      "「Filed」には効かない",
    );
    expect(screen.queryByText(/「Reached」/u)).toBeNull();
    const field = screen.getByLabelText("実行前に確認するコマンド");
    expect(field).toHaveValue("ssh, scp, sftp, rsync, mosh");
    fireEvent.change(field, { target: { value: "ssh *" } });
    fireEvent.blur(field);
    expect(field).toBeInvalid();
    fireEvent.change(field, { target: { value: "ssh, git push" } });
    fireEvent.blur(field);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agents.ask_before_commands).toEqual([
        "ssh",
        "git push",
      ]);
    });
    const mode = screen.getByLabelText("Antigravity の権限モード");
    expect(mode).toHaveValue("auto");
    fireEvent.change(mode, { target: { value: "accept-edits" } });
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agents.antigravity.mode).toBe("accept-edits");
    });
  });

  it("edits the model and effort new sessions start on, refusing what the CLI does not take", async () => {
    const { saves } = await open("一般", testConfig({}));
    const model = screen.getByLabelText("Claude Code のモデル");
    expect(model).toHaveValue(BUILT_IN_CLI_DEFAULTS.claude.model);
    fireEvent.change(model, { target: { value: "two words" } });
    fireEvent.blur(model);
    expect(model).toBeInvalid();
    fireEvent.change(model, { target: { value: "sonnet" } });
    fireEvent.blur(model);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agents.claude.model).toBe("sonnet");
    });
    fireEvent.change(screen.getByLabelText("Claude Code の Effort"), {
      target: { value: "max" },
    });
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agents.claude).toEqual({
        model: "sonnet",
        effort: "max",
        mode: "auto",
      });
    });
    const mode = screen.getByLabelText("Claude Code の権限モード");
    expect(mode).toHaveValue("auto");
    fireEvent.change(mode, { target: { value: "plan" } });
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agents.claude.mode).toBe("plan");
    });
    fireEvent.change(screen.getByLabelText("Codex の権限モード"), {
      target: { value: "read-only" },
    });
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agents.codex.mode).toBe("read-only");
    });
    const codexEffort = screen.getByLabelText("Codex の Effort");
    fireEvent.change(codexEffort, { target: { value: "HIGH" } });
    fireEvent.blur(codexEffort);
    expect(codexEffort).toBeInvalid();
    fireEvent.change(codexEffort, { target: { value: "high" } });
    fireEvent.blur(codexEffort);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agents.codex.effort).toBe("high");
    });
  });

  it("says the collection is empty", async () => {
    await open("エージェント", testConfig({ agent_profiles: [] }));
    expect(
      screen.getByText("エージェントプロファイルがありません"),
    ).toBeInTheDocument();
  });
});

/** A configuration with two triggers in it, so the tree has two branches. */
function withCommitAction(): Config {
  const base = testConfig({});
  return {
    ...base,
    agent_actions: [
      ...base.agent_actions,
      {
        trigger: "commit",
        id: "commit_changes",
        display_name: "変更をコミット",
        template: "commit it",
        confirm_before_send: true,
        button: true,
        enabled: true,
      },
    ],
  };
}

describe("the API keys Claude goes on with", () => {
  const WORK = "devhub://work/anthropic-api-key";
  const OWN = "devhub://local/anthropic-api-key";
  const withKeys = (keys: readonly string[]) =>
    testConfig({ claude: { ...testConfig().claude, api_keys: keys } });

  it("are named by reference and put in the order they are used", async () => {
    const { saves } = await open("一般", withKeys([WORK]));
    fireEvent.click(
      screen.getByRole("button", { name: "シークレットの参照を追加" }),
    );
    const added = screen.getByLabelText("API キーを使う順（追加）");
    fireEvent.change(added, { target: { value: ` ${OWN} ` } });
    fireEvent.blur(added);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.claude.api_keys).toEqual([WORK, OWN]);
    });
    fireEvent.click(
      screen.getByRole("button", { name: "API キーを使う順 2 を上に移動" }),
    );
    await vi.waitFor(() => {
      expect(saves.at(-1)?.claude.api_keys).toEqual([OWN, WORK]);
    });
  });

  it("are never the keys themselves, nor one reference twice", async () => {
    const { saves } = await open("一般", withKeys([WORK, OWN]));
    const second = screen.getByLabelText("API キーを使う順 2");
    fireEvent.change(second, { target: { value: "sk-not-a-reference" } });
    fireEvent.blur(second);
    expect(second).toBeInvalid();
    expect(
      screen.getByText(/参照は devhub:\/\/<名前空間>\/<名前>/u),
    ).toBeVisible();
    fireEvent.change(second, { target: { value: WORK } });
    fireEvent.blur(second);
    expect(second).toBeInvalid();
    expect(screen.getByText("同じ参照がもう一覧にあります。")).toBeVisible();
    expect(saves).toEqual([]);
  });
});

describe("the boards the Orchestrator watches", () => {
  const base = testConfig().orchestrator;
  const github = {
    projects: ["my-org/7"],
    interval: "90s",
    workflows: {
      "my-org/7": [
        {
          name: "work",
          work: "active" as const,
          primary_entry_point: true as const,
          entry: { assign_to_me: true as const },
          when: [{ fact: "issue.state" as const, equals: "open" as const }],
        },
      ],
    },
    default_workflow: "my-org/7",
  };

  it("are edited with their workflows, which only the file sets, kept", async () => {
    const { saves } = await open(
      "一般",
      testConfig({ orchestrator: { ...base, github } }),
    );
    const field = screen.getByLabelText("Orchestrator の GitHub Projects");
    fireEvent.change(field, { target: { value: "my-org/7, my-org/8" } });
    fireEvent.blur(field);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.orchestrator.github).toEqual({
        ...github,
        projects: ["my-org/7", "my-org/8"],
      });
    });
  });

  it("are not taken away while the file has their workflow", async () => {
    const { saves } = await open(
      "一般",
      testConfig({ orchestrator: { ...base, github } }),
    );
    const field = screen.getByLabelText("Orchestrator の GitHub Projects");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    expect(field).toBeInvalid();
    expect(
      screen.getByText(/^my-org\/7 のワークフローがあるのに/u),
    ).toBeVisible();
    expect(saves).toEqual([]);
  });
});

describe("the actions an agent is sent", () => {
  it("lists the person's own actions, and lets them add and remove one", async () => {
    // The membership *is* theirs now: every action has the same trigger — the
    // Issue flow asks which one to start with — so an action somebody adds has
    // somewhere to be chosen from, which is what a fixed set could not offer.
    const { saves } = await open("アクション", testConfig({}));

    expect(selected()).toHaveTextContent("Issue に取り組む");
    fireEvent.click(screen.getByRole("button", { name: "アクションを追加" }));

    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_actions).toHaveLength(2);
    });
    // Generated, not typed: an id is what the file keys the table on, so it is
    // chosen once here and never again.
    expect(saves.at(-1)?.agent_actions[1]?.id).toMatch(
      /^action-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );

    fireEvent.click(screen.getByRole("button", { name: "アクションを削除" }));
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_actions).toHaveLength(1);
    });
  });

  it("keeps an action selected as it moves to another trigger's group", async () => {
    await open("アクション", testConfig({}));
    fireEvent.click(screen.getByRole("button", { name: "アクションを追加" }));
    const name = screen.getByLabelText<HTMLInputElement>("Agent Action の名前");
    expect(name.value).toBe("新しいアクション");
    fireEvent.change(screen.getByLabelText("Agent Action のトリガー"), {
      target: { value: ACTION_TRIGGERS.at(-1) },
    });
    expect(
      screen.getByLabelText<HTMLInputElement>("Agent Action の名前").value,
    ).toBe("新しいアクション");
    expect(
      screen
        .getAllByRole("option")
        .find((one) => one.getAttribute("aria-selected") === "true"),
    ).toHaveTextContent("新しいアクション");
  });

  it("offers to move an action only where its own group has a place for it", async () => {
    const { saves } = await open("アクション", testConfig({}));
    const up = () => screen.getByRole("button", { name: "上に移動" });
    const down = () => screen.getByRole("button", { name: "下に移動" });
    // The only one of its group.
    expect(up()).toBeDisabled();
    expect(down()).toBeDisabled();

    // A second in the group, under the first, and selected.
    fireEvent.click(screen.getByRole("button", { name: "アクションを追加" }));
    expect(up()).toBeEnabled();
    expect(down()).toBeDisabled();

    fireEvent.click(up());
    expect(up()).toBeDisabled();
    expect(down()).toBeEnabled();
    await vi.waitFor(() => {
      expect(
        saves.at(-1)?.agent_actions.map((one) => one.display_name),
      ).toEqual(["新しいアクション", "Issue に取り組む"]);
    });
  });

  it("does not remove one DevHub ships, and says what to do instead", async () => {
    const { saves } = await open("アクション", testConfig({}));
    const remove = screen.getByRole("button", { name: "アクションを削除" });
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute("title", expect.stringContaining("オフ"));
    expect(screen.getByText(/付属のアクションは削除できない/u)).toBeVisible();
    fireEvent.click(remove);
    expect(saves).toEqual([]);
  });

  it("saves the name and the wording", async () => {
    const { saves } = await open("アクション", testConfig({}));

    const name = screen.getByLabelText("Agent Action の名前");
    fireEvent.change(name, { target: { value: "Review it" } });
    fireEvent.blur(name);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_actions[0]?.display_name).toBe("Review it");
    });

    const message = screen.getByLabelText("Agent Action のメッセージ");
    fireEvent.change(message, { target: { value: "review {{ISSUE_URL}}" } });
    fireEvent.blur(message);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_actions[0]?.template).toBe(
        "review {{ISSUE_URL}}",
      );
    });
  });

  /**
   * The tree. What fires an action is spelled in the file now rather than
   * guessed from its id, so "which button is this?" is a question the list can
   * answer — and it answers it once per group instead of once per row.
   */
  it("groups the actions under what fires them", async () => {
    await open("アクション", withCommitAction());
    const headings = within(list())
      .getAllByRole("presentation")
      .map((one) => one.textContent);
    expect(headings).toEqual(["Issue をアサインしたとき", "未コミットの変更"]);
  });

  it("adds a new action under the trigger that is selected", async () => {
    const { saves } = await open("アクション", withCommitAction());
    // The commit action, which is the second row of the tree.
    fireEvent.click(options()[1] as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "アクションを追加" }));
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_actions).toHaveLength(3);
    });
    // Beside the one it was added next to, not at the end of a list whose
    // order spans four triggers.
    expect(saves.at(-1)?.agent_actions[2]?.trigger).toBe("commit");
  });

  it("saves the per-action review toggle", async () => {
    const { saves } = await open("アクション", testConfig({}));
    expect(saves).toHaveLength(0);
    fireEvent.click(screen.getByLabelText("送信前に確認"));
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_actions[0]?.confirm_before_send).toBe(false);
    });
  });

  it("turns an action off rather than deleting the wording", async () => {
    const { saves } = await open("アクション", testConfig({}));
    fireEvent.click(screen.getByLabelText("このアクションを提供"));
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_actions[0]?.enabled).toBe(false);
    });
    expect(saves.at(-1)?.agent_actions[0]?.template.length).toBeGreaterThan(0);
  });

  it("saves whether a Smart Button action is drawn as a button", async () => {
    const { saves } = await open("アクション", withCommitAction());
    fireEvent.click(options()[1] as HTMLElement);
    fireEvent.click(screen.getByLabelText("Smart Buttons として表示"));
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_actions[1]?.button).toBe(false);
    });
    // Still there, and still offered: the Agent actions sheet lists it.
    expect(saves.at(-1)?.agent_actions[1]?.enabled).toBe(true);
  });

  it("has no button switch for an Issue action, which is not a button", async () => {
    await open("アクション", testConfig({}));
    expect(screen.queryByLabelText("Smart Buttons として表示")).toBeNull();
  });

  /**
   * A reset is not a save the page composes: the defaults live in the model,
   * which this page has never read. So it names the settings and main writes them.
   *
   * The way it asks is the way this application asks everything — a `Picker`
   * with as many rows as there are answers and the safe one first, so the row
   * Return takes is the one that keeps what is there. It used to be a pair of
   * push buttons with the destructive one on the right.
   */
  it("asks before resetting the screen, and then asks main to do it", async () => {
    const { resets, saves } = await open("アクション", testConfig({}));
    fireEvent.click(
      screen.getByRole("button", {
        name: "「アクション」の設定をデフォルトに戻す",
      }),
    );
    const question = await screen.findByRole("alertdialog");
    // The answer that changes nothing is the one under Return: the last.
    expect(within(question).getAllByRole("button").at(-1)).toHaveAccessibleName(
      /この設定のままにする/u,
    );
    fireEvent.click(
      within(question).getByRole("button", {
        name: "デフォルトに戻す",
      }),
    );
    await vi.waitFor(() => {
      expect(resets).toEqual([["agent_actions"]]);
    });
    expect(saves).toHaveLength(0);
  });

  it("does not reset when the question is answered with the safe row", async () => {
    const { resets } = await open("アクション", testConfig({}));
    fireEvent.click(
      screen.getByRole("button", {
        name: "「アクション」の設定をデフォルトに戻す",
      }),
    );
    const question = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(question).getByRole("button", { name: /この設定のままにする/u }),
    );
    expect(resets).toHaveLength(0);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  /* The link reads the same on every screen; what it is *about* is in its
     accessible name, because "Reset to defaults" alone does not say which
     defaults and a screen reader has no heading beside it to borrow from. */
  it("offers the same link, named for its screen, on a form screen too", async () => {
    await open("一般", testConfig({}));
    const link = screen.getByRole("button", {
      name: "「一般」の設定をデフォルトに戻す",
    });
    expect(link).toHaveTextContent("デフォルトに戻す");
  });

  // A page a case: each is a whole page drawn, one of them every line of the
  // key table.
  it.each([
    "一般",
    "ワークスペース",
    "エージェント",
    "アクション",
    "キーボード",
    "ターミナル",
    "エディタ",
    "拡張機能",
    "詳細",
  ])(
    "resets the settings the screen has rows for, wherever in the file they are, and no other (%s)",
    async (tab) => {
      const { resets } = await open(tab, testConfig({}));
      fireEvent.click(
        screen.getByRole("button", { name: /をデフォルトに戻す$/u }),
      );
      const question = await screen.findByRole("alertdialog");
      expect(question).toHaveTextContent(`「${tab}」の設定を`);
      fireEvent.click(
        within(question).getByRole("button", { name: "デフォルトに戻す" }),
      );
      await vi.waitFor(() => {
        expect(resets).toHaveLength(1);
      });
      const rows = resets[0]!;
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows).size).toBe(rows.length);
      // Settings there are, which a reset can give a default.
      const defaults = defaultConfig();
      expect(
        rows.reduce(
          (config, row) => withDefault(config, defaults, row),
          defaults,
        ),
      ).toEqual(defaults);
      if (tab === "一般") {
        expect(rows).toEqual(
          expect.arrayContaining([
            "general.notify_sound",
            "appearance.terminal_font_size",
            "agents.claude.model",
            "claude.api_keys",
            "terminal.agent_access",
            "orchestrator.auto_off.enabled",
            "orchestrator.timers",
          ]),
        );
        expect(rows).not.toContain("terminal.history_lines");
      }
      // Not `appearance`, whose rows are on 一般, nor the socket, which has
      // its own question.
      if (tab === "ターミナル")
        expect([...rows].sort()).toEqual([
          "runtimes.tmux_args",
          "terminal.history_lines",
          "terminal.mac_option_is_meta",
          "terminal.remote_clipboard_read",
          "terminal.shell",
        ]);
      if (tab === "詳細")
        expect([...rows].sort()).toEqual(["runtimes.git", "runtimes.op"]);
    },
  );

  /**
   * The identifier is DevHub's, not the person's. It used to be a field on
   * this screen, and changing it wrote a second table under the new key while
   * the old one stayed — one action became two on the next read. The display
   * name is the only name there is to change, so there is nothing here to
   * change the id with and no save can carry a different one.
   */
  it("does not offer the identifier, and never changes one", async () => {
    const { saves } = await open(
      "アクション",
      testConfig({
        agent_actions: [
          {
            id: "implement",
            display_name: "Work on it",
            template: "a",
            confirm_before_send: true,
            trigger: "issue",
            button: false,
            enabled: true,
          },
          {
            id: "review",
            display_name: "Review it",
            template: "b",
            confirm_before_send: true,
            trigger: "issue",
            button: false,
            enabled: true,
          },
        ],
      }),
    );
    expect(screen.queryByLabelText("Agent action identifier")).toBeNull();

    const name = screen.getByLabelText("Agent Action の名前");
    fireEvent.change(name, { target: { value: "Review it too" } });
    fireEvent.blur(name);
    await vi.waitFor(() => {
      expect(saves.at(-1)?.agent_actions[0]?.display_name).toBe(
        "Review it too",
      );
    });
    for (const save of saves) {
      expect(save.agent_actions.map((item) => item.id)).toEqual([
        "implement",
        "review",
      ]);
    }
  });

  it("says which variables the message may use, and what $name does", async () => {
    await open("アクション", testConfig({}));
    const note = screen.getByText(/は送信時に置き換える/u);
    expect(note).toHaveTextContent("{{ISSUE_URL}}");
    expect(note).toHaveTextContent("{{ISSUE_NO}}");
    expect(note).toHaveTextContent(/\$name で始まる行はスキルとして送る/u);
    expect(note).not.toHaveTextContent("値がなく");
  });

  it("names a variable of the message that only another trigger fills, and no text of the person's own", async () => {
    const base = testConfig({});
    await open("アクション", {
      ...base,
      agent_actions: base.agent_actions.map((action) => ({
        ...action,
        template: "{{ISSUE_URL}} {{BRANCH}} {{MINE}}",
      })),
    });
    const note = screen.getByText(/は送信時に置き換える/u);
    expect(note).toHaveTextContent(
      "{{BRANCH}} はこのトリガーでは値がなく、送信前に確認する。",
    );
    expect(note).not.toHaveTextContent("MINE");
  });
});
