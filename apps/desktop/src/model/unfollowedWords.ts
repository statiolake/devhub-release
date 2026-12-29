/**
 * What is said of folders DevHub shows and cannot follow
 * (`main/runtime/followedFolder.ts`), in one wording wherever it is said:
 * main's notices and a language server's status. Pure: the extension host
 * shares it.
 */

import { limitLength } from "./amounts.js";
import { othersWords } from "./cutText.js";

/**
 * How often what is not followed is read anew: the longest pause between two
 * tries to follow a folder, and the poll of a machine's repositories and of
 * the Editor's files, on every machine.
 */
export const REREAD_EVERY_MS = 60_000;

/**
 * What the person can do about `technical`, what the system said, or
 * nothing when it is not about how many folders may be watched. Node says
 * ENOSPC for that, which elsewhere is a full disk. `platform`: of the
 * machine the folders are on.
 */
export function watchLimitAdvice(technical: string, platform: string): string {
  if (!/ENOSPC|EMFILE|ENFILE/u.test(technical)) return "";
  const how =
    platform === "linux"
      ? "フォルダのあるマシンの fs.inotify.max_user_watches と fs.inotify.max_user_instances の値を増やす"
      : "使っていないアプリを終了する";
  return `同時に監視できるフォルダの数の上限に達しています。${how}と、監視できるようになります。`;
}

/** Which folders are read by polling: `first`, of `count`; `shown`: after it, by what of DevHub's shows them. */
export function unwatchedWords(
  first: string,
  count: number,
  shown = "",
): string {
  const rest = count > 1 ? ` ${othersWords(count - 1, "件のフォルダ")}` : "";
  return `${first}${rest} の変更を監視できないため${shown}、約 ${limitLength(REREAD_EVERY_MS)}ごとに読み直しています。`;
}

/** Which folders, by what of DevHub's shows them; what still works, what helps, and that it resumes. */
export function unfollowedWords(unfollowed: {
  readonly first: string;
  readonly count: number;
  readonly shownIn: string;
  readonly technical: string;
  readonly platform: string;
}): string {
  const { first, count, shownIn, technical, platform } = unfollowed;
  return `${unwatchedWords(first, count, `（${shownIn}）`)}${watchLimitAdvice(technical, platform)}監視は自動で再開します。`;
}
