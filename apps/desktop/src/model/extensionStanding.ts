/**
 * How an extension stands against the settings, what mends it, and in what words.
 */

import type { ExtensionState, ExtensionStatus } from "./extensions/status.js";
import { languageOf } from "./extensions/manifest.js";

export type ExtensionNeed = "install" | "allow";

/** Undefined: no press here helps. */
export function extensionNeeds(
  state: ExtensionState,
): ExtensionNeed | undefined {
  switch (state) {
    case "not-installed":
    case "damaged":
      return "install";
    case "not-allowed":
      return "allow";
    case "installed":
    case "older-api":
    case "newer-api":
    case "conflicting":
    case "not-in-settings":
      return undefined;
  }
}

/** What a state is called where the row says no more of it. */
const NOT_INSTALLED = "未インストール";

const DAMAGED = "破損";

export function extensionInstallWords(
  version: string,
  row: Pick<ExtensionStatus, "state" | "installedTag"> | undefined,
): string {
  if (row?.state === "damaged") return `${version} を再インストール`;
  return row?.installedTag === undefined
    ? `${version} をインストール`
    : `${version} に更新`;
}

export const allowWords = (version: string): string => `${version} を許可`;

/**
 * `undefined` when it matches. `chip` says what is wrong, `action` what the
 * press that mends it (`needs`) does. What DevHub's start checks
 * (`ExtensionService.mismatched`), what Settings ▸ Extensions lists first, and
 * what its Install / update all mends, one press for them all.
 */
export function extensionMismatch(row: ExtensionStatus):
  | {
      readonly chip: string;
      readonly action: string;
      readonly needs: ExtensionNeed;
    }
  | undefined {
  const needs = row.enabled ? extensionNeeds(row.state) : undefined;
  if (needs === undefined) return undefined;
  const { version, installedTag } = row;
  if (needs === "allow")
    return { needs, chip: "許可が必要", action: allowWords(version) };
  return {
    needs,
    chip:
      row.state === "damaged"
        ? DAMAGED
        : installedTag === undefined
          ? NOT_INSTALLED
          : `版が異なる: ${installedTag} → ${version}`,
    action: `${extensionInstallWords(version, row)}して許可`,
  };
}

/** An installed, allowed one: its manifest's `activation`. */
function startWords(activation: readonly string[] = []): string {
  if (activation.includes("startup")) return "DevHub の起動時に起動";
  const languages = activation.flatMap((event) => languageOf(event) ?? []);
  return languages.length === 0
    ? "使ったときに起動"
    : `${languages.join("、")} のファイルを開いたときに起動`;
}

export function extensionStateWords(row: ExtensionStatus): string {
  switch (row.state) {
    case "not-installed":
      return row.installedTag === undefined
        ? NOT_INSTALLED
        : `${row.installedTag} がインストール済み（設定では ${row.version}）`;
    case "not-allowed":
      return "インストール済み・未許可のため実行されない";
    case "installed":
      if (!row.enabled) return "インストール済み・許可済み・オフ";
      switch (row.runtime?.state) {
        case "running":
          return "実行中";
        case "failed":
          return "失敗";
        default:
          return `インストール済み・許可済み・${startWords(row.activation)}`;
      }
    case "damaged":
      return DAMAGED;
    case "older-api":
      return "API が古い";
    case "newer-api":
      return "API が新しい";
    case "conflicting":
      return "ほかの拡張機能と競合しているため実行されない";
    case "not-in-settings":
      return "インストール済み、設定になし";
  }
}

/**
 * As one sentence (no full stop); `undefined` when it runs or is not enabled.
 * What `show_page` of it says and what the command line's entry of it reads
 * (`commandLineEntries`), so it is never silently missing there.
 */
export function extensionNotRunning(
  row: Pick<
    ExtensionStatus,
    | "repository"
    | "title"
    | "state"
    | "enabled"
    | "version"
    | "installedTag"
    | "problems"
  >,
): string | undefined {
  if (!row.enabled) return undefined;
  const name = row.title ?? row.repository;
  switch (row.state) {
    case "installed":
    case "not-in-settings":
      return undefined;
    case "not-installed":
      return row.installedTag === undefined
        ? `${name} ${row.version} はインストールされていません`
        : `${name} ${row.version} はインストールされていません（インストール済みは ${row.installedTag}）`;
    case "not-allowed":
      return `${name} ${row.version} はインストール済みですが、まだ許可されていません`;
    case "damaged":
    case "older-api":
    case "newer-api":
    case "conflicting":
      return `${name} ${row.version} を実行できません: ${row.problems.join("; ")}`;
  }
}
