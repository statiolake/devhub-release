/**
 * The schemes a secret reference is written in. A module of its own, with no
 * import: `secretRef.ts` reads one, `secretShapes.ts` looks for one in other
 * text, and every refusal's words go through that, `secretRef.ts`'s own too.
 */

export const SECRET_SCHEMES = ["devhub", "op"] as const;

export type SecretScheme = (typeof SECRET_SCHEMES)[number];

export const schemeStart = (scheme: SecretScheme) => `${scheme}://` as const;

/** Of any scheme: a part of a pattern. */
export const REFERENCE_START = `(?:${SECRET_SCHEMES.join("|")})://`;
