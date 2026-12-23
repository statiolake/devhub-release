/**
 * The words trust is shown in, the same on the trust question
 * (`TrustReview`) and in Settings ▸ Trust.
 */

import { joined } from "../../model/japaneseSpacing";
import type {
  HiddenValueWire,
  McpFileWire,
  McpIdentityWire,
  TrustFolderReason,
  TrustUnitWire,
} from "../../ipc/trust";

/** Why a folder is asked about on its own, in a sentence. */
const FOLDER_REASON: Readonly<Record<TrustFolderReason, string>> = {
  "not-a-repository": "git リポジトリ内ではないため、このフォルダのみ。",
  untracked:
    "コミットに含まれていないリポジトリ内のため、リポジトリではなくこのフォルダのみ。",
  "git-unavailable":
    "このマシンで git を実行してリポジトリを判別できないため、このフォルダのみ。",
};

/** What trusting a unit covers. */
function unitCoverage(unit: TrustUnitWire): string {
  switch (unit.kind) {
    case "repository":
      return "すべてのワークツリーとコミット済みのフォルダ、およびそのフックを含む。";
    case "folder":
      return FOLDER_REASON[unit.reason];
    case "parent":
      return "この下のすべてのリポジトリとフォルダ（MCP サーバーを除く）。";
  }
}

/** One label and value per fact of a unit beside its path and machine, for a list of them. */
export function unitFacts(
  unit: TrustUnitWire,
): readonly (readonly [string, string])[] {
  return [
    ["範囲", unitCoverage(unit)],
    ...(unit.kind === "repository"
      ? [["Git ディレクトリ", unit.commonDir] as const]
      : []),
  ];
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
    ? [label, `${file.path}（${shortHash(file.sha256)}）`]
    : [label, `${file.path}、ハッシュ未計算: ${file.reason}`];
}

/** The scripts it names, and what else its file says, each by its own name. */
function furtherFacts(
  identity: McpIdentityWire,
): readonly (readonly [string, string])[] {
  return [
    ...(identity.files ?? []).map((file) => fileFact("スクリプト", file)),
    ...(identity.also ?? []).map(
      ({ name, value }) => [`設定の ${name}`, word(value)] as const,
    ),
  ];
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
    return [...facts, ...furtherFacts(identity)];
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
  if (identity.cwd !== undefined) facts.push(["フォルダ", identity.cwd]);
  if ((identity.env ?? []).length > 0)
    facts.push([
      "環境",
      (identity.env ?? [])
        .map((entry) => `${entry.name}=${word(entry.value)}`)
        .join(" "),
    ]);
  return [...facts, ...furtherFacts(identity)];
}

/** The hidden values of an identity, under the label each is in: what it is called, and its hash. */
function hiddenValues(
  identity: McpIdentityWire,
): readonly (readonly [label: string, name: string, hash: string])[] {
  const hidden = (
    label: string,
    name: string,
    value: string | HiddenValueWire,
  ) => (typeof value === "string" ? [] : [[label, name, value.hash] as const]);
  const args = (identity.args ?? []).filter((arg) => typeof arg !== "string");
  return [
    ...args.flatMap((arg, index) =>
      hidden(
        "実行",
        args.length === 1 ? "引数" : `${String(index + 1)} つ目の引数`,
        arg,
      ),
    ),
    ...(identity.env ?? []).flatMap(({ name, value }) =>
      hidden("環境", name, value),
    ),
    ...(identity.headers ?? []).flatMap(({ name, value }) =>
      hidden("ヘッダー", name, value),
    ),
    ...(identity.also ?? []).flatMap(({ name, value }) =>
      hidden(`設定の ${name}`, name, value),
    ),
  ];
}

const NOTHING = "なし";

/**
 * The facts of a server that was trusted as something else (`was`): which of
 * them changed, then every fact, one that changed as it was and as it is. A
 * hidden value stays hidden, and is said to have changed.
 */
export function changedFacts(
  was: McpIdentityWire,
  now: McpIdentityWire,
): readonly { readonly label: string; readonly values: readonly string[] }[] {
  const byLabel = (identity: McpIdentityWire) => {
    const facts = new Map<string, string[]>();
    for (const [label, value] of identityFacts(identity))
      facts.set(label, [...(facts.get(label) ?? []), value]);
    return facts;
  };
  const before = byLabel(was);
  const after = byLabel(now);
  const hiddenBefore = hiddenValues(was);
  const hiddenChanges = (label: string) =>
    hiddenValues(now).flatMap(([under, name, hash]) =>
      under === label &&
      hiddenBefore.some(
        (one) => one[0] === label && one[1] === name && one[2] !== hash,
      )
        ? [`${joined(name, "の値（非表示）が変わった")}`]
        : [],
    );
  const changed: string[] = [];
  const facts = [...new Set([...after.keys(), ...before.keys()])].map(
    (label) => {
      const old = before.get(label) ?? [];
      const values = after.get(label) ?? [];
      const hidden = hiddenChanges(label);
      const same = old.join("\n") === values.join("\n");
      if (same && hidden.length === 0) return { label, values };
      changed.push(label);
      return {
        label,
        values: same
          ? [...values, ...hidden]
          : [
              `前: ${old.join("、") || NOTHING}`,
              `今: ${values.join("、") || NOTHING}`,
              ...hidden,
            ],
      };
    },
  );
  return [
    {
      label: "変更あり",
      values: [
        changed.length === 0
          ? "ここにあるこの名前のサーバーは、別の内容で信頼されていた。"
          : `前に信頼したときと違うところ: ${changed.join("、")}`,
      ],
    },
    ...facts,
  ];
}
