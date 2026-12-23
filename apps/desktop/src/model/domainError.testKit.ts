import { DomainError, type DomainErrorCode } from "./domainError.js";

/** The code of the `DomainError` that `run` throws; undefined: it throws none. */
export function codeOf(run: () => unknown): DomainErrorCode | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof DomainError ? error.code : undefined;
  }
  return undefined;
}
