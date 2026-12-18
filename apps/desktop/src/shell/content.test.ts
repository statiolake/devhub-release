/**
 * What DevHub says to the person (`docs/design-language.md`, "Content"):
 * one audience, the person at the screen. No CLI form of an answer and no
 * internal code stands in a sentence shown to them.
 *
 * There is no one catalogue of those sentences: they are written where
 * they are raised. What is read here is every string and every text of a
 * component, in Japanese (the UI's language), in the code that draws the
 * UI or raises a notice. What is written for an Agent or for the CLI (the
 * charter, the skill, a member's messages, `devhub --tell`'s usage) is
 * another reader's and is not read.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");

/** Where a sentence the person reads is written. */
const SAID = [
  "shell",
  "settings",
  "taskManager",
  "tokenManager",
  "pageOverlay",
  "web",
  "editor/page",
  "model",
  "main/shell",
];

const JAPANESE = /[぀-ヿ一-鿿]/u;

/** `devhub pane asks`, `devhub --tell open`: the CLI's form of an answer. */
const CLI_FORM = /devhub (?:--)?[a-z]{2,}/u;
/** `(retired_key)`, `（max_running）`: an internal code in brackets. */
const CODE = /[（(][a-z]+(?:_[a-z0-9]+)+[)）]/u;

function faults(source: string): string[] {
  const text = source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/^\s*\/\/.*$/gmu, "");
  return [
    ...text.matchAll(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|>[^<>{}\n]+</gu),
  ]
    .map((one) => one[0])
    .filter(
      (said) => JAPANESE.test(said) && (CLI_FORM.test(said) || CODE.test(said)),
    );
}

/**
 * The sentences that still hold one, by file, counted: each is an open
 * line of `docs/design/checklist.md`. A count is exact; whoever rewrites a
 * sentence lowers its file's number (and deletes the entry at none). No
 * entry is added and no number raised.
 */
const TOLERATED: Readonly<Record<string, number>> = {
  // 再開可能: … (devhub --tell agent resume …)
  "shell/components/sidebar/Sidebar.tsx": 1,
  // 自動で Off（auto_off）
  "shell/agents/OrchestratorDelivery.tsx": 1,
  // A key written in plain text: the rule's sentence names the CLI.
  "settings/errorMessage.ts": 1,
  // (quick_text); キーを追加する（pbpaste | devhub --tell secrets set …）
  "settings/sections.tsx": 1,
  // `QUEUED_TITLE`: 実行枠（max_running）
  "model/taskState.ts": 1,
  // The retired `usage.threshold`: … は `devhub --tell usage` で読めます
  "model/config.ts": 1,
};

/** Written for an Agent to read, though it lies beside what the UI says. */
const FOR_AGENTS = [
  // The settings' key reference: the /devhub-config skill's (configSkill.ts).
  "model/configReference.ts",
  "model/injectedTexts.ts",
  "model/orchestratorPermissions.ts",
  // `devhub --tell`'s refusals for a Workspace not found.
  "model/workspaceNames.ts",
  "model/ruleCards.ts",
];

describe("what DevHub says to the person", () => {
  it("holds no CLI form and no internal code", () => {
    const wrong: string[] = [];
    const seen = new Set<string>();
    for (const dir of SAID)
      for (const name of readdirSync(join(SRC, dir), {
        recursive: true,
        encoding: "utf8",
      })) {
        const file = `${dir}/${name}`;
        if (
          !/\.tsx?$/u.test(name) ||
          /\.(?:test|fixture)\./u.test(name) ||
          FOR_AGENTS.includes(file)
        )
          continue;
        const found = faults(readFileSync(join(SRC, file), "utf8"));
        const allowed = TOLERATED[file] ?? 0;
        seen.add(file);
        if (found.length !== allowed)
          wrong.push(
            `${file} holds ${String(found.length)}, its number is ${String(allowed)}:\n  ${found.join("\n  ")}`,
          );
      }
    for (const file of Object.keys(TOLERATED))
      expect(seen, `${file} is not read`).toContain(file);
    expect(wrong).toEqual([]);
  });

  it("the guard sees what it guards", () => {
    expect(
      faults(
        'const a = "設定を開けません (retired_key)"; const b = `devhub pane asks で確認`; const c = <p>実行枠（max_running）の空き待ち</p>; const d = "devhub pane asks"; const e = "保存しました";',
      ),
    ).toEqual([
      '"設定を開けません (retired_key)"',
      "`devhub pane asks で確認`",
      ">実行枠（max_running）の空き待ち<",
    ]);
  });
});
