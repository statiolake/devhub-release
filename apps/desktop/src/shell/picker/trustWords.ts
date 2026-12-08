/**
 * The words trust is shown in, the same on the trust question
 * (`TrustReviewSheet`) and in Settings ▸ Trust.
 */

import { localMachineLabel } from "../../ipc/trust";
import type {
  HiddenValueWire,
  McpFileWire,
  McpIdentityWire,
  TrustFolderReason,
  TrustUnitWire,
} from "../../ipc/trust";

/** The machine, as a person reads it. */
export function machineLabel(machine: string, hostname?: string): string {
  return machine === "local"
    ? localMachineLabel(hostname)
    : `${machine.slice("ssh:".length)} (SSH)`;
}

/** Why a folder is asked about on its own, in a sentence. */
export const FOLDER_REASON: Readonly<Record<TrustFolderReason, string>> = {
  "not-a-repository": "git リポジトリ内ではないため、このフォルダのみ。",
  untracked:
    "コミットに含まれていないリポジトリ内のため、リポジトリではなくこのフォルダのみ。",
  "git-unavailable":
    "このマシンで git を実行してリポジトリを判別できないため、このフォルダのみ。",
};

export function unitPath(unit: TrustUnitWire): string {
  return unit.kind === "repository" ? unit.worktree : unit.path;
}

/** What a unit is, in one or two words. */
export function unitKind(unit: TrustUnitWire): string {
  switch (unit.kind) {
    case "repository":
      return "リポジトリ";
    case "folder":
      return "フォルダ";
    case "parent":
      return "フォルダ以下すべて";
  }
}

/** A hash, short enough to read and long enough to compare. */
export function shortHash(hash: string): string {
  const [algorithm, value] = hash.includes(":")
    ? (hash.split(/:(.*)/su) as [string, string])
    : hash.includes("-") && /^sha\d+-/u.test(hash)
      ? (hash.split(/-(.*)/su) as [string, string])
      : ["sha256", hash];
  return `${algorithm}:${value.slice(0, 12)}…`;
}

function word(value: string | HiddenValueWire): string {
  return typeof value === "string" ? value : "‹hidden›";
}

/** What a server runs or connects to, in one line, nothing hidden shown. */
export function identityTarget(identity: McpIdentityWire): string {
  if (identity.transport === "http") return identity.url ?? "";
  return [identity.command ?? "", ...(identity.args ?? [])].map(word).join(" ");
}

function fileFact(label: string, file: McpFileWire): readonly [string, string] {
  return file.kind === "hashed"
    ? [label, `${file.path} (${shortHash(file.sha256)})`]
    : [label, `${file.path}、ハッシュ未計算: ${file.reason}`];
}

/** One label and value per fact of a server's identity, for a list of them. */
export function identityFacts(
  identity: McpIdentityWire,
): readonly (readonly [string, string])[] {
  const facts: (readonly [string, string])[] = [];
  if (identity.transport === "http") {
    facts.push(["接続先", identity.url ?? ""]);
    if ((identity.headers ?? []).length > 0)
      facts.push([
        "ヘッダー",
        `${(identity.headers ?? []).map((header) => header.name).join(", ")}（値は非表示）`,
      ]);
    return facts;
  }
  facts.push(["実行", identityTarget(identity)]);
  const pkg = identity.package;
  if (pkg !== undefined) {
    facts.push([
      "パッケージ",
      `${pkg.spec} (${pkg.ecosystem}, ${pkg.pinned ? "固定" : "固定なし: 現在の内容を信頼し、変わったら再確認"})`,
    ]);
    facts.push([
      "解決先",
      pkg.resolved.kind === "resolved"
        ? `${pkg.resolved.version} · ${shortHash(pkg.resolved.digest)} · ${pkg.resolved.from} から`
        : `判別できない: ${pkg.resolved.reason}`,
    ]);
  }
  if (identity.binary !== undefined)
    facts.push(fileFact("プログラム", identity.binary));
  for (const file of identity.files ?? [])
    facts.push(fileFact("スクリプト", file));
  if (identity.cwd !== undefined) facts.push(["フォルダ", identity.cwd]);
  if ((identity.env ?? []).length > 0)
    facts.push([
      "環境",
      (identity.env ?? [])
        .map((entry) => `${entry.name}=${word(entry.value)}`)
        .join(" "),
    ]);
  return facts;
}
