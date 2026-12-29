/**
 * The system's own words for why a file could not be used, and the errno each
 * is: what a tool prints (`strerror`) and what Node writes name one fact.
 */

const WORDS: readonly (readonly [string, readonly string[]])[] = [
  // The second is dash's, for a file made in a folder that is not there.
  ["ENOENT", ["no such file or directory", "directory nonexistent"]],
  ["EACCES", ["permission denied"]],
  ["EPERM", ["operation not permitted"]],
  ["ENOTDIR", ["not a directory"]],
  ["EISDIR", ["is a directory"]],
  ["ENOTEMPTY", ["directory not empty"]],
  ["ENAMETOOLONG", ["file name too long"]],
  ["EEXIST", ["file exists"]],
  ["ENOSPC", ["no space left on device"]],
  ["EDQUOT", ["disk quota exceeded"]],
  ["EFBIG", ["file too large"]],
  ["ETXTBSY", ["text file busy"]],
  ["EROFS", ["read-only file system"]],
  ["ELOOP", ["too many levels of symbolic links", "symbolic link loop"]],
  ["EMFILE", ["too many open files"]],
  ["EIO", ["input/output error"]],
  // Named only: a system's whole table full, and DevHub's own of a disk.
  ["ENFILE", []],
  ["ETIMEDOUT", []],
];
const NAMES: ReadonlySet<string> = new Set(WORDS.map(([errno]) => errno));

/**
 * The errno behind a POSIX tool's complaint.
 *
 * `stat`, `ls` and `head` all print `strerror` at the end of their message, on
 * GNU and on BSD alike — the two differ in what comes *before* it (`ls: cannot
 * access 'p': …` against `ls: p: …`), which is exactly the part this does not
 * read. So there is one table rather than one per platform, and a message it
 * does not recognise keeps its own words instead of being rounded to the
 * nearest errno: `RuntimeFileError` carries "could not look", and a wrong errno
 * is worse than an unfamiliar sentence.
 */
export function errnoFromMessage(message: string): string | undefined {
  const text = message.toLowerCase();
  return WORDS.find(([, words]) =>
    words.some((words) => text.includes(words)),
  )?.[0];
}

/** The errno `said` tells: named in it (Node's `EACCES: …`), or in the system's words. */
export function errnoSaid(said: string): string | undefined {
  const named = said.match(/\bE[A-Z]{2,}\b/gu)?.find((one) => NAMES.has(one));
  return named ?? errnoFromMessage(said);
}
