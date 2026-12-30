/**
 * What is wrong with a settings file the person writes, in one shape for
 * DevHub's `settings.toml` and the settings tree's layers. Whatever reads one
 * of them says what it could not use as these, and what shows them to the
 * person (the notice, `settings check`, a host's log) shows these; nothing a
 * reader leaves out goes unsaid.
 *
 * Files DevHub writes itself (its stores) are not here: one of those that does
 * not read is set aside (`storage/jsonFile.ts`).
 */

import type { Result } from "./result.js";
import { SERVERS_GIVE } from "./languageServerStanding.js";
import { hasStop } from "./cutText.js";
import { COPY_DETAIL_LABEL, type Wording } from "./notice.js";

/**
 * Its repository or folder in words; refused: why the trust cannot be told,
 * which counts as none.
 */
export type UntrustedWords = Result<string>;

/** To go before what is not done for it, or 「です」. */
export function forWantOfTrust(trust: UntrustedWords): string {
  return trust.kind === "refused"
    ? "フォルダを信頼しているか判断できなかったため"
    : `${trust.value} を信頼していないため`;
}

export type SettingsProblemKind =
  /** The file could not be opened, or is not its format. */
  | "unread"
  /** Its name or its value means nothing DevHub can use. */
  | "key"
  /**
   * A program a setting names is in a folder or repository not trusted. Said
   * for the Workspace whose servers would run it, whichever file set it.
   */
  | "program"
  /**
   * A Workspace's own file whose folder is not trusted. Nothing is wrong with
   * the file; it is said with what else waits for that, by a notice of its own
   * (`untrustedCondition`).
   */
  | "untrusted"
  /**
   * The person declared it, and its program is not there, or it ended until the
   * restart limit.
   */
  | "server"
  /**
   * The person declared it, and its package could not be installed. A fact of
   * the package, not of the Workspace it was met in: one alert for all of them
   * (`main/shell/failedPackages.ts`).
   */
  | "package"
  /**
   * Something in a file that is not DevHub's own that DevHub leaves to
   * another program (a language override in VS Code's file): not an error
   * there, so it is not a notice either.
   */
  | "unhonoured";

export interface SettingsProblem {
  /** The file as the person finds it: a layer's file (`SETTINGS_LAYERS`) or a path. */
  readonly file: string;
  readonly kind: SettingsProblemKind;
  /** The language server's name (`server`, `package`). */
  readonly server?: string;
  /** What is wrong, as a sentence that follows the file's name. */
  readonly message: string;
  /** Why a server does not run, in a few words with no path: drawn. */
  readonly reason?: string;
}

import { TRUST_THE_FOLDER, type UntrustedFolder } from "./trust.js";
import { baseName } from "./pathNames.js";

export function settingsProblemText(problem: SettingsProblem): string {
  return `${problem.file}: ${problem.message}`;
}

/**
 * One fact as a message to the person says it (です・ます), and as a note of
 * the settings does (常体): `docs/ui-glossary.md`, 文体.
 */
export interface InRegister {
  readonly message: string;
  readonly note: string;
}

export const RUN_BY_THE_FOLDER = "言語サーバーと拡張機能がフォルダの設定で";

/** The trust is one, the Agents' too. */
export const FOLDER_TRUST_COVERS: InRegister = {
  message: `信頼すると、${RUN_BY_THE_FOLDER}すぐに動きます。エージェントも、起動するときに信頼を確認しなくなります。`,
  note: `信頼すると、${RUN_BY_THE_FOLDER}すぐに動く。エージェントも、起動するときに信頼を確認しなくなる。`,
};

/**
 * `names`: what names the programs git did not start
 * (`GitFolderWire.programs`).
 */
export function withoutPrograms(names: readonly string[]): string {
  return `リポジトリが指定するプログラム（${names.join("、")}）を使わずに`;
}

export const GIT_WITHOUT_PROGRAMS: InRegister = {
  message:
    "フィルターが要るファイルが変更ありに見えたり、認証に失敗したりすることがあります。フォルダを信頼すると使います。",
  note: "フィルターが要るファイルが変更ありに見えたり、認証に失敗したりすることがある。フォルダを信頼すると使う。",
};

/** The one standing condition of a Workspace whose folder is not trusted. */
export function untrustedCondition(
  folder: string,
  without: Pick<UntrustedFolder, "files" | "servers" | "extensions">,
  trust: UntrustedWords,
): Wording {
  const { files, servers, extensions } = without;
  const idle = [
    ...(servers.length === 0 ? [] : [`言語サーバー ${servers.join("、")} `]),
    ...(extensions.length === 0 ? [] : [`拡張機能 ${extensions.join("、")} `]),
  ].join("と");
  return {
    summary: `${baseName(folder)} では${idle === "" ? "" : `、${idle}を起動していません。`}${
      files.length === 0
        ? ""
        : `${idle === "" ? "、" : ""}フォルダの ${files.join("、")} を読んでいません。`
    }`,
    detail: `${forWantOfTrust(trust)}です。${
      servers.length === 0 ? "" : `信頼するまで、${SERVERS_GIVE}は使えません。`
    }${trust.kind === "refused" ? "" : FOLDER_TRUST_COVERS.message}`,
    technical: [
      ...files.map((file) => `${folder}/${file}`),
      trust.kind === "refused" ? trust.refusal : trust.value,
    ].join("\n"),
  };
}

const serversDown = (servers: readonly string[]) =>
  `言語サーバー ${servers.join("、")} が動いていません。`;

const downIn = (problems: readonly SettingsProblem[]): string[] => [
  ...new Set(problems.flatMap((one) => one.server ?? [])),
];

/**
 * What of the settings tree could not be taken, as the one standing condition
 * of its scope (`folder`: the Workspace's, for its own files; absent: the
 * person's file); `undefined` takes it down. A reason with its paths is long
 * (where a program was looked for, its repository, the folder to trust), so
 * only what 「詳細をコピー」 gives has it.
 */
export function settingsCondition(
  folder: string | undefined,
  problems: readonly SettingsProblem[],
): Wording | undefined {
  if (problems.length === 0) return undefined;
  const has = (...kinds: readonly SettingsProblemKind[]): boolean =>
    problems.some((problem) => kinds.includes(problem.kind));
  const ofFiles = problems.filter((one) => one.server === undefined);
  // The rest of a file with a key left out is used.
  const unused = [...new Set(ofFiles.map((one) => one.file))].map((file) =>
    ofFiles.every((one) => one.file !== file || one.kind === "key")
      ? `${file} の一部`
      : `${file} `,
  );
  const down = downIn(problems);
  const name = folder === undefined ? undefined : baseName(folder);
  const reasons = [
    ...new Set(
      problems.flatMap((one) =>
        one.server === undefined || one.reason === undefined
          ? []
          : [`${one.server}: ${one.reason}。`],
      ),
    ),
  ];
  /** Said whole, for that is what is mended. */
  const inFile = problems.filter(
    ({ kind }) => kind === "unread" || kind === "key",
  );
  return {
    summary: `${name === undefined ? "" : `${name} の`}${[
      ...(down.length === 0 ? [] : [serversDown(down)]),
      ...(unused.length === 0
        ? []
        : [
            `エディタの設定のうち、${unused.join("、").replaceAll(" 、", "、")}を使っていません。`,
          ]),
    ].join("")}`,
    detail: [
      ...reasons,
      ...(has("server")
        ? [
            "言語サーバーは、プログラムをインストールするか設定を直してから、エディタの :lsp restart で起動してください。",
          ]
        : []),
      ...(has("program")
        ? [
            `信頼していないフォルダのプログラムは実行しません。使うなら ${TRUST_THE_FOLDER}してください。`,
          ]
        : []),
      ...(has("unread", "key", "unhonoured")
        ? [
            ...inFile.map((one) => `${settingsProblemText(one)}。`),
            "読めなかった設定は、そのファイルを直すと使われます。",
          ]
        : []),
      ...(problems.every(
        (one) => one.server !== undefined || inFile.includes(one),
      )
        ? []
        : [`どれのことかは「${COPY_DETAIL_LABEL}」で確認できます。`]),
    ].join(""),
    technical: [
      ...(folder === undefined ? [] : [folder]),
      ...problems.map(settingsProblemText),
    ].join("\n"),
  };
}

/**
 * The one standing condition of the packages that could not be installed, in
 * every open Workspace.
 */
export function packagesCondition(
  problems: readonly SettingsProblem[],
): Wording | undefined {
  if (problems.length === 0) return undefined;
  const once = (texts: readonly string[]): string[] => [...new Set(texts)];
  return {
    summary: serversDown(downIn(problems)),
    detail: once(problems.map((one) => one.message))
      .map((why) => (hasStop(why) ? why : `${why}。`))
      .join(""),
    technical: once(problems.map(settingsProblemText)).join("\n"),
  };
}
