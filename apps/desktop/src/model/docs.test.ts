/**
 * The tables of the documents that name what a declaration holds, against
 * the declaration: a document says what each thing is for, in its own
 * words, and may not leave one out, keep one that is gone, or say another
 * scope, grant or command than the code has.
 */

import { SECRET_VARIABLE_NAMES } from "./profileSecrets.js";
import { STATE_FILE } from "./stateFile.js";
import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACTION_TRIGGERS,
  ACTION_VARIABLES,
  BUILT_IN_ACTIONS,
} from "./agentActions.js";
import { ANY_ENTRY, ANY_NAME, settingsOf } from "./configTables/declare.js";
import { SETTINGS_FILE } from "./configTables/index.js";
import { DEVHUB_LINK_FORMS } from "./devhubLink.js";
import {
  coded,
  isDocument,
  table,
  textAt,
  trackedFiles,
  under,
} from "./documents.testKit.js";
import { GRANT_LIST } from "./grants.js";
import { THEME_ENV } from "./publishedTheme.js";
import { namedRefProblem, secretSourceProblem } from "./secretRef.js";
import { editorSetting } from "./editorSettings.js";
import {
  CAPABILITIES,
  HOST_SENSITIVE,
  UI_ONLY,
  isCapability,
} from "./extensions/capabilities.js";
import { parseManifest } from "./extensions/manifestCheck.js";
import {
  command,
  manifest,
  nodeFlags,
  page,
  server,
  taskEntry,
} from "./extensions/manifestShape.js";
import { defaultBindings } from "./keybindings.js";
import { PLATFORMS } from "./keyNotation.js";
import { parseKeys, printKeys } from "./vimKeys.js";
import { ARCHIVE_FILE } from "./archive.js";
import { TASKS_FILE } from "./tasksFile.js";
import {
  STATE_FILES,
  STATE_FOLDERS,
  USER_DATA_FILES,
} from "../main/storage/recordFiles.js";
import { UNSENT_FILE, UNSENT_PICTURES } from "../main/drafts/drafts.js";
import { OWNER_FILE, OWNER_MACHINE_FILE } from "../main/terminal/owner.js";

describe("a manifest in docs/extensions.md", () => {
  const section = under("docs/extensions.md", "### What an extension is").split(
    "\n### ",
  )[0] as string;

  it("is one DevHub takes, with no key it does not read", () => {
    const example = /```json\n(.*?)```/su.exec(section)?.[1] ?? "";
    const result = parseManifest(example);
    expect(result.kind === "ok" ? result.value.unread : result.refusal).toEqual(
      [],
    );
  });

  it("is told of every key the declaration has", () => {
    const code = (section.match(/```.*?```|`[^`]+`/gsu) ?? []).join("\n");
    const records = { manifest, page, command, taskEntry, nodeFlags, server };
    for (const [name, { keys }] of Object.entries(records))
      for (const key of keys)
        expect(code, `${name}'s ${key}`).toMatch(
          new RegExp(`\\b${key}\\b`, "u"),
        );
  });
});

describe("the documents' tables", () => {
  it("name every capability, and how a remote part gets it (docs/extensions.md)", () => {
    const rows = table("docs/extensions.md", "#### Capabilities", "Capability");
    const said = rows.flatMap(([names = "", , local, remote]) =>
      coded(names).map((name) => ({ name, local, remote })),
    );
    expect(said.map((one) => one.name)).toEqual([...CAPABILITIES]);
    for (const { name, local, remote } of said) {
      if (!isCapability(name)) continue;
      expect(local, name).toBe("at approval");
      expect(remote, name).toBe(
        UI_ONLY.has(name)
          ? "—"
          : HOST_SENSITIVE.has(name)
            ? "per-host grant"
            : "at approval",
      );
    }
  });

  it("name every file DevHub keeps for itself, † in the user data folder itself (docs/state-files.md)", () => {
    const said = table(
      "docs/state-files.md",
      "## Which file is written when",
      "File",
    ).flatMap(([files = ""]) =>
      coded(files).map((name) => ({ name, own: files.endsWith("†") })),
    );
    const plain = (own: boolean) =>
      said
        .filter((one) => one.own === own && !within(one.name))
        .map((one) => one.name)
        .toSorted();
    const folders = [...Object.values(STATE_FOLDERS), UNSENT_PICTURES];
    // One in a folder of its own is named by what it is of.
    const within = (name: string) =>
      folders.find((folder) => name.startsWith(`${folder}/`));
    expect(plain(false)).toEqual(
      [
        ...Object.values(STATE_FILES),
        TASKS_FILE,
        ARCHIVE_FILE,
        UNSENT_FILE,
      ].toSorted(),
    );
    expect(plain(true)).toEqual(
      [
        ...Object.values(USER_DATA_FILES),
        OWNER_FILE,
        OWNER_MACHINE_FILE,
      ].toSorted(),
    );
    expect(new Set(said.flatMap(({ name }) => within(name) ?? []))).toEqual(
      new Set(folders),
    );
  });

  it("say why the state itself is not among them (docs/state-files.md)", () => {
    expect(
      under("docs/state-files.md", "## Which file is written when"),
    ).toContain(`- \`${STATE_FILE}\` (`);
  });

  it("name every trigger of an action, its variables and what ships for it (docs/agent-gui.md)", () => {
    expect(
      table(
        "docs/agent-gui.md",
        "## Agent actions and Smart Buttons",
        "Trigger",
      ).map(([trigger = "", , variables = "", ships]) => [
        coded(trigger),
        coded(variables),
        ships,
      ]),
    ).toEqual(
      ACTION_TRIGGERS.map((trigger) => [
        [trigger],
        ACTION_VARIABLES[trigger],
        BUILT_IN_ACTIONS.filter((one) => one.trigger === trigger)
          .map((one) => one.display_name)
          .join(", "),
      ]),
    );
  });

  it("name every form of a devhub: link (docs/orchestrator.md)", () => {
    // What a place in a form is called is each one's own words.
    const form = (written: string) =>
      written.replace(/<[^>]*>/gu, "<>").replace(/:[^:[\]<>]+(?=[[\]])/gu, ":");
    expect(
      table("docs/orchestrator.md", "### Links: `devhub:`", "link").flatMap(
        ([link = ""]) => coded(link).map(form),
      ),
    ).toEqual(DEVHUB_LINK_FORMS.map(form));
  });

  it("name every grant of the browser (docs/browser.md)", () => {
    expect(
      table("docs/browser.md", "## What an Agent may do", "Grant").map(
        ([grant]) => grant,
      ),
    ).toEqual(
      GRANT_LIST.filter((one) => one.group === "browser").map(
        ({ grant, label }) => `**${label}** (\`${grant}\`)`,
      ),
    );
  });

  it("name every variable a pane has of the theme (docs/window-and-pages.md)", () => {
    expect(
      table(
        "docs/window-and-pages.md",
        "### Terminal programs",
        "Variable",
      ).flatMap(([variable = ""]) => coded(variable)),
    ).toEqual(Object.values(THEME_ENV));
  });

  it("name every setting that takes a secret's reference or a source of them (docs/secrets.md)", () => {
    const names = (example: unknown) =>
      [example]
        .flat()
        .some(
          (one) =>
            typeof one === "string" &&
            (namedRefProblem(one) === undefined ||
              secretSourceProblem(one) === undefined),
        );
    const spelt = settingsOf(SETTINGS_FILE)
      .filter(([, { example }]) => names(example))
      .map(([path]) => {
        const keys = path.at(-1) === ANY_NAME ? path.slice(0, -1) : path;
        const header = keys
          .slice(0, -1)
          .filter((key) => key !== ANY_ENTRY)
          .map((key) => (key === ANY_NAME ? '"o/r"' : key))
          .join(".");
        return `${keys.includes(ANY_ENTRY) ? `[[${header}]]` : `[${header}]`} ${keys.at(-1)!}`;
      });
    expect(
      table("docs/secrets.md", "## References", "setting")
        .flatMap(([name = ""]) => coded(name))
        .toSorted(),
    ).toEqual(spelt.toSorted());
  });

  it("give each Vim option's setting with the scopes it has (docs/editor.md)", () => {
    const rows = table(
      "docs/editor.md",
      "### From Vim's option names",
      "Vim option (short)",
    );
    for (const [, setting = "", scopes = ""] of rows) {
      const names = coded(setting).filter((one) => one.startsWith("editor."));
      for (const name of names) {
        expect(
          scopes.replace(/ \(.*$/u, "").split(", "),
          `${name}'s scopes`,
        ).toEqual(editorSetting(name)?.scopes);
      }
    }
  });

  it("name every key after the prefix and its command (docs/keybindings.md)", () => {
    const said = new Map<string, string>();
    for (const [keys = "", , command = ""] of table(
      "docs/keybindings.md",
      "### Only the prefix",
      "Key",
      "Does",
    )) {
      const named = keys === "`0`–`9`" ? [..."0123456789"] : coded(keys);
      for (const key of named) said.set(printKeys(parseKeys(key)), command);
    }
    for (const platform of PLATFORMS) {
      const bound = defaultBindings(platform).filter(
        (one) => one.place === "global",
      );
      for (const { keys } of bound) {
        // One stroke after the prefix: no family of keys under a letter.
        expect(keys[0], printKeys(keys)).toBe("<D-q>");
        expect(keys.length, printKeys(keys)).toBe(2);
      }
      const strokes = bound.map((one) => printKeys(one.keys.slice(1)));
      expect(strokes.toSorted(), platform).toEqual([...said.keys()].toSorted());
      for (const [index, { command, args }] of bound.entries()) {
        const stroke = strokes[index] as string;
        expect(said.get(stroke), stroke).toContain(
          command.startsWith("select_entry_")
            ? "select_entry_<n>"
            : [command, ...args.slice(0, 1)].join(" "),
        );
      }
    }
  });
});

/** What a document names in backquotes that is not DevHub's to have, and what it is. */
const ELSEWHERE: Readonly<Record<string, readonly string[]>> = {
  "another product's file": [
    "antigravity-acp/agent.json",
    "api/references/theme-color.md",
    "app-server-protocol/schema/typescript/v2/ThreadRevertParams.ts",
    "codex-rs/app-server/README.md",
    "hscontrol/noise.go",
    "internal/lsp/language_id.go",
    "lib/browser/api/web-contents.ts",
    "models/README.md",
    "schema/v1/schema.json",
    "templates/goals/continuation.md",
  ],
  "a file DevHub writes": [
    "extensions/lock.json",
    "language-servers/lock.json",
    "language-servers/registry/current.json",
    "registry/current.json",
  ],
  "an example": ["apps/x/y.ts", "src/a.ts"],
  "another program's word": [
    "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
    "ROW_DATA_HYPERLINK",
    "SCM_RIGHTS",
    "TASK_VM_INFO",
    "UV_INDEX_URL",
  ],
};

describe("a name of the code in a document", () => {
  const files = trackedFiles();
  const elsewhere = Object.values(ELSEWHERE).flat();
  /** The key rule's exceptions, which the code has as a word and an ending. */
  const notKeys = Object.entries(SECRET_VARIABLE_NAMES.endings).flatMap(
    ([ending, before]) => before.map((word) => `${word}_${ending}`),
  );

  /** A file by its path, or by the end of it, and a constant; a folder that begins with a dot is somebody's project's. */
  const FILE =
    /^(?!\.)([\w.@-]+(?:\/[\w.@-]+)+\.(?:tsx?|go|py|sh|mjs|cjs|md|json|css|toml))(?::\d+)?$/u;
  const CONSTANT = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u;
  const named = files.filter(isDocument).flatMap((document) =>
    textAt(document)
      .split("\n")
      .flatMap((line, at) =>
        coded(line).flatMap((name) => {
          const file = FILE.exec(name)?.[1];
          return file !== undefined || CONSTANT.test(name)
            ? [
                {
                  document,
                  at: at + 1,
                  name: file ?? name,
                  file: file !== undefined,
                },
              ]
            : [];
        }),
      ),
  );

  it("is there", () => {
    const constants = new Set(
      files
        .filter(
          (path) =>
            /\.(?:tsx?|mjs|cjs|go|py|sh|css|ya?ml|patch)$/u.test(path) &&
            // The names it is not to find are written here.
            !path.endsWith("/model/docs.test.ts"),
        )
        .flatMap(
          (path) =>
            textAt(path).match(
              /(?<!\w)[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?!\w)/gu,
            ) ?? [],
        ),
    );
    const ends = new Set(
      files.flatMap((path) => {
        const steps = path.split("/");
        return steps.map((_, from) => steps.slice(from).join("/"));
      }),
    );
    expect(
      named
        .filter(({ document, name, file }) =>
          file
            ? !ends.has(name) &&
              !ends.has(posix.join(posix.dirname(document), name))
            : !constants.has(name),
        )
        .filter(({ name }) => ![...elsewhere, ...notKeys].includes(name))
        .map(({ document, at, name }) => `${document}:${String(at)}: ${name}`),
    ).toEqual([]);
    // The names are found at all.
    expect(named.length).toBeGreaterThan(1000);
  });

  it("is let be only where a document still has it", () => {
    const said = new Set(named.map((one) => one.name));
    expect(elsewhere.filter((name) => !said.has(name))).toEqual([]);
  });
});
