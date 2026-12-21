/**
 * A refused save always says which field, what the rule was, and what DevHub
 * called it.
 *
 * This has regressed twice. Once to "that value is not one DevHub can use" with
 * no field at all, and once to a bare TOML path with no rule — both times
 * because a diagnostic arrived that the message builder had no case for and
 * fell through to a sentence that says nothing. The point of these tests is
 * that no such fall-through exists any more: every code in the wire's own list
 * is walked here, with a synthetic diagnostic, and every one of them has to
 * produce a sentence carrying the code.
 *
 * The corpus is the wire type's list, written out. That is on purpose — it has
 * to be the thing that fails when a code is added, and a list derived from the
 * implementation could never fail.
 */

import { describe, expect, it } from "vitest";
import {
  SETTINGS_FILE_NAME,
  type SettingsDiagnosticCodeWire,
} from "../ipc/settings";
import {
  errorMessage,
  fileDiagnosticMessage,
  leftOutMessage,
  ruleMessage,
} from "./errorMessage";

const CODES: readonly SettingsDiagnosticCodeWire[] = [
  "io",
  "state_unavailable",
  "invalid_utf8",
  "parse",
  "missing_required_field",
  "unknown_key",
  "retired_key",
  "invalid_type",
  "unsupported_version",
  "invalid_string",
  "invalid_id",
  "duplicate_identity",
  "invalid_runtime",
  "invalid_socket_name",
  "forbidden_tmux_argument",
  "invalid_appearance",
  "invalid_mac_option_is_meta",
  "invalid_language_server",
  "invalid_extension",
  "invalid_font_family",
  "invalid_workspace_path",
  "invalid_workspace_depth",
  "invalid_workspace_kind",
  "invalid_date_template",
  "invalid_scratch_daily",
  "invalid_project_directory",
  "invalid_resume_message",
  "ambiguous_date_token",
  "invalid_exclusion",
  "invalid_command",
  "invalid_timeout",
  "invalid_profile",
  "invalid_profile_kind",
  "invalid_environment_key",
  "invalid_profile_secret",
  "invalid_ssh",
  "plaintext_secret",
  "conflict",
  "serialization",
];

describe("a refused save", () => {
  it("names the code for every diagnostic there is", () => {
    for (const code of CODES) {
      const message = errorMessage({
        code: "invalid_config",
        diagnostic: { code },
      });
      expect(message, code).toContain(code);
    }
  });

  it("states a rule for every diagnostic there is", () => {
    for (const code of CODES) {
      const rule = ruleMessage(code);
      // A sentence, not a paraphrase of the code: it has to tell somebody what
      // would have been right.
      expect(rule.length, code).toBeGreaterThan(20);
      expect(rule, code).not.toContain(code);
      expect(
        errorMessage({ code: "invalid_config", diagnostic: { code } }),
      ).toContain(rule);
    }
  });

  it("names the field when the diagnostic carries one", () => {
    const message = errorMessage({
      code: "invalid_config",
      diagnostic: {
        code: "invalid_command",
        path: "workspace_sources[0].command",
      },
    });
    expect(message).toContain(
      "workspace_sources[0].command は保存されませんでした。",
    );
    expect(message).toContain("少なくとも 1 つの引数");
    expect(message).toContain(
      "(invalid_command, workspace_sources[0].command)",
    );
  });

  it("says retired keys as their sentences, naming each key once", () => {
    const hint =
      'extensions."me/a".page は使われなくなりました。拡張機能のページは、ペーンになりました。このキーは削除してください。';
    const message = fileDiagnosticMessage({
      code: "retired_key",
      path: 'extensions."me/a".page',
      hint,
    });
    expect(message).toBe(
      `${SETTINGS_FILE_NAME} を読み取れないため、この起動で最後に読み取れた版（なければデフォルト）で動作しています。ファイルは書き換えません。${ruleMessage("retired_key")}${hint}（retired_key）`,
    );
    expect(message.split('extensions."me/a".page')).toHaveLength(2);
  });

  it("says each entry left out, with its rule, where, and what it costs, and that the rest is in use", () => {
    const message = leftOutMessage([
      { code: "unknown_key", path: "general.colour" },
      {
        code: "invalid_profile_kind",
        path: "agent_profiles[1].kind",
        entry: "agent_profiles[1]",
      },
    ]);
    expect(message).toContain(
      "次の項目は読み取れないため使わず、ほかの設定で動作しています。",
    );
    expect(message).toContain(
      `general.colour: ${ruleMessage("unknown_key")}（unknown_key, general.colour）`,
    );
    expect(message).toContain(
      "agent_profiles[1].kind（agent_profiles[1] ごと）:",
    );
    expect(message).toContain("保存するとこれらの項目が消えるため");
  });

  it("names the position when the diagnostic is about the file, not a field", () => {
    const message = errorMessage({
      code: "invalid_config",
      diagnostic: { code: "parse", line: 27, column: 2 },
    });
    expect(message).toContain("TOML として正しくありません");
    expect(message).toContain("(parse, 27 行目、2 列目)");
  });

  it("says so, rather than saying nothing, when there is no diagnostic at all", () => {
    // The shape the first regression took. It must never again read as a
    // sentence about the person's value when DevHub did not say which value.
    const message = errorMessage({ code: "invalid_config" });
    expect(message).toContain("どの値が拒否されたかも示されませんでした");
    expect(message).toContain("報告してください");
  });

  it("keeps the sentences that are not about a value in the file", () => {
    expect(errorMessage({ code: "external_edit_conflict" })).toContain(
      "再読み込み",
    );
    expect(
      errorMessage({ code: "unexpected_failure", detail: "EACCES: denied" }),
    ).toContain("EACCES: denied");
    expect(errorMessage({ code: "unexpected_failure" })).toContain(
      "報告してください",
    );
  });
});
