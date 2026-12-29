/**
 * The masking of secret values in text (`docs/secrets.md`, "Masking"): every
 * value DevHub resolved or handed out, replaced wherever it appears by the
 * mask, which says only its length.
 *
 * One class, for both processes that hand values out: main (its one set,
 * `main/secrets/handedOut.ts`) and the extension host's broker
 * (`extensionHost/broker/broker.ts`, which logs what an extension's calls
 * carried). Each process holds its own set, of the values it saw: a value
 * cannot cross from one to the other to be masked, and must not.
 *
 * Each value is matched as it is and in the forms a program or a page most
 * often passes it on in: URL-encoded (a component's way, a whole address's and
 * a form's, which encodes `!'()~` too), as a JSON string's inside, base64 (an
 * address's alphabet too) and hex. Longest first, so a value that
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

import { escapeRegExp } from "./regExp.js";
import { toBase64 } from "./base64.js";
import { hexText } from "./hexText.js";

/** The shortest value that is masked. */
export const MIN_MASKED = 4;

const maskFor = (length: string): string => `●●●● (${length} 文字)`;

/** What a value of `length` characters is shown as. */
export function maskOf(length: number): string {
  return maskFor(String(length));
}

/** The same as a sentence describes it, of any length. */
export const MASK_FORM = maskFor("n");

/** The forms of `value` that are matched, each with what replaces it. */
function formsOf(value: string): string[] {
  const forms = new Set<string>([value]);
  const form = new URLSearchParams([["", value]]).toString().slice(1);
  for (const encoded of [
    encodeURIComponent(value),
    encodeURIComponent(value).replaceAll("%20", "+"),
    encodeURI(value),
    form,
  ]) {
    forms.add(encoded);
    forms.add(encoded.replace(/%[0-9A-F]{2}/g, (byte) => byte.toLowerCase()));
  }
  forms.add(JSON.stringify(value).slice(1, -1));
  const bytes = new TextEncoder().encode(value);
  const base64 = toBase64(bytes);
  forms.add(base64);
  forms.add(
    base64.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""),
  );
  const hex = hexText(bytes);
  forms.add(hex);
  forms.add(hex.toUpperCase());
  return [...forms].filter((form) => form.length >= MIN_MASKED);
}

/** What a text is searched with, made once for the forms there are. */
interface Search {
  /** Longest first. */
  readonly forms: readonly (readonly [form: string, mask: string])[];
  /**
   * What each form begins with: a text with none of them has no form. Most
   * have none, and an import of saved passwords adds thousands of forms.
   */
  readonly heads: RegExp;
}

export class Redactions {
  /** Each form matched, with the mask of the value it is a form of. */
  readonly #forms = new Map<string, string>();
  /** `#forms` as a text is searched for them; none: a value was added since. */
  #search: Search | undefined;

  /**
   * A value handed out (a secret): never in a line from now on. Whether it
   * is kept: one shorter than `MIN_MASKED` is not.
   */
  add(value: string): boolean {
    if (value.length < MIN_MASKED) return false;
    const mask = maskOf(value.length);
    for (const form of formsOf(value))
      if (!this.#forms.has(form)) this.#forms.set(form, mask);
    this.#search = undefined;
    return true;
  }

  /** Keep none: a test file's values are not the next one's (`test/sharedProcess.ts`). */
  forgetForTests(): void {
    this.#forms.clear();
    this.#search = undefined;
  }

  /**
   * The longest form kept, in characters: an output cut short (a cap on
   * how much is read) drops its last `longest() - 1` characters, where the
   * head of a value cut by the cap would stand unmatched.
   */
  longest(): number {
    return this.#searched().forms[0]?.[0].length ?? 0;
  }

  /**
   * `value` as a reader may have it, whatever it is: the one way anything
   * leaves (an answer, a failure, a line of a log, a notice).
   *
   * Text has every form masked. A list or an object has each member masked,
   * keys included, never across its numbers or JSON's own syntax, and comes
   * back a copy where anything was. An error is masked whole and in place, so
   * it is still the error it was: every field it has, whatever its name, its
   * message, its stack and its cause among them. What holds no text of its
   * own (a number, a function, a promise, bytes) comes back as it is.
   */
  masked<T>(value: T): T {
    return this.#forms.size === 0 ? value : (this.#masked(value, []) as T);
  }

  #searched(): Search {
    this.#search ??= {
      forms: [...this.#forms].sort(([a], [b]) => b.length - a.length),
      heads: new RegExp(
        [
          ...new Set(
            [...this.#forms.keys()].map((form) => form.slice(0, MIN_MASKED)),
          ),
        ]
          .map(escapeRegExp)
          .join("|"),
      ),
    };
    return this.#search;
  }

  /** `within`: what `value` is a member of, outermost first. */
  #masked(value: unknown, within: readonly object[]): unknown {
    if (typeof value === "string") {
      const { forms, heads } = this.#searched();
      if (!heads.test(value)) return value;
      let out: string = value;
      for (const [form, mask] of forms) out = out.replaceAll(form, mask);
      return out;
    }
    if (typeof value !== "object" || value === null) return value;
    if (ArrayBuffer.isView(value)) return value;
    const inside = [...within, value];
    if (value instanceof Error) {
      // One it is itself the cause of, however far down: being masked now.
      if (within.includes(value)) return value;
      for (const key of new Set([
        "message",
        "stack",
        ...Reflect.ownKeys(value),
      ])) {
        const was: unknown = Reflect.get(value, key);
        const now = this.#masked(was, inside);
        // Defined, not assigned: a class's `readonly`, and a DOMException's
        // `message`, which only its prototype has.
        if (now !== was)
          Object.defineProperty(value, key, {
            value: now,
            enumerable: Object.prototype.propertyIsEnumerable.call(value, key),
            configurable: true,
            writable: true,
          });
      }
      return value;
    }
    // A member that is what it is in: no reader can be given it.
    if (within.includes(value)) return undefined;
    if (Array.isArray(value)) {
      const list = value.map((one: unknown) => this.#masked(one, inside));
      return list.every((one, at) => one === value[at]) ? value : list;
    }
    const was = Object.entries(value);
    const now = was.map(
      ([key, one]) =>
        [this.#masked(key, []) as string, this.#masked(one, inside)] as const,
    );
    return now.every(([key, one], at) => {
      const [name, own] = was[at] as [string, unknown];
      return key === name && one === own;
    })
      ? value
      : Object.fromEntries(now);
  }
}
