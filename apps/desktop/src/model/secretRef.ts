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
 * Pure.
 */

import { hasControlCharacter } from "./controlCharacters.js";
import { Refusal } from "./refusal.js";
import { REFERENCE_START, schemeStart } from "./secretScheme.js";
import { SETTINGS_SECTION_NAMES } from "./settingsSections.js";

/** The longest name in DevHub's store, and namespace. */
export const SECRET_NAME_MAX = 64;
/** A name in DevHub's store, and a namespace: `anthropic-api-key` (lower case, digits, `.`, `_`, `-`). */
export const SECRET_NAME = new RegExp(
  `^[a-z0-9][a-z0-9._-]{0,${String(SECRET_NAME_MAX - 1)}}$`,
  "u",
);

/** What `SECRET_NAME` takes, in words: `…で、…まで`. */
export const SECRET_NAME_WORDS = `英小文字・数字・. _ - で、先頭は英小文字か数字、${String(SECRET_NAME_MAX)} 文字まで`;

/** Why what stands where a reference belongs is not repeated. */
export const NOT_SHOWN =
  "（書かれているものは、キーそのものかもしれないのでここに出しません）";

/** A reference of each source, as it is spelled. */
export const DEVHUB_FORM = "devhub://<名前空間>/<名前>";
export const OP_FORM = "op://<保管庫>/<項目>/<フィールド>";

/** The two forms of a reference, as a setting's help says them. */
export const SECRET_REF_FORMS = `${DEVHUB_FORM}（DevHub の保存先。値は DevHub の設定の「${SETTINGS_SECTION_NAMES.Secrets}」で登録する）か ${OP_FORM}（1Password。DevHub が op で読む）`;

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

/**
 * The namespace of a secret nobody named another for: what the Settings page
 * begins a new reference with, and where DevHub puts the keys it stores
 * itself (`model/snapshotKeys.ts`, `main/secrets/migrate.ts`).
 */
export const DEFAULT_NAMESPACE = "local";

/** Where a Claude API key is registered when `[claude] api_keys` names none yet. */
export const DEFAULT_API_KEY = `devhub://${DEFAULT_NAMESPACE}/anthropic-api-key`;

/**
 * Where a secret is registered, as every sentence that asks for one names
 * it, to the person and to an Agent that is to ask them.
 */
export const SECRETS_PAGE = `DevHub の設定の「${SETTINGS_SECTION_NAMES.Secrets}」`;

/**
 * The command line's name for `register_secret` (`model/commands.ts`),
 * which opens that page at its form for a new one.
 */
export const REGISTER_SECRET = "シークレットを登録…";

/**
 * The name of `import_from_browser` (`model/commands.ts`), as the command
 * line, the menu bar, the button on that page and the sentence an Agent
 * passes on have it.
 */
export const IMPORT_FROM_BROWSER =
  "Chrome / Edge から Cookie とパスワードを取り込む…";

/**
 * The namespace the passphrases of SSH keys are remembered in
 * (`main/secrets/ssh/passphrases.ts`), each under its key's identity. It is
 * DevHub's own: only DevHub's SSH agent reads it, so no setting names a
 * reference of it, and no Agent, program or extension is given one's value.
 */
export const PASSPHRASE_NAMESPACE = "ssh-passphrases";

/**
 * The command line's name for `migrate_secrets`: what a sentence to the
 * person names to move the old forms to references, as `secrets migrate`
 * does from a terminal.
 */
export const MIGRATE_SECRETS = "シークレットを参照に移す";

const DEVHUB = schemeStart("devhub");
const OP = schemeStart("op");

/** What every refusal of a reference says: the two forms it may have. */
export const REFERENCE_FORMS = `参照は ${DEVHUB_FORM} (DevHub の保存先。名前空間と名前はどちらも${SECRET_NAME_WORDS}) か、${OP_FORM} (1Password) のどちらかで書きます。`;

/**
 * Why a reference begun with `scheme` is not whole: which of its `parts` it
 * lacks, by their `names`, and it written whole. Undefined: it lacks none.
 */
function lacking(
  scheme: string,
  parts: readonly string[],
  names: readonly string[],
): string | undefined {
  const missing = names.filter((_, at) => (parts[at] ?? "").trim() === "");
  if (missing.length === 0 || parts.length > names.length) return undefined;
  const whole = names.map((name, at) =>
    missing.includes(name) ? `<${name}>` : parts[at],
  );
  return `${JSON.stringify(`${scheme}${parts.join("/")}`)} には${missing.join("と")}がありません。${scheme}${whole.join("/")} の形で書いてください。`;
}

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
    const missing = lacking(DEVHUB, parts, ["名前空間", "名前"]);
    if (missing !== undefined) return { problem: missing };
    if (parts.length !== 2)
      return {
        problem: `${said} は DevHub の参照ではありません: devhub:// のあとは <名前空間>/<名前> の 2 つだけです。${REFERENCE_FORMS}`,
      };
    const [namespace, name] = parts as [string, string];
    if (!isSecretName(namespace) || !isSecretName(name))
      return {
        problem: `${said} は DevHub の参照ではありません: 名前空間と名前は${SECRET_NAME_WORDS}です。${REFERENCE_FORMS}`,
      };
    return { scheme: "devhub", namespace, name, uri: text };
  }
  if (text.startsWith(OP)) {
    if (hasControlCharacter(text))
      return {
        problem: `${said} は 1Password の参照ではありません: 制御文字は書けません。${REFERENCE_FORMS}`,
      };
    const parts = text.slice(OP.length).split("/");
    const missing = lacking(
      OP,
      parts,
      parts.length === 4
        ? ["保管庫", "項目", "セクション", "フィールド"]
        : ["保管庫", "項目", "フィールド"],
    );
    if (missing !== undefined) return { problem: missing };
    if (parts.length > 4)
      return {
        problem: `${said} は 1Password の参照ではありません: op:// のあとは <保管庫>/<項目>/<フィールド> か <保管庫>/<項目>/<セクション>/<フィールド> だけです。${REFERENCE_FORMS}`,
      };
    return { scheme: "op", vault: parts[0]!, uri: text };
  }
  // What is no reference may be the key itself, and this is shown and logged.
  return {
    problem: `シークレットの参照ではありません${NOT_SHOWN}。${REFERENCE_FORMS}`,
  };
}

/**
 * What a reference calls its secret, without where it is kept:
 * `openai-api-key`; of 1Password's, the item and what is in it.
 */
export function secretRefName(uri: string): string {
  return uri.replace(new RegExp(`^${REFERENCE_START}[^/]+/`, "u"), "");
}

/** Why `text` is not a reference; none: it is one. */
export function secretRefProblem(text: string): string | undefined {
  const parsed = parseSecretRef(text);
  return "problem" in parsed ? parsed.problem : undefined;
}

/** Whether `ref` is of a remembered passphrase: no setting names one, and no notice is about one. */
export function isPassphrase(ref: SecretRef): boolean {
  return ref.scheme === "devhub" && ref.namespace === PASSPHRASE_NAMESPACE;
}

/** Why `ref` is nobody's to name but DevHub's SSH agent's; none: it is free to be. */
export function reservedRefProblem(ref: SecretRef): string | undefined {
  return isPassphrase(ref)
    ? `${ref.uri} の名前空間 ${PASSPHRASE_NAMESPACE} は、DevHub が覚えた SSH の鍵のパスフレーズのものです。読むのは DevHub の SSH エージェントだけで、設定にもコマンドにも書けません。別の名前空間を使ってください。`
    : undefined;
}

/**
 * Why `text` is not a reference a setting or a command may name (not one at
 * all, or a reserved one); none: it is.
 */
export function namedRefProblem(text: string): string | undefined {
  const parsed = parseSecretRef(text);
  return "problem" in parsed ? parsed.problem : reservedRefProblem(parsed);
}

/** `text` as a reference; throws the parser's sentence when it is not one. */
export function secretRef(text: string): SecretRef {
  const parsed = parseSecretRef(text);
  if ("problem" in parsed) throw new Refusal(parsed.problem);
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
    problem: `${JSON.stringify(text)} は 1Password の参照です。ここに書けるのは DevHub の保存先の参照 ${DEVHUB_FORM} だけです。`,
  };
}

/** `text` as a reference of DevHub's own store; throws the parser's sentence when it is not one. */
export function storedRef(text: string): DevhubRef {
  const parsed = parseDevhubRef(text);
  if ("problem" in parsed) throw new Refusal(parsed.problem);
  return parsed;
}

/** `text` as a reference of DevHub's own store that a person or a command may name (`reservedRefProblem`). */
export function namedStoredRef(text: string): DevhubRef {
  const ref = storedRef(text);
  const reserved = reservedRefProblem(ref);
  if (reserved !== undefined) throw new Refusal(reserved);
  return ref;
}

/**
 * A reference's source: `devhub://<namespace>` or `op://<vault>`, what
 * `[secrets] remember_until_quit` lists.
 */
export function sourceOf(ref: SecretRef): string {
  return ref.scheme === "devhub"
    ? devhubSource(ref.namespace)
    : `${OP}${ref.vault}`;
}

/** The source of `namespace` of DevHub's store. */
export function devhubSource(namespace: string): string {
  return `${DEVHUB}${namespace}`;
}

/** The vault of an `op://<vault>` source; none: it is of DevHub's store. */
export function vaultOf(source: string): string | undefined {
  return source.startsWith(OP) ? source.slice(OP.length) : undefined;
}

/** The namespace of a `devhub://<namespace>` source; none: it is 1Password's. */
export function namespaceOf(source: string): string | undefined {
  return source.startsWith(DEVHUB) ? source.slice(DEVHUB.length) : undefined;
}

/** Whether a reference stands anywhere in `text`, a longer word's end no scheme's. */
export function holdsReference(text: string): boolean {
  return new RegExp(`(?:^|[^A-Za-z0-9+.-])${REFERENCE_START}`, "u").test(text);
}

/** Why `text` is not a source (`devhub://<namespace>` or `op://<vault>`); none: it is one. */
export function secretSourceProblem(text: string): string | undefined {
  const said = JSON.stringify(text);
  const forms =
    "ソースは devhub://<名前空間> (DevHub の保存先) か op://<保管庫> (1Password) で書きます。";
  if (text.startsWith(DEVHUB)) {
    const namespace = text.slice(DEVHUB.length);
    if (namespace === PASSPHRASE_NAMESPACE)
      return `${said} は、DevHub が覚えた SSH の鍵のパスフレーズの名前空間なので、ここには書けません。別の名前空間を書いてください。`;
    return isSecretName(namespace)
      ? undefined
      : `${said} はソースではありません: devhub:// のあとは名前空間 1 つ (${SECRET_NAME_WORDS}) だけです。${forms}`;
  }
  if (text.startsWith(OP)) {
    const vault = text.slice(OP.length);
    return vault.trim() !== "" &&
      !vault.includes("/") &&
      !hasControlCharacter(vault)
      ? undefined
      : `${said} はソースではありません: op:// のあとは保管庫の名前 1 つだけです。${forms}`;
  }
  // As of a reference: it may be the key itself.
  return `ソースではありません${NOT_SHOWN}。${forms}`;
}

/** Where 1Password's ssh-agent listens on a Mac, as `IdentityAgent` names it. */
export const ONE_PASSWORD_AGENT =
  "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock";

/** A record of a secret as it is written, on disk and in an answer: its reference by its URI. */
export function withRefUri<
  R extends { readonly ref: { readonly uri: string } },
>(record: R): Omit<R, "ref"> & { readonly ref: string } {
  return { ...record, ref: record.ref.uri };
}
