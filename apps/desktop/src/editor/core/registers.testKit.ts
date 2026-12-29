import type { RegisterValue } from "./types";

export const char = (...values: string[][]): RegisterValue => ({
  type: "char",
  values,
});

export const line = (...values: string[][]): RegisterValue => ({
  type: "line",
  values,
});
