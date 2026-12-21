/**
 * A secret reference (`docs/secrets.md`): the one way a setting names a
 * secret, as a URI of one of two schemes.
 *
 * - `devhub://<namespace>/<name>`: DevHub's own store
 *   (`main/secrets/secretStore.ts`). `<namespace>` and `<name>` are each a
 *   store name (`SECRET_NAME`); nothing else (no query, no fragment, no
 *   third segment).
 * - `op://<vault>/<item>[/<section>]/<field>`: a 1Password field, in
 *   1Password's own syntax. DevHub does not re-specify it: it checks only
 *   that each part is there, and hands it on as written.
 *
 * A field is a reference because its declaration says so, never because its
 * text looks like one: every such field calls `parseSecretRef`, and a string
 * that looks like a reference in any other field is text. Code never builds
 * a reference from parts but through `devhubRef`, which is this parser too.
 *
 * Pure: no import.
 */

/** A name in DevHub's store, and a namespace: `anthropic-api-key` (lower case, digits, `.`, `_`, `-`; at most 64). */
export const SECRET_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name);
}

/** A value in DevHub's own store. */
export interface DevhubRef {
  readonly scheme: "devhub";
  readonly namespace: string;
  readonly name: string;
  /** The reference as written: `devhub://<namespace>/<name>`. */
  readonly uri: string;
}

/** A 1Password field, as written. */
export interface OpRef {
  readonly scheme: "op";
  readonly vault: string;
  /** The reference as written: `op://<vault>/<item>[/<section>]/<field>`. */
  readonly uri: string;
}

export type SecretRef = DevhubRef | OpRef;

/** Where an old store's items move to (`devhub --tell secrets migrate`). */
export const MIGRATED_NAMESPACE = "local";

/**
 * The command line's name for `save_clipboard_as_secret`
 * (`model/commands.ts`): what a sentence to the person names to store a
 * key, as `secrets set` does from a terminal.
 */
export const SAVE_CLIPBOARD_AS_SECRET =
  "クリップボードをシークレットとして保存…";

/**
 * The command line's name for `migrate_secrets`: what a sentence to the
 * person names to move the old forms to references, as `secrets migrate`
 * does from a terminal.
 */
export const MIGRATE_SECRETS = "シークレットを参照に移す";

const DEVHUB = "devhub://";
const OP = "op://";

/** What every refusal of a reference ends with: the two forms, by example. */
const FORMS =
  "参照は devhub://<名前空間>/<名前> (DevHub の保存先。名前空間と名前はどちらも英小文字・数字・. _ - で 64 文字まで) か、op://<保管庫>/<項目>/<フィールド> (1Password) のどちらかで書きます。";

/**
 * `text` as a reference, or why it is not one, in a sentence that says what
 * to write instead.
 */
export function parseSecretRef(
  text: string,
): SecretRef | { readonly problem: string } {
  const said = JSON.stringify(text);
  if (text.startsWith(DEVHUB)) {
    const parts = text.slice(DEVHUB.length).split("/");
    if (parts.length !== 2)
      return {
        problem: `${said} は DevHub の参照ではありません: devhub:// のあとは <名前空間>/<名前> の 2 つだけです。${FORMS}`,
      };
    const [namespace, name] = parts as [string, string];
    if (!isSecretName(namespace) || !isSecretName(name))
      return {
        problem: `${said} は DevHub の参照ではありません: 名前空間と名前は英小文字・数字・. _ - で、先頭は英小文字か数字、64 文字までです。${FORMS}`,
      };
    return { scheme: "devhub", namespace, name, uri: text };
  }
  if (text.startsWith(OP)) {
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/u.test(text))
      return {
        problem: `${said} は 1Password の参照ではありません: 制御文字は書けません。${FORMS}`,
      };
    const parts = text.slice(OP.length).split("/");
    if (
      parts.length < 3 ||
      parts.length > 4 ||
      parts.some((part) => part.trim() === "")
    )
      return {
        problem: `${said} は 1Password の参照ではありません: op:// のあとは <保管庫>/<項目>/<フィールド> か <保管庫>/<項目>/<セクション>/<フィールド> で、どれも空にはできません。${FORMS}`,
      };
    return { scheme: "op", vault: parts[0]!, uri: text };
  }
  return {
    problem: `${said} はシークレットの参照ではありません。${FORMS}`,
  };
}

/** Why `text` is not a reference; none: it is one. */
export function secretRefProblem(text: string): string | undefined {
  const parsed = parseSecretRef(text);
  return "problem" in parsed ? parsed.problem : undefined;
}

/** `text` as a reference; throws the parser's sentence when it is not one. */
export function secretRef(text: string): SecretRef {
  const parsed = parseSecretRef(text);
  if ("problem" in parsed) throw new Error(parsed.problem);
  return parsed;
}

/** The reference of `name` in `namespace` of DevHub's store, by the parser. */
export function devhubRef(namespace: string, name: string): DevhubRef {
  const parsed = secretRef(`${DEVHUB}${namespace}/${name}`);
  if (parsed.scheme !== "devhub") throw new Error("not a DevHub reference");
  return parsed;
}

/** `text` as a reference of DevHub's own store, or why not. */
export function parseDevhubRef(
  text: string,
): DevhubRef | { readonly problem: string } {
  const parsed = parseSecretRef(text);
  if ("problem" in parsed || parsed.scheme === "devhub") return parsed;
  return {
    problem: `${JSON.stringify(text)} は 1Password の参照です。ここに書けるのは DevHub の保存先の参照 devhub://<名前空間>/<名前> だけです。`,
  };
}

/**
 * A reference's source: `devhub://<namespace>` or `op://<vault>`, what
 * `[secrets] remember_until_quit` lists.
 */
export function sourceOf(ref: SecretRef): string {
  return ref.scheme === "devhub"
    ? `${DEVHUB}${ref.namespace}`
    : `${OP}${ref.vault}`;
}

/** Why `text` is not a source (`devhub://<namespace>` or `op://<vault>`); none: it is one. */
export function secretSourceProblem(text: string): string | undefined {
  const said = JSON.stringify(text);
  const forms =
    "ソースは devhub://<名前空間> (DevHub の保存先) か op://<保管庫> (1Password) で書きます。";
  if (text.startsWith(DEVHUB)) {
    const namespace = text.slice(DEVHUB.length);
    return isSecretName(namespace)
      ? undefined
      : `${said} はソースではありません: devhub:// のあとは名前空間 1 つ (英小文字・数字・. _ - で 64 文字まで) だけです。${forms}`;
  }
  if (text.startsWith(OP)) {
    const vault = text.slice(OP.length);
    return vault.trim() !== "" &&
      !vault.includes("/") &&
      // eslint-disable-next-line no-control-regex
      !/[\u0000-\u001f\u007f]/u.test(vault)
      ? undefined
      : `${said} はソースではありません: op:// のあとは保管庫の名前 1 つだけです。${forms}`;
  }
  return `${said} はソースではありません。${forms}`;
}
