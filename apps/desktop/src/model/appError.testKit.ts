import type { AppError } from "./appError.js";

/** A whole `AppError`: a test names what its case is about. */
export const anAppError = (over: Partial<AppError> = {}): AppError => ({
  actions: [],
  code: "invalid_intent",
  module: "app",
  runtimeVersion: "test",
  summary: "このセッションを続けられません。",
  timestampMs: 0,
  ...over,
});
