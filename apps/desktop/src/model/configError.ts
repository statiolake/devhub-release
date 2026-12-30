/**
 * What is wrong with `settings.toml`, and the refusal that says it. Pure: a
 * page may load it.
 */

import {
  diagnosticReason,
  diagnosticText,
  placedByKey,
} from "./diagnosticReason.js";
import type { SourceLocation } from "./amounts.js";
import { Refusal } from "./refusal.js";
import { samePath, type TomlPath } from "./tomlPath.js";

export type ValidationCode =
  | "io"
  | "state_unavailable"
  | "invalid_utf8"
  | "parse"
  | "missing_required_field"
  | "unknown_key"
  | "invalid_type"
  | "unsupported_version"
  | "invalid_string"
  | "invalid_id"
  | "duplicate_identity"
  | "reserved_profile_id"
  | "invalid_runtime"
  | "invalid_socket_name"
  | "forbidden_tmux_argument"
  | "invalid_appearance"
  | "invalid_theme"
  | "invalid_mac_option_is_meta"
  | "invalid_language_server"
  | "invalid_extension"
  | "invalid_voice_model"
  | "invalid_web_host"
  | "invalid_claude"
  | "invalid_cli_default"
  | "invalid_ask_command"
  | "invalid_keybinding"
  | "unknown_command"
  | "invalid_font_family"
  | "invalid_workspace_path"
  | "invalid_workspace_depth"
  | "invalid_workspace_kind"
  | "invalid_date_template"
  | "invalid_scratch_daily"
  | "invalid_project_directory"
  | "invalid_resume_message"
  | "invalid_orchestrator"
  | "retired_key"
  | "invalid_orchestrator_purpose"
  | "invalid_orchestrator_text"
  | "ambiguous_date_token"
  | "invalid_exclusion"
  | "invalid_command"
  | "invalid_timeout"
  | "invalid_profile"
  | "invalid_profile_kind"
  | "invalid_environment_key"
  | "invalid_profile_secret"
  | "invalid_secret_reference"
  | "invalid_ssh"
  | "plaintext_secret"
  | "plaintext_mark_in_file"
  | "unread_content"
  | "conflict"
  | "gone"
  | "serialization";

export interface ConfigDiagnostic {
  readonly code: ValidationCode;
  /** Where in the file, though the file may not have the key. */
  readonly path?: TomlPath;
  /** What the checker says of this value, beside or in place of the code's rule (`diagnosticReason`). */
  readonly hint?: string;
  readonly location?: SourceLocation;
  /**
   * What a read left out for it, when that is wider than `path` (`readConfig`):
   * the whole `[[agent_profiles]]` element a key of it is wrong in, the whole
   * list a value of it is wrong in.
   */
  readonly entry?: TomlPath;
  /**
   * The keys that go when the person has DevHub take what it is about out of
   * the file: the ones DevHub does not know, or the one whose value it cannot
   * read, which without its key is the default. None for a thing with something
   * wrong in it (a profile, an extension): that is put right in the file.
   */
  readonly deletes?: readonly TomlPath[];
  /** What of `deletes` is more than one value, in lines: what the person wrote and loses with it. */
  readonly goes?: readonly string[];
  /** The permissions that allow more without `deletes`, at their default, than while they cannot be read: a line each, what it is and what it becomes. */
  readonly loosens?: readonly string[];
  /** The value in force at the key whose value cannot be read, where the person can have it written in its place (`ConfigStore.change`, `chosen`). */
  readonly now?: string;
}

export function isProblemAt(
  problem: Pick<ConfigDiagnostic, "path">,
  path: TomlPath,
): boolean {
  return problem.path !== undefined && samePath(problem.path, path);
}

/**
 * Settings DevHub does not take: which key and why, in the same words for the
 * person, the log and the `devhub` command, which are given its code too.
 */
export class ConfigError extends Refusal {
  constructor(
    readonly diagnostic: ConfigDiagnostic,
    options?: ErrorOptions,
  ) {
    const said = diagnosticText(diagnostic);
    super(`${said}（CONFIG_${diagnostic.code}）`, said, {
      ...options,
      ...(placedByKey(diagnostic)
        ? { atRow: diagnosticReason(diagnostic) }
        : {}),
    });
    this.name = "ConfigError";
  }

  get code(): ValidationCode {
    return this.diagnostic.code;
  }
}
