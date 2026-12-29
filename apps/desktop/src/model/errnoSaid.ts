/**
 * The system's own words for why a file could not be used, and the errno each
 * is: what a tool prints (`strerror`) and what Node writes name one fact.
 */

const WORDS = [
  // The second is dash's, for a file made in a folder that is not there.
  ["ENOENT", ["No such file or directory", "Directory nonexistent"]],
  ["EACCES", ["Permission denied"]],
  ["EPERM", ["Operation not permitted"]],
  ["ENOTDIR", ["Not a directory"]],
  ["EISDIR", ["Is a directory"]],
  ["ENOTEMPTY", ["Directory not empty"]],
  // The second is musl's.
  ["ENAMETOOLONG", ["File name too long", "Filename too long"]],
  ["EEXIST", ["File exists"]],
  ["ENOSPC", ["No space left on device"]],
  ["EDQUOT", ["Disk quota exceeded"]],
  ["EFBIG", ["File too large"]],
  ["ETXTBSY", ["Text file busy"]],
  ["EROFS", ["Read-only file system"]],
  ["ELOOP", ["Too many levels of symbolic links", "symbolic link loop"]],
  ["EMFILE", ["Too many open files"]],
  ["EIO", ["Input/output error"]],
  // Named only: a system's whole table full, and DevHub's own of a disk.
  ["ENFILE", []],
  ["ETIMEDOUT", []],
] as const satisfies readonly (readonly [string, readonly string[]])[];
/** An errno DevHub knows. */
export type Errno = (typeof WORDS)[number][0];
/** The errnos that are about the file or its disk whoever says so. */
const SURE: ReadonlySet<Errno> = new Set<Errno>([
  "EACCES",
  "EPERM",
  "ENOSPC",
  "EDQUOT",
  "EROFS",
]);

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
export function errnoFromMessage(message: string): Errno | undefined {
  return WORDS.find((row) => isSaid(row, message))?.[0];
}

/**
 * Whether `message` has the words of `errno`, whatever else it says: a tool
 * writes a line for each file it was refused, and a file's name may be another
 * errno's words.
 */
export function saysErrno(message: string, errno: string): boolean {
  return WORDS.some((row) => row[0] === errno && isSaid(row, message));
}

function isSaid([, words]: (typeof WORDS)[number], message: string): boolean {
  const text = message.toLowerCase();
  return words.some((one) => text.includes(one.toLowerCase()));
}

/**
 * The errno `said` tells: named in it (Node's `EACCES: …`), or in the system's
 * words as it writes them. In small letters they are a Go program's, whose
 * file may be its daemon's socket and not the one asked about (`dial unix …:
 * connect: no such file or directory`): only what is `SURE` is taken from one.
 */
export function errnoSaid(said: string): Errno | undefined {
  for (const word of said.match(/\bE[A-Z]{2,}\b/gu) ?? []) {
    const named = WORDS.find(([errno]) => errno === word);
    if (named !== undefined) return named[0];
  }
  const errno = errnoFromMessage(said);
  return errno !== undefined && SURE.has(errno)
    ? errno
    : WORDS.find(([, words]) => words.some((one) => said.includes(one)))?.[0];
}
