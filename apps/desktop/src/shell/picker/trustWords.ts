/**
 * The words trust is shown in, the same on the trust question
 * (`TrustReview`) and in Settings ▸ Trust.
 */

import type { QuestionFact } from "../../model/facts";
import { joined } from "../../model/japaneseSpacing";
import {
  type HiddenValue,
  type McpFile,
  type McpIdentity,
  identityTarget,
  shownValue,
} from "../../model/mcpIdentity";
import type { TrustFolderReason, TrustUnit } from "../../model/trust";

/** What a trusted folder covers: it, and all that is under it. */
export const belowWords = (folder: string): string => `${folder} 以下をすべて`;

/** The machine something trusted is of, and the file an MCP server was found in. */
export const MACHINE_LABEL = "マシン";
export const FOUND_IN = "検出場所";

// A server's facts by their labels: a hidden value is found under its fact's
// (`hiddenValues`).
const TARGET = "接続先";
const HEADERS = "ヘッダー";
/** Trusting a folder and all below it. */
export const TRUST_BELOW = "フォルダ以下をすべて信頼";

const RUNS = "実行";
const FOLDER = "フォルダ";
const ENVIRONMENT = "環境";

/** Why a folder is asked about on its own, in a sentence. */
const FOLDER_REASON: Readonly<Record<TrustFolderReason, string>> = {
  "not-a-repository": "git リポジトリ内ではないため、このフォルダのみ。",
  untracked:
    "コミットに含まれていないリポジトリ内のため、リポジトリではなくこのフォルダのみ。",
  "git-unavailable":
    "フォルダのあるマシンで git を実行してリポジトリを判別できないため、このフォルダのみ。",
};

/** What trusting a unit covers. */
function unitCoverage(unit: TrustUnit): string {
  switch (unit.kind) {
    case "repository":
      return "すべてのワークツリーとコミット済みのフォルダ、およびそのフックを含む。";
    case "folder":
      return FOLDER_REASON[unit.reason];
    case "parent":
      return "この下のすべてのリポジトリとフォルダ（MCP サーバーを除く）。";
  }
}

const settingOf = (name: string) => `設定の ${name}`;

/** One label and value per fact of a unit beside its path and machine, for a list of them. */
export function unitFacts(
  unit: TrustUnit,
): readonly (readonly [string, string])[] {
  return [
    ["範囲", unitCoverage(unit)],
    ...(unit.kind === "repository"
      ? [["Git のフォルダ", unit.commonDir] as const]
      : []),
  ];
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

function fileFact(label: string, file: McpFile): readonly [string, string] {
  return file.kind === "hashed"
    ? [label, `${file.path}（${shortHash(file.sha256)}）`]
    : [label, `${file.path}、ハッシュ未計算: ${file.reason}`];
}

/** The scripts it names, and what else its file says, each by its own name. */
function furtherFacts(
  identity: McpIdentity,
): readonly (readonly [string, string])[] {
  return [
    ...(identity.files ?? []).map((file) => fileFact("スクリプト", file)),
    ...(identity.also ?? []).map(
      ({ name, value }) => [settingOf(name), shownValue(value)] as const,
    ),
  ];
}

/** One label and value per fact of a server's identity, for a list of them. */
export function identityFacts(
  identity: McpIdentity,
): readonly (readonly [string, string])[] {
  const facts: (readonly [string, string])[] = [];
  if (identity.transport === "http") {
    facts.push([TARGET, identityTarget(identity)]);
    if (identity.headers.length > 0)
      facts.push([
        HEADERS,
        `${identity.headers.map((header) => header.name).join(", ")}（値は非表示）`,
      ]);
    return [...facts, ...furtherFacts(identity)];
  }
  facts.push([RUNS, identityTarget(identity)]);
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
  if (identity.cwd !== undefined)
    facts.push([FOLDER, shownValue(identity.cwd)]);
  if (identity.env.length > 0)
    facts.push([
      ENVIRONMENT,
      identity.env
        .map((entry) => `${entry.name}=${shownValue(entry.value)}`)
        .join(" "),
    ]);
  return [...facts, ...furtherFacts(identity)];
}

/** The hidden values of an identity, under the label each is in: what it is called, and its hash. */
function hiddenValues(
  identity: McpIdentity,
): readonly (readonly [label: string, name: string, hash: string])[] {
  const hidden = (label: string, name: string, value: string | HiddenValue) =>
    typeof value === "string" ? [] : [[label, name, value.hash] as const];
  const further = (identity.also ?? []).flatMap(({ name, value }) =>
    hidden(settingOf(name), name, value),
  );
  if (identity.transport === "http")
    return [
      ...hidden(TARGET, TARGET, identity.url),
      ...identity.headers.flatMap(({ name, value }) =>
        hidden(HEADERS, name, value),
      ),
      ...further,
    ];
  const args = identity.args.filter((arg) => typeof arg !== "string");
  return [
    ...hidden(RUNS, "コマンド", identity.command),
    ...hidden(FOLDER, FOLDER, identity.cwd ?? ""),
    ...args.flatMap((arg, index) =>
      hidden(
        RUNS,
        args.length === 1 ? "引数" : `${String(index + 1)} つ目の引数`,
        arg,
      ),
    ),
    ...identity.env.flatMap(({ name, value }) =>
      hidden(ENVIRONMENT, name, value),
    ),
    ...further,
  ];
}

const NOTHING = "なし";

/**
 * The facts of a server that was trusted as something else (`was`): which of
 * them changed, then every fact, one that changed as it was and as it is. A
 * hidden value stays hidden, and is said to have changed.
 */
export function changedFacts(
  was: McpIdentity,
  now: McpIdentity,
): readonly QuestionFact[] {
  const byLabel = (identity: McpIdentity) => {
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
