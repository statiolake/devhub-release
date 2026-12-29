/** What a piece of work failed with. */

/** `work`'s failure, which a test then reads; work that succeeds, or fails with something but a `kind`, fails the test. */
export async function failureOf<Kind = unknown>(
  work: Promise<unknown>,
  kind?: abstract new (...args: never[]) => Kind,
): Promise<Kind> {
  let failure: unknown;
  try {
    await work;
  } catch (error) {
    if (kind === undefined || error instanceof kind) return error as Kind;
    failure = error;
  }
  throw new Error(
    failure === undefined
      ? "it did not fail"
      : `expected a ${kind?.name ?? "failure"}, got ${String(failure)}`,
    { cause: failure },
  );
}

/** The `kind` that `run` throws; undefined: it throws none. */
export function thrownBy<Kind>(
  run: () => unknown,
  kind: abstract new (...args: never[]) => Kind,
): Kind | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof kind ? error : undefined;
  }
  return undefined;
}
