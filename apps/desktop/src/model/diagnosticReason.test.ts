/**
 * What is said of a setting DevHub does not take, once for everyone who reads
 * it: the rule, or what the checker says of the value itself.
 */

import { settingsRefused } from "./requestRefusals.js";
import { describe, expect, it } from "vitest";
import { ConfigError, type ValidationCode } from "./configError.js";
import { checkSettingsText } from "./configReading.js";
import { settingsOf } from "./configTables/declare.js";
import { SETTINGS_FILE } from "./configTables/index.js";
import {
  diagnosticReason,
  diagnosticText,
  ruleMessage,
} from "./diagnosticReason.js";

/** Written out as a record, so that a code added is one added here. */
const EVERY: Readonly<Record<ValidationCode, true>> = {
  io: true,
  gone: true,
  state_unavailable: true,
  invalid_utf8: true,
  parse: true,
  missing_required_field: true,
  unknown_key: true,
  invalid_type: true,
  unsupported_version: true,
  invalid_string: true,
  invalid_id: true,
  duplicate_identity: true,
  reserved_profile_id: true,
  invalid_runtime: true,
  invalid_socket_name: true,
  forbidden_tmux_argument: true,
  invalid_appearance: true,
  invalid_theme: true,
  invalid_mac_option_is_meta: true,
  invalid_language_server: true,
  invalid_extension: true,
  invalid_voice_model: true,
  invalid_web_host: true,
  invalid_claude: true,
  invalid_cli_default: true,
  invalid_ask_command: true,
  invalid_keybinding: true,
  unknown_command: true,
  invalid_font_family: true,
  invalid_workspace_path: true,
  invalid_workspace_depth: true,
  invalid_workspace_kind: true,
  invalid_date_template: true,
  invalid_scratch_daily: true,
  invalid_project_directory: true,
  invalid_resume_message: true,
  invalid_orchestrator: true,
  retired_key: true,
  invalid_orchestrator_purpose: true,
  invalid_orchestrator_text: true,
  ambiguous_date_token: true,
  invalid_exclusion: true,
  invalid_command: true,
  invalid_timeout: true,
  invalid_profile: true,
  invalid_profile_kind: true,
  invalid_environment_key: true,
  invalid_profile_secret: true,
  invalid_secret_reference: true,
  invalid_ssh: true,
  plaintext_secret: true,
  plaintext_mark_in_file: true,
  unread_content: true,
  conflict: true,
  serialization: true,
};
const CODES = Object.keys(EVERY) as readonly ValidationCode[];

describe("a rule of the settings", () => {
  it("states a rule for every diagnostic there is", () => {
    for (const code of CODES) {
      const rule = ruleMessage(code);
      // A sentence, not a paraphrase of the code: it has to tell somebody what
      // would have been right.
      expect(rule.length, code).toBeGreaterThan(20);
      expect(rule, code).not.toContain(code);
    }
  });

  it("says what each setting refused by the code takes, as it is declared", () => {
    const claude = ruleMessage("invalid_claude");
    expect(claude).toContain(
      "`api_switch_weekly_percent` は 1 から 100 までの整数",
    );
    expect(claude).toContain("`api_monthly_limit_usd` は 0 以上の数値");
    expect(claude).toContain("`accounts` は");
    expect(claude).toContain("`api_keys` は");
    const start = ruleMessage("invalid_cli_default");
    expect(start).toContain("`[agents.claude]` の `model` は");
    expect(start).toContain('"read-only"、"auto"、"full-access" のいずれか');
    expect(start).toContain("`[agents.antigravity]` の `mode` は");
    expect(ruleMessage("invalid_appearance")).toContain(
      "`terminal_font_size` は 9 から 24 までの数値",
    );
  });

  it("names no key of a declared table that is not there", () => {
    const declared = settingsOf(SETTINGS_FILE).map(([path]) => path.join("."));
    const tables = Object.keys(SETTINGS_FILE.keys);
    for (const code of CODES)
      for (const [name] of ruleMessage(code).matchAll(
        /\b[a-z_]+(?:\.[a-z_]+)+\b/gu,
      )) {
        if (!tables.includes(name.split(".")[0])) continue;
        expect(
          declared.some((path) => path === name || path.startsWith(`${name}.`)),
          `${code}: ${name}`,
        ).toBe(true);
      }
    expect(ruleMessage("invalid_ssh")).not.toContain("agent");
  });
});

describe("a diagnostic", () => {
  const RUNTIME = { code: "invalid_type", path: ["general", "x"] } as const;

  it("is said in the same words by the refusal, the check of a file and main's notice", () => {
    const text = "version = 4\n[appearance]\nterminal_font_size = 200\n";
    const [line] = checkSettingsText(text).leftOut ?? [];
    const said =
      "appearance.terminal_font_size: 書けるのは 9 から 24 までの数値です。";
    expect(line).toBe(`${said}（invalid_appearance）`);
    const diagnostic = {
      code: "invalid_appearance",
      path: ["appearance", "terminal_font_size"],
      hint: "書けるのは 9 から 24 までの数値です。",
    } as const;
    const refusal = new ConfigError(diagnostic);
    expect(refusal.shown).toBe(said);
    expect(refusal.message).toBe(`${said}（CONFIG_invalid_appearance）`);
    expect(settingsRefused("/x/settings.toml", diagnostic, "").detail).toBe(
      `/x/settings.toml: ${said}`,
    );
  });

  it("is what the checker says where that is whole, else the rule and the reason", () => {
    expect(
      diagnosticReason({ ...RUNTIME, hint: "配列で書いてください。" }),
    ).toBe("配列で書いてください。");
    expect(diagnosticReason({ ...RUNTIME, hint: "フォルダです" })).toBe(
      `${ruleMessage("invalid_type")}フォルダです。`,
    );
    expect(diagnosticReason(RUNTIME)).toBe(ruleMessage("invalid_type"));
  });

  it("says where it is: the key, the line, or both", () => {
    const location = { line: 3, column: 7 };
    const rule = ruleMessage("invalid_type");
    expect(diagnosticText(RUNTIME)).toBe(`general.x: ${rule}`);
    expect(diagnosticText({ code: "invalid_type", location })).toBe(
      `3 行目、7 列目: ${rule}`,
    );
    expect(diagnosticText({ ...RUNTIME, location })).toBe(
      `general.x（3 行目、7 列目）: ${rule}`,
    );
  });

  it("names the key in no rule: its row says which it is, and the key is before it elsewhere", () => {
    for (const text of [
      "[orchestrator]\nmax_running = 50",
      "[orchestrator]\nsaving_threshold = 0",
      '[orchestrator]\nroot = "x"',
      '[scratch]\ndaily = "x"',
      '[terminal]\nagent_access = "off"',
      '[appearance]\ntheme = "light:x"',
    ]) {
      const [table, key] = /^\[(\w+)\]\n(\w+)/u.exec(text)!.slice(1);
      const said = checkSettingsText(`version = 4\n${text}\n`).leftOut?.[0];
      expect(said?.split(`${table!}.${key!}`), said).toHaveLength(2);
    }
  });

  it("names the capability an extension's host does not have, and the key of `[orchestrator]` alone", () => {
    const of = (text: string) =>
      checkSettingsText(`version = 4\n${text}\n`).leftOut?.[0];
    expect(
      of('[extensions."me/a"]\nversion = "v1"\nhosts = { h = ["zz"] }'),
    ).toMatch(/^extensions\."me\/a"\.hosts\.h: "zz" という機能はありません。/u);
    expect(of('[orchestrator]\neffort = "x"')).toBe(
      'orchestrator.effort: 書けるのは "low"、"medium"、"high"、"xhigh"、"max" のいずれかです。（invalid_orchestrator）',
    );
    const threshold = of("[orchestrator]\nsaving_threshold = 0");
    expect(threshold).toContain("1 から 100 までの整数");
    expect(threshold).not.toContain("max_running");
  });
});
