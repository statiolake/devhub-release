/**
 * What a refused save says.
 *
 * A refusal has to answer three questions, and it has to answer all three every
 * time: **which field**, **what the rule was**, and **what DevHub called it**.
 * Dropping any of them has happened twice now. The first time the window said
 * only "that value is not one DevHub can use" — no field, no rule, nothing to
 * act on. The second time it named a TOML path and stopped, which tells a
 * person where the trouble is and still not what would have been right.
 *
 * So the shape is fixed here, once, and the diagnostic code is always in it.
 * The code is not for the person: it is for the report they paste into an
 * issue, and it is the difference between "Settings is broken" and a defect
 * somebody can look up.
 *
 * The rule sentence is a `switch` over the code with **no `default`**. That is
 * deliberate and load-bearing: a diagnostic added to
 * `SettingsDiagnosticCodeWire` without a sentence here fails the typecheck, so
 * the dead-end sentence cannot come back by way of a code nobody thought
 * about. `errorMessage.test.ts` walks every code and asserts as much.
 */

import {
  SETTINGS_FILE_NAME,
  type SettingsDiagnosticCodeWire,
  type SettingsDiagnosticWire,
  type SettingsError,
} from "../ipc/settings";
import {
  PLAINTEXT_KEPT,
  reservedProfileIdRule,
  secretRuleSentence,
} from "../model/domain";
import { FONT_FAMILY_RULE } from "../model/fontFamily";
import {
  ORCHESTRATOR_EVENTS_RULE,
  ORCHESTRATOR_GITHUB_RULE,
  ORCHESTRATOR_PROMPT_RULE,
  ORCHESTRATOR_ROOT_RULE,
  ORCHESTRATOR_TIMER_RULE,
  ORCHESTRATOR_MAX_RUNNING_RULE,
  ORCHESTRATOR_AUTO_OFF_RULE,
  ORCHESTRATOR_SAVING_THRESHOLD_RULE,
  PURPOSES,
} from "../model/orchestratorSettings";
import {
  DUPLICATE_RULE,
  ENVIRONMENT_NAME_RULE,
  EXCLUDE_NAME_RULE,
  ID_RULE,
  RUNTIME_RULE,
  SOCKET_RULE,
  DATE_TEMPLATE_RULE,
  SCRATCH_DAILY_RULE,
  PROJECT_DIRECTORY_RULE,
  RESUME_MESSAGE_RULE,
  DATE_TOKEN_RULE,
  TMUX_ARGUMENT_RULE,
  WORKSPACE_PATH_RULE,
} from "./rules";

/**
 * The rule the value broke, in the words the field itself uses.
 *
 * Where a field states a rule (`rules.ts`), that same sentence is used here, so
 * a rule is never described one way while you are typing and another way once
 * the save comes back.
 */
export function ruleMessage(code: SettingsDiagnosticCodeWire): string {
  const file = SETTINGS_FILE_NAME;
  switch (code) {
    // The rules a field states while you type.
    case "invalid_font_family":
      return FONT_FAMILY_RULE;
    case "invalid_runtime":
      return RUNTIME_RULE;
    case "invalid_socket_name":
      return SOCKET_RULE;
    case "forbidden_tmux_argument":
      return TMUX_ARGUMENT_RULE;
    case "invalid_id":
      return ID_RULE;
    case "duplicate_identity":
      return DUPLICATE_RULE;
    case "reserved_profile_id":
      return `${reservedProfileIdRule()} Give this profile another id.`;
    case "invalid_workspace_path":
      return WORKSPACE_PATH_RULE;
    case "invalid_date_template":
      return DATE_TEMPLATE_RULE;
    case "invalid_scratch_daily":
      return SCRATCH_DAILY_RULE;
    case "invalid_project_directory":
      return PROJECT_DIRECTORY_RULE;
    case "invalid_resume_message":
      return RESUME_MESSAGE_RULE;
    case "invalid_orchestrator":
      return `${ORCHESTRATOR_ROOT_RULE} orchestrator.effort one of low, medium, high, xhigh, max, and each orchestrator.purposes entry (${PURPOSES.join(", ")}) a list of profile ids. ${ORCHESTRATOR_PROMPT_RULE} ${ORCHESTRATOR_EVENTS_RULE} ${ORCHESTRATOR_SAVING_THRESHOLD_RULE} ${ORCHESTRATOR_MAX_RUNNING_RULE} ${ORCHESTRATOR_AUTO_OFF_RULE} ${ORCHESTRATOR_GITHUB_RULE} ${ORCHESTRATOR_TIMER_RULE}`;
    case "retired_orchestrator_profile":
      return "orchestrator.profile is gone: the orchestrator always runs Claude Code. Set orchestrator.model and orchestrator.effort for its own session, and orchestrator.env for its environment (orchestrator.purposes names the profiles of the sessions it starts).";
    case "retired_orchestrator_tiers":
      return `[orchestrator.tiers] and orchestrator.tier_limit_percent are gone: profiles are mapped by purpose instead. Use [orchestrator.purposes] with ${PURPOSES.join(", ")} (each a profile id or an ordered list of them, e.g. solver = ["claude-max", "codex-pro"]), and orchestrator.usage_limit_percent.`;
    case "retired_orchestrator_presentation":
      return "orchestrator.presentation is gone: the orchestrator always runs as a GUI agent, as everything its side starts does.";
    case "retired_orchestrator_delivery":
      return "orchestrator.delivery is gone: delivery is always a fork of the leader's session now (it shares the leader's context, charter and kind). Delete the key; orchestrator.model and orchestrator.effort are what the forks run on.";
    case "retired_orchestrator_handler":
      return "orchestrator.purposes.handler and orchestrator.purposes.screener are gone: every leader turn — the screening of a member's escalation included — is a fork of the leader, on orchestrator.model and orchestrator.effort. Delete the key (move its model there if you want it).";
    case "retired_orchestrator_review":
      return "orchestrator.review is gone: every fork returns its summary to the main leader, and nothing reviews it. Delete the key.";
    case "invalid_orchestrator_purpose":
      return `orchestrator.purposes takes ${PURPOSES.join(", ")} only, each a profile id or an ordered list of the ids of an agent profile shown as a GUI: the orchestrator's side starts GUI agents only, so it must be a Claude or Codex profile shown as a GUI (its presentation, or [agents] default_presentation).`;
    case "invalid_orchestrator_text":
      return "orchestrator.texts takes DevHub's injected texts by name, each with only its own placeholders (the /devhub-config skill lists them).";
    case "ambiguous_date_token":
      return DATE_TOKEN_RULE;
    case "invalid_exclusion":
      return EXCLUDE_NAME_RULE;
    case "invalid_environment_key":
      return ENVIRONMENT_NAME_RULE;
    case "plaintext_secret":
      return `A key does not go in settings as plain text, in a profile's env or args or in [orchestrator] env: they are plain text here and on every launch's command line. ${secretRuleSentence()} An empty value, which only takes an inherited key away, is fine. A key the file already gives is kept as written, shown here as "${PLAINTEXT_KEPT}"; it cannot be changed, moved or added here. Put a profile's key in DevHub's secret store (pbpaste | devhub --tell secrets set cursor-api-key) and name it in the profile's secrets, in settings.toml (Settings does not edit secrets): secrets = { CURSOR_API_KEY = "cursor-api-key" }. The orchestrator's Claude Code needs none: it signs in as it does anywhere else.`;
    case "plaintext_mark_in_file":
      return `settings.toml itself gives "${PLAINTEXT_KEPT}" as a value here: that is the text this window shows in place of a key, so a save cannot tell the file's value from a key it keeps. Change that value in settings.toml, and save again.`;
    case "invalid_profile_secret":
      return "A profile's secrets map a variable to a name in DevHub's secret store (lower case letters, digits, . _ -; at most 64), as secrets = { CURSOR_API_KEY = \"cursor-api-key\" }, and a variable is in its env or its secrets, not both.";

    // Rules no single field owns.
    case "invalid_command":
      return "A command source needs at least one argument: the program to run.";
    case "invalid_timeout":
      return "A timeout is between 100 and 30000 milliseconds.";
    case "invalid_workspace_depth":
      return "A maximum depth is at least the minimum and at most 16.";
    case "invalid_workspace_kind":
      return "A source looks for folders or for Git checkouts, not both, and it has to look for something.";
    case "invalid_profile":
      return "An agent profile needs a name, and its arguments cannot contain a null character.";
    case "unknown_action":
      return "That is not an action DevHub has. Actions are built in; only their wording is configured.";
    case "invalid_profile_kind":
      return "An agent profile runs Codex, Claude, Cursor, or something else DevHub reads no status from.";
    case "invalid_appearance":
      return "A font size is 9 to 24, a line height 1 to 2, an inset 0 to 64, and a sidebar density Compact or Comfortable.";
    case "invalid_theme":
      return "`appearance.theme` is a theme's name or light:<name>,dark:<name>. A [themes.<name>] table gives every colour as #rrggbb (or #rgb), and its palette exactly 16 of them; its name cannot contain a comma or start with light: or dark:.";
    case "invalid_mac_option_is_meta":
      return 'Option is Meta in DevHub\'s terminals with `true`, the left Option only with `"left"`, or never with `false`.';
    case "invalid_language_server":
      return "`[editor.language_servers.<name>]`: the name is letters, digits, `.`, `_` and `-`; `command` is the program and its arguments (with `package`, a mason-registry package name, it may be left out, and `version` is the package's version without spaces), `languages` at least one language id, `root_markers` file names or globs of one name (no `/`), `root_required` needs `root_markers`, and `disable` names each LSP feature once (`semanticTokens`, `inlayHint`, `codeLens`, `documentHighlight`, …).";
    case "invalid_extension":
      return '`[extensions."owner/repo"]` is named for its GitHub repository; `version` is a release tag without spaces; each `secrets` entry is a slot and the name of a secret in DevHub\'s store (lower case letters, digits, `.`, `_`, `-`); `hosts` names each host with the capabilities granted there.';
    case "invalid_voice_model":
      return '`voice.model` is `"small"` or `"large-v3-turbo"`.';
    case "invalid_claude":
      return "`[claude]`: an `_env` key is a variable name other than ANTHROPIC_API_KEY; a `_secret` key is a secret name (lower case letters, digits, `.`, `_`, `-`; at most 64); `api_monthly_budget_usd` is above 0; `api_switch_weekly_percent` is a whole number from 1 to 100.";
    case "invalid_cli_default":
      return "`[agents.claude]` and `[agents.codex]`: `model` is one model name (an alias such as `opus`, or a full id); Claude's `effort` is low, medium, high, xhigh or max, and Codex's one lower-case word such as `medium`.";
    case "invalid_string":
      return "That value cannot contain a null character.";
    case "invalid_keybinding":
      return "A chord is modifiers and the character the key produces, like `{` or `Cmd+j`. `Shift+[` is accepted and stored as `{`.";
    case "unknown_command":
      return "That is not a command DevHub has. The keyboard section lists every one of them.";

    // Things about the file rather than a value in it.
    case "parse":
      return `${file} is not valid TOML at that point.`;
    case "invalid_utf8":
      return `${file} is not valid UTF-8.`;
    case "unknown_key":
      return "DevHub does not know that key. Check it for a typo — an unknown key is refused rather than ignored, so a misspelling never silently does nothing.";
    case "missing_required_field":
      return "That key has to be there.";
    case "invalid_type":
      return "That key holds a value of the wrong kind.";
    case "unsupported_version":
      return `${file} states a schema version this DevHub does not read.`;
    case "io":
      return `${file} could not be read or written.`;
    case "state_unavailable":
      return "DevHub could not reach the file.";
    case "serialization":
      return "DevHub could not write the file.";
    case "conflict":
      return `${file} changed after this window read it.`;
  }
}

/** ` It moved to …`: what a moved key's refusal adds. */
function hintOf(diagnostic: SettingsDiagnosticWire): string {
  return diagnostic.hint === undefined ? "" : ` That key ${diagnostic.hint}.`;
}

/** `invalid_command (workspace_sources[0].command)`, or with a position. */
function where(diagnostic: SettingsDiagnosticWire): string {
  const at =
    diagnostic.line === undefined
      ? undefined
      : diagnostic.column === undefined
        ? `line ${String(diagnostic.line)}`
        : `line ${String(diagnostic.line)}, column ${String(diagnostic.column)}`;
  return [diagnostic.code, diagnostic.path, at]
    .filter((part) => part !== undefined)
    .join(", ");
}

/**
 * A problem with the file itself, rather than with a change somebody made.
 *
 * Same three answers, different framing: nothing was being saved, so saying
 * "that change was not saved" would name an act nobody performed. What is true
 * is that DevHub is running on the last file that parsed.
 */
export function fileDiagnosticMessage(
  diagnostic: SettingsDiagnosticWire,
): string {
  return `${SETTINGS_FILE_NAME} has a problem DevHub could not read, so it is running on the last version that parsed. ${ruleMessage(diagnostic.code)}${hintOf(diagnostic)} (${where(diagnostic)})`;
}

export function errorMessage(error: SettingsError): string {
  switch (error.code) {
    case "external_edit_conflict":
      return `${SETTINGS_FILE_NAME} changed outside Settings. Reload to see the new file.`;
    case "invalid_config": {
      // Every refusal names its field and its code, whatever came back. A
      // diagnostic with neither a path nor a position is still a diagnostic
      // with a code, and the code is what makes it reportable.
      const diagnostic = error.diagnostic;
      if (!diagnostic) {
        return "That change was not saved, and DevHub did not say which value it refused. Please report this.";
      }
      const field = diagnostic.path
        ? `${diagnostic.path} was not saved.`
        : "That change was not saved.";
      return `${field} ${ruleMessage(diagnostic.code)}${hintOf(diagnostic)} (${where(diagnostic)})`;
    }
    case "invalid_file":
      return `${SETTINGS_FILE_NAME} could not be read or written.`;
    case "runtime_unavailable":
      return "DevHub could not inspect the runtimes.";
    case "permission_denied":
      return "DevHub does not have permission to do that.";
    case "unexpected_failure":
      return `Settings could not do that: ${
        error.detail === undefined || error.detail.length === 0
          ? "DevHub gave no reason. Copy Diagnostics and report this."
          : error.detail
      }`;
    case "native_busy":
      return "Another action is still finishing. Try again in a moment.";
    case "native_timed_out":
      return "That action timed out. It may still be finishing.";
  }
}
