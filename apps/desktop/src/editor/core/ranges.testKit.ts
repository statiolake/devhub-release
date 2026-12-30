import { rangeInLine } from "../../model/rangeInLine";
import { type Range } from "./types";

export const at = (line: number, from: number, to = from): Range =>
  rangeInLine(line, from, to);

export const span = (
  startLineNumber: number,
  startColumn: number,
  endLineNumber: number,
  endColumn: number,
): Range => ({ startLineNumber, startColumn, endLineNumber, endColumn });
