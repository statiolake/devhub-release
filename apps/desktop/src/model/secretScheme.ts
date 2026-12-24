/**
 * The schemes a secret reference is written in (`secretRef.ts`): what reads
 * one, and what looks for one in other text (`secretShapes.ts`), which every
 * refusal's words go through, `secretRef.ts`'s own too.
 *
 * Pure: no import.
 */

export const SECRET_SCHEMES = ["devhub", "op"] as const;

export type SecretScheme = (typeof SECRET_SCHEMES)[number];

/** How a reference of `scheme` begins. */
export const schemeStart = (scheme: SecretScheme) => `${scheme}://` as const;

/** How a reference begins, of any of them: a part of a pattern. */
export const REFERENCE_START = `(?:${SECRET_SCHEMES.join("|")})://`;
