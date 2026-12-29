import { thrownBy } from "./failure.testKit.js";
import { DomainError, type DomainErrorCode } from "./domainError.js";

/** The code of the `DomainError` that `run` throws; undefined: it throws none. */
export const codeOf = (run: () => unknown): DomainErrorCode | undefined =>
  thrownBy(run, DomainError)?.code;
