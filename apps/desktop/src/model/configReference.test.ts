import { describe, expect, it } from "vitest";
import {
  configDocument,
  defaultConfig,
  interpretConfig,
  parseConfigText,
} from "./config.js";
import { closedPermissions, PERMISSION_KEYS } from "./configPermissions.js";
import { REFUSED_KEYS } from "./retiredKeys.js";
import { declaredAt } from "./configTables/declare.js";
import { SETTINGS_FILE } from "./configTables/index.js";
import { observeConfigKeys } from "./configTables/fileValues.js";
import { ACTION_TRIGGERS } from "./agentActions.js";
import { configKeyReferences } from "./configReference.js";
import { configSkillText } from "../main/agent/configSkill.js";
import { checkSettingsText, settingsCheckMessage } from "./configReading.js";

/** What each `[]` entry needs besides the key under test, and what each `*` is. */
function contextFor(
  key: string,
  example: string | undefined,
): {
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
            : parts[0] === "language"
              ? "go"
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
    base = {
      command: ["ls"],
      languages: ["rust"],
      // `version` is a package's, and so is a server with no command.
      ...(/\.(?:version|command)$/u.test(key) ? { package: "ls" } : {}),
      // `root_required` needs a marker.
      ...(key.endsWith(".root_required")
        ? { root_markers: ["deno.json"] }
        : {}),
    };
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
  else if (key === "orchestrator.github.workflows")
    base = { projects: ["my-org/7"] };
  // It must name one of the workflows: the workflows key's own example.
  else if (key === "orchestrator.github.default_workflow")
    base = {
      projects: ["my-org/7"],
      workflows: (
        parseConfigText(
          `x = ${configKeyReferences().find((entry) => entry.key === "orchestrator.github.workflows")!.example}`,
        ) as { x: unknown }
      ).x,
    };
  else if (key.startsWith("keybindings[]."))
    base =
      // `keys` has to be given what it presses; without arguments, another.
      leaf === "args" && example !== undefined && example !== "[]"
        ? { keys: ">", in: "visual", command: "keys" }
        : { keys: "<D-q><D-j>", in: "global", command: "show_terminal" };
  else if (key.startsWith("orchestrator.timers[]."))
    base = { name: "t", interval: "30m" };
  // An entry is a key or a file: the others need a key beside them.
  else if (key.startsWith("ssh.keys[].") && leaf !== "key" && leaf !== "file")
    base = { key: "devhub://ssh/deploy" };
  return { path, base };
}

/** A file with `key` saying `example`; undefined: everything but the key. */
function documentWith(
  key: string,
  example: string | undefined,
): Record<string, unknown> {
  const value =
    example === undefined
      ? undefined
      : (parseConfigText(`x = ${example}`) as { x: unknown }).x;
  const { path, base } = contextFor(key, example);
  // Every file says its shape; DevHub refuses one that does not.
  const document: Record<string, unknown> = { version: 4 };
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
  const last = cursor as Record<string | number, unknown>;
  if (value === undefined) delete last[path[parentDepth]!];
  else last[path[parentDepth]!] = value;
  return document;
}

/** A path the parser checks, in the reference's spelling. */
function normalized(prefix: string): string {
  const plain = prefix.replace(/\[\d+\]/gu, "[]");
  if (plain.startsWith("themes.")) return "themes.*";
  if (plain.startsWith("editor.language_servers."))
    return "editor.language_servers.*";
  if (plain.startsWith("extensions.")) return "extensions.*";
  if (plain.startsWith("language."))
    return plain.replace(/^language\.[^.]+/u, "language.*");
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
    for (const entry of entries) {
      if (entry.default === undefined) continue;
      // The one key every file has to say: what is stated is what DevHub writes.
      if (entry.key === "version") {
        expect(() =>
          interpretConfig(documentWith("version", undefined)),
        ).toThrow("unsupported_version");
        continue;
      }
      expect(
        interpretConfig(documentWith(entry.key, entry.default)),
        entry.key,
      ).toEqual(interpretConfig(documentWith(entry.key, undefined)));
    }
    // Without its table either, for a key of a table that is always there.
    const defaults = defaultConfig();
    for (const { key, default: stated } of entries)
      if (stated !== undefined && !/\[\]|\*/u.test(key))
        expect(interpretConfig(documentWith(key, stated)), key).toEqual(
          defaults,
        );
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
    for (const [prefix, keys] of allowed)
      for (const key of keys)
        real.add(prefix === "" ? key : `${prefix}.${key}`);
    const text = configSkillText("/x/bin/devhub");
    // The triggers are names, like a theme's: said in the skill's prose.
    for (const trigger of ACTION_TRIGGERS) expect(text).toContain(trigger);
    const whole = entries
      .filter(({ key }) => {
        const one = declaredAt(SETTINGS_FILE, key.split("."));
        return one !== undefined && "each" in one && !("schema" in one.each);
      })
      .map(({ key }) => key);
    const undocumented = [...real].filter(
      (key) =>
        !documented.has(key) &&
        // A table is documented by its keys.
        ![...documented].some(
          (one) => one.startsWith(`${key}.`) || one.startsWith(`${key}[].`),
        ) &&
        // What is in a value said whole, in one entry, is said there.
        !whole.some((one) => key.startsWith(`${one}.`)),
    );
    expect(undocumented).toEqual([]);
    const unknown = [...documented].filter((key) => !real.has(key));
    expect(unknown).toEqual([]);
  });

  it("says what a setting does once: its row's help after what only an Agent needs, its unit as its type", () => {
    const said = (key: string) => entries.find((one) => one.key === key)!;
    expect(said("general.notice_seconds")).toMatchObject({
      type: "number >= 0（秒）",
      means:
        "DevHub 自身の通知はこの時間がたつと通知の一覧にしまわれる。0 なら閉じるまで表示する。",
    });
    expect(said("appearance.title_bar").means).toBe(
      "ウインドウにタイトルバーを描くか。shown: 表示、hidden: 非表示。次回の起動時に反映。",
    );
    for (const { key, means } of entries) {
      expect(means, key).not.toBe("");
      const sentences = means.split(/(?<=。)/u);
      expect(new Set(sentences).size, key).toBe(sentences.length);
    }
  });

  it("has every permission among its keys, each saying what a value DevHub cannot read gives", () => {
    // A line of the parser's list that names no key the file takes closes
    // nothing: the key it meant would read as its default.
    // Each line's strictest value, as the notice writes it (`key = value`).
    const strictest = new Set(
      closedPermissions()
        .split("、")
        .map((one) => one.slice(0, one.indexOf(" = "))),
    );
    for (const key of PERMISSION_KEYS) {
      const entry = entries.find((one) => one.key === key);
      expect(entry, key).toBeDefined();
      expect(entry?.means, key).toContain("値を読み取れないあいだは");
      expect(strictest.has(key), key).toBe(true);
    }
    const text = configSkillText("/x/bin/devhub");
    for (const key of PERMISSION_KEYS) expect(text).toContain(`${key} = `);
  });

  it("is what the skill says, with every key refused by name", () => {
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
    for (const key of Object.keys(REFUSED_KEYS))
      expect(text).toContain(`\`${key.replaceAll("*", "<name>")}\``);
    expect(text).toContain('"/x/bin/devhub" --tell settings check');
  });

  it("shows the lane lists' replacement, workflow states, in one example block the check passes", () => {
    const text = configSkillText("/x/bin/devhub");
    const block = /```toml\n(\[orchestrator\.github\][\s\S]*?)```/u.exec(
      text,
    )?.[1];
    expect(block).toBeDefined();
    expect(block).toContain('work = "waiting"');
    expect(block).toContain('work = "paused"');
    expect(block).not.toContain("_lanes");
    expect(checkSettingsText(`version = 4\n${block!}`)).toMatchObject({
      ok: true,
    });
  });

  it("refuses the lane lists in the check, naming the workflow state that replaces each", () => {
    for (const [key, place, work] of [
      ["blocked_lanes", "orchestrator.github", "waiting"],
      ["quiet_lanes", "orchestrator.github", "paused"],
      ["blocking_lanes", "orchestrator.github", "waiting"],
      ["blocked_lanes", "orchestrator", "waiting"],
      ["blocking_lanes", "orchestrator", "waiting"],
    ] as const)
      expect(
        checkSettingsText(
          `version = 4\n[${place}]\n${key} = [{ project = "my-org/7", status = "Blocked" }]\n`,
        ).leftOut?.[0],
      ).toMatch(
        new RegExp(
          `^${place.replace(".", "\\.")}\\.${key} の内容は別の場所に移りました。Project のワークフローに置き換わりました。.*work = "${work}".*（retired_key）$`,
          "u",
        ),
      );
    expect(
      checkSettingsText(
        'version = 4\n[orchestrator]\nin_progress_lane = "Doing"\n',
      ).leftOut?.[0],
    ).toMatch(
      /^orchestrator\.in_progress_lane .*DevHub はもうカードを動かしません.*（retired_key）$/u,
    );
    expect(
      checkSettingsText(
        'version = 4\n[orchestrator.github]\nin_progress_lanes = [{ project = "my-org/7", status = "In Progress" }]\n',
      ).leftOut?.[0],
    ).toMatch(
      /^orchestrator\.github\.in_progress_lanes .*DevHub はもうカードを動かさない.*（retired_key）$/u,
    );
  });

  it("says under [orchestrator] that DevHub owns orchestration and the root's skill only adds domain knowledge", () => {
    const text = configSkillText("/x/bin/devhub");
    const section = text.slice(text.indexOf("### [orchestrator] "));
    const note = section.split("\n")[1]!;
    expect(note).toContain("Orchestrator の動き方（その憲章）は DevHub のもの");
    expect(note).toContain("足すのはチームの知識だけ");
    expect(note).toContain("レーン");
    expect(note).toContain("/devhub-orchestrator");
  });
});

describe("settings check", () => {
  it("passes the defaults, refuses a bad value and a retired key", () => {
    expect(checkSettingsText("version = 4\n")).toEqual({ ok: true });
    expect(checkSettingsText("").problem).toBe(
      "version: この DevHub が読めないスキーマバージョンが書かれています。（unsupported_version）",
    );
    // A bad value is that entry left out, the rest read.
    expect(
      checkSettingsText('version = 4\n[appearance]\nmode = "dim"\n'),
    ).toEqual({
      ok: false,
      leftOut: [
        'appearance.mode: 書けるのは "auto"、"light"、"dark" のいずれかです。（invalid_appearance）',
      ],
    });
    // A retired key is refused by name, saying why it went and what to do.
    expect(
      checkSettingsText('version = 4\n[general]\neditor = "code"\n')
        .leftOut?.[0],
    ).toMatch(
      /^general\.editor は使われなくなりました。.*このキーは削除してください。（retired_key）$/u,
    );
    // Not TOML: the file whole, with its line.
    const unread = checkSettingsText("[general\n");
    expect(unread.ok).toBe(false);
    expect(unread.problem).toMatch(
      /^\d+ 行目、\d+ 列目: TOML として正しくないため.*（parse）$/u,
    );
  });

  it("prints each entry left out and that the rest is read, or the file not read and that it is not written", () => {
    expect(
      settingsCheckMessage("settings.toml", {
        ok: false,
        leftOut: ["unknown_key (general.colour)"],
      }),
    ).toBe(
      "settings.toml: 次の項目は読み込めないため使いません。ほかの設定はそのまま読み込みます:\n- unknown_key (general.colour)",
    );
    const unread = settingsCheckMessage("settings.toml", {
      ok: false,
      problem: "parse (2 行目、1 列目)",
    });
    expect(unread).toContain("ファイルは書き換えません。");
    // What is in force before a file has been read: not the defaults alone.
    expect(unread).toContain(
      "許可にあたる設定は、デフォルトではなく、いちばん厳しい値にします: terminal.remote_clipboard_read = false",
    );
  });
});
