import { thrownBy } from "./failure.testKit.js";
import { DomainError, type DomainErrorCode } from "./domainError.js";

export const codeOf = (run: () => unknown): DomainErrorCode | undefined =>
  thrownBy(run, DomainError)?.code;
