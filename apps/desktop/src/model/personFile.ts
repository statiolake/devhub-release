/**
 * One of the person's own files (`settings.toml`, `editor-settings.toml`)
 * written by DevHub, whole.
 *
 * As DevHub's own files are (`atomicFile.ts`), and on disk before it is there. A file that is a link (one kept in a dotfiles repository) is written
 * where it leads, and stays a link; one that leads nowhere is refused, since a
 * file in the link's place would be read instead of the person's own from
 * then on. The file keeps its mode.
 */

import { chmod, lstat, mkdir, realpath, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { fillDurably, replaceFile } from "./atomicFile.js";
import { isMissing } from "./isMissing.js";
import { Refusal } from "./refusal.js";

export const LINK_LEFT_ALONE = "リンクは書き換えません。";

/** Whether `file` is a symbolic link (whatever its target). */
export async function isLink(file: string): Promise<boolean> {
  return lstat(file).then(
    (stats) => stats.isSymbolicLink(),
    () => false,
  );
}

/** Where the bytes of `file` are, or are to be. */
async function written(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch (error) {
    if (!isMissing(error)) throw error;
    if (await isLink(file))
      throw new Refusal(
        `${file} はリンクで、リンク先のファイルがないため、書き込みませんでした。${LINK_LEFT_ALONE}リンク先が読めるようになってから、もう一度行ってください。`,
      );
    return file;
  }
}

export async function writePersonFile(
  file: string,
  text: string,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const target = await written(file);
  const mode = await stat(target).then(
    (stats) => stats.mode & 0o777,
    () => undefined,
  );
  await replaceFile(target, async (staged) => {
    await fillDurably(staged, text);
    if (mode !== undefined) await chmod(staged, mode);
  });
}
