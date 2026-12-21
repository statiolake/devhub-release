/**
 * The masking of secret values in text (`docs/secrets.md`, "Masking"): every
 * value DevHub resolved or handed out, replaced wherever it appears by the
 * mask, which says only its length.
 *
 * One class, for both processes that hand values out: main (its resolver,
 * `main/secrets/resolver.ts`) and the extension host's broker
 * (`extensionHost/broker/broker.ts`, which logs what an extension's calls
 * carried). Each process holds its own set, of the values it saw: a value
 * cannot cross from one to the other to be masked, and must not.
 *
 * Each value is matched as it is and in the forms a program or a page most
 * often passes it on in: URL-encoded (`%20`, and `+` for a form body), as a
 * JSON string's inside, base64 and hex. Longest first, so a value that
 * contains another goes whole. A value under `MIN_MASKED` characters is not
 * kept: masking every `"1"` would mask the page.
 *
 * What it cannot find: a value transformed in any other way (a part of it, a
 * hash, another encoding, a value spread over several writes with other text
 * between). Masking stops accidents; it is not what stops a program that
 * means to pass a value on.
 *
 * Pure: no import.
 */

/** The shortest value that is masked. */
export const MIN_MASKED = 4;

/** What a value of `length` characters is shown as. */
export function maskOf(length: number): string {
  return `●●●● (${String(length)} 文字)`;
}

/** The forms of `value` that are matched, each with what replaces it. */
function formsOf(value: string): string[] {
  const forms = new Set<string>([value]);
  forms.add(encodeURIComponent(value));
  forms.add(encodeURIComponent(value).replaceAll("%20", "+"));
  forms.add(JSON.stringify(value).slice(1, -1));
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  forms.add(btoa(binary));
  forms.add(
    [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
  );
  return [...forms].filter((form) => form.length >= MIN_MASKED);
}

export class Redactions {
  /** Each form matched, with the mask of the value it is a form of. */
  readonly #forms = new Map<string, string>();

  /**
   * A value handed out (a secret): never in a line from now on. Whether it
   * is kept: one shorter than `MIN_MASKED` is not.
   */
  add(value: string): boolean {
    if (value.length < MIN_MASKED) return false;
    const mask = maskOf(value.length);
    for (const form of formsOf(value))
      if (!this.#forms.has(form)) this.#forms.set(form, mask);
    return true;
  }

  /**
   * The longest form kept, in characters: an output cut short (a cap on
   * how much is read) drops its last `longest() - 1` characters, where the
   * head of a value cut by the cap would stand unmatched.
   */
  longest(): number {
    let most = 0;
    for (const form of this.#forms.keys()) most = Math.max(most, form.length);
    return most;
  }

  apply(text: string): string {
    let out = text;
    for (const [form, mask] of [...this.#forms].sort(
      ([a], [b]) => b.length - a.length,
    ))
      out = out.replaceAll(form, mask);
    return out;
  }
}

/**
 * `data` with every string in it masked, keys included: each leaf on its
 * own, so a value is never matched across JSON's own syntax. What holds no
 * string comes back as it is. The CLI's answers (`TellService.run`) and what
 * a script's calls return (`main/browser/script.ts`) pass through it.
 */
export function maskedData(data: unknown, redactions: Redactions): unknown {
  if (typeof data === "string") return redactions.apply(data);
  if (Array.isArray(data))
    return data.map((one: unknown) => maskedData(one, redactions));
  if (typeof data === "object" && data !== null && !(data instanceof Date))
    return Object.fromEntries(
      Object.entries(data).map(([key, value]) => [
        redactions.apply(key),
        maskedData(value, redactions),
      ]),
    );
  return data;
}
