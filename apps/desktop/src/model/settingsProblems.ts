/**
 * What is wrong with a settings file the person writes, in one shape for
 * each such file: DevHub's `settings.toml` and the settings tree's layers
 * (`SETTINGS_LAYERS`). Whatever reads one of them says what it could not
 * use as these, and what shows them to the person (the notice, `settings
 * check`, a host's log) shows these; nothing a reader leaves out goes
 * unsaid.
 *
 * Files DevHub writes itself (its stores) are not here: one of those that
 * does not read is set aside (`storage/jsonFile.ts`).
 */

import { SERVERS_GIVE } from "./languageServerStanding.js";
import { hasStop } from "./cutText.js";
import { COPY_DETAIL_LABEL, type Wording } from "./notice.js";

/** What of a folder is not trusted: `place`, its repository or folder in words; or (`unknown`) why that cannot be told, which counts as not. */
export type UntrustedWords =
  | { readonly place: string }
  | { readonly unknown: string };

/** Why nothing of a folder is taken, to go before what is not done for it, or 「です」. */
export function forWantOfTrust(trust: UntrustedWords): string {
  return "unknown" in trust
    ? "フォルダを信頼しているか判断できなかったため"
    : `${trust.place} を信頼していないため`;
}

export type SettingsProblemKind =
  /** The file was not read: it could not be opened, or is not its format. */
  | "unread"
  /** A key in it was not taken: its name or its value means nothing DevHub can use. */
  | "key"
  /**
   * A program a setting names was not taken: it is in a folder or
   * repository not trusted. Said for the Workspace whose servers would
   * run it, whichever file set it.
   */
  | "program"
  /**
   * A Workspace's own file was not read: its folder is not trusted. Nothing
   * is wrong with the file; it is said with what else waits for that, by a
   * notice of its own (`untrustedCondition`).
   */
  | "untrusted"
  /** A server the person declared does not run: its program is not there, or it ended until the restart limit (`server`). */
  | "server"
  /**
   * A server the person declared does not run: its package could not be
   * installed (`server`). A fact of the package, not of the Workspace it was
   * met in: one alert for all of them (`main/shell/failedPackages.ts`).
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
  /** The language server that does not run, by name (`server`, `package`). */
  readonly server?: string;
  /** What is wrong, as a sentence that follows the file's name. */
  readonly message: string;
  /** Why a server does not run, in a few words with no path (`server`): drawn. */
  readonly reason?: string;
}

import { settingsPath } from "./menuPath.js";
import { baseName } from "./pathNames.js";
import type { UntrustedFolder } from "./trust.js";

/** `file: message`, as every place that shows one says it. */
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

/** What trusting a folder lets happen: the trust is one, the Agents' too. */
export const FOLDER_TRUST_COVERS: InRegister = {
  message:
    "信頼すると、言語サーバーと拡張機能がフォルダの設定ですぐに動きます。エージェントも、起動するときに信頼を確認しなくなります。",
  note: "信頼すると、言語サーバーと拡張機能がフォルダの設定ですぐに動く。エージェントも、起動するときに信頼を確認しなくなる。",
};

/** `names`: what names the programs git did not start (`GitFolderWire.programs`). */
export function withoutPrograms(names: readonly string[]): string {
  return `リポジトリが指定するプログラム（${names.join("、")}）を使わずに`;
}

/** What DevHub's git goes without in a folder nobody trusts, and what trusting it does. */
export const GIT_WITHOUT_PROGRAMS: InRegister = {
  message:
    "フィルターが要るファイルが変更ありに見えたり、認証に失敗したりすることがあります。フォルダを信頼すると使います。",
  note: "フィルターが要るファイルが変更ありに見えたり、認証に失敗したりすることがある。フォルダを信頼すると使う。",
};

/**
 * What a Workspace in `folder` goes without since the folder is not trusted
 * (its language servers and extensions' parts not started, its own settings
 * files not read), as the one standing condition that is: `trust` is the
 * repository or folder to trust for it, in words, or why that is not known.
 */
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
    }${"unknown" in trust ? "" : FOLDER_TRUST_COVERS.message}`,
    technical: [
      ...files.map((file) => `${folder}/${file}`),
      "unknown" in trust ? trust.unknown : trust.place,
    ].join("\n"),
  };
}

const serversDown = (servers: readonly string[]) =>
  `言語サーバー ${servers.join("、")} が動いていません。`;

/**
 * What of the settings tree could not be taken, as the one standing
 * condition of its scope (`folder`: the Workspace's, for its own files;
 * absent: the person's file); `undefined` when nothing is wrong, which
 * takes it down. The notice names what is not used and what to do (a
 * sentence for each kind of what is wrong), why each server does not run and
 * what is wrong in a file. Why with its paths is long (where a program
 * was looked for, its repository, the folder to trust), so that is what
 * 「詳細をコピー」 gives.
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
  const down = [...new Set(problems.flatMap((one) => one.server ?? []))];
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
  /** Wrong in the file itself: said whole, for that is what is mended. */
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
            `信頼していないフォルダのプログラムは実行しません。使うなら ${settingsPath("Trust")} でそのフォルダを信頼してください。`,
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
 * The packages of language servers that could not be installed (`kind`
 * `package`, of every open Workspace), as the one standing condition they
 * are: the servers that do not run, and each cause once.
 */
export function packagesCondition(
  problems: readonly SettingsProblem[],
): Wording | undefined {
  if (problems.length === 0) return undefined;
  const once = (texts: readonly string[]): string[] => [...new Set(texts)];
  return {
    summary: serversDown(once(problems.flatMap((one) => one.server ?? []))),
    detail: once(problems.map((one) => one.message))
      .map((why) => (hasStop(why) ? why : `${why}。`))
      .join(""),
    technical: once(problems.map(settingsProblemText)).join("\n"),
  };
}
