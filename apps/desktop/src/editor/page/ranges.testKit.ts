import { rangeInLine } from "../../model/rangeInLine";
import { type Range } from "../core/types";

export const at = (line: number, from: number, to = from): Range =>
  rangeInLine(line, from, to);
