import type { Brand } from "./brand.js";

/** An extension, by its repository. */
export type ExtensionKey = Brand<string, "ExtensionKey">;

/** What the settings say, by extension. */
export const byExtension = <T>(
  extensions: Readonly<Record<string, T>>,
): readonly (readonly [ExtensionKey, T])[] =>
  Object.entries(extensions) as [ExtensionKey, T][];
