/**
 * A secret reference (`docs/secrets.md`, "References"): the one way a setting
 * names a secret.
 *
 * Of `op://` it checks only that each part is there, and hands it on as
 * written: the syntax is 1Password's own, and DevHub does not re-specify it.
 *
 * A field is a reference because its declaration says so, never because its
 * text looks like one: every such field calls `parseSecretRef`, and a string
 * that looks like a reference in any other field is text.
 */

import { ok, refused, type Result } from "./result.js";
import { SSH_PASSPHRASE } from "./secretUse.js";
import { hasControlCharacter } from "./controlCharacters.js";
import { Refusal } from "./refusal.js";
import { REFERENCE_START, schemeStart } from "./secretScheme.js";
import { SETTINGS_SECTION_NAMES } from "./settingsSections.js";

export const SECRET_NAME_MAX = 64;
/**
 * What a store name starts with, and what the rest of it is of: a regular
 * expression's class each.
 */
const FIRST = "a-z0-9";
const REST = `${FIRST}._-`;
/** A name in DevHub's store, and a namespace: `anthropic-api-key`. */
export const SECRET_NAME = new RegExp(
  `^[${FIRST}][${REST}]{0,${String(SECRET_NAME_MAX - 1)}}$`,
  "u",
);

const NOT_FIRST = new RegExp(`^[^${FIRST}]+`, "u");
const NOT_REST = new RegExp(`[^${REST}]+`, "gu");

/**
 * `text` as a `SECRET_NAME` as far as one can say it; empty when none of it can
 * be in one.
 */
export function nameWords(text: string, most: number): string {
  return text
    .toLowerCase()
    .replace(NOT_REST, "-")
    .replace(NOT_FIRST, "")
    .slice(0, most);
}

export const SECRET_NAME_WORDS = `英小文字・数字・. _ - で、先頭は英小文字か数字、${String(SECRET_NAME_MAX)} 文字まで`;

/**
 * Said where a reference belongs and something else stands: it may be the key
 * itself.
 */
export const NOT_SHOWN =
  "（書かれているものは、キーそのものかもしれないのでここに出しません）";

const DEVHUB = schemeStart("devhub");
const OP = schemeStart("op");

/** What follows each scheme; a 1Password field may be in a section. */
const DEVHUB_PARTS = ["名前空間", "名前"];
const OP_PARTS = ["保管庫", "項目", "フィールド"];
const OP_SECTION_PARTS = ["保管庫", "項目", "セクション", "フィールド"];
const spelledOf = (parts: readonly string[]): string =>
  parts.map((part) => `<${part}>`).join("/");

export const DEVHUB_FORM = `${DEVHUB}${spelledOf(DEVHUB_PARTS)}`;
export const OP_FORM = `${OP}${spelledOf(OP_PARTS)}`;

export const DEVHUB_SOURCE_FORM = `${DEVHUB}${spelledOf(DEVHUB_PARTS.slice(0, 1))}`;
export const OP_SOURCE_FORM = `${OP}${spelledOf(OP_PARTS.slice(0, 1))}`;

/** The namespace of a secret nobody named another for. */
export const DEFAULT_NAMESPACE = "local";

export const DEFAULT_REF_FORM = `${DEVHUB}${DEFAULT_NAMESPACE}/${spelledOf(DEVHUB_PARTS.slice(1))}`;

/** What DevHub's store is (`main/secrets/secretStore.ts`), on each platform. */
export const STORE_KEPT_IN = "macOS ではキーチェーン、ほかでは 0600 のファイル";

/**
 * Where a secret is registered, as every sentence that asks for one names it,
 * an Agent's to the person too.
 */
export const SECRETS_PAGE = `DevHub の設定の「${SETTINGS_SECTION_NAMES.Secrets}」`;

export const SECRET_REF_FORMS = `${DEVHUB_FORM}（DevHub の保存先。値は ${SECRETS_PAGE}で登録する）か ${OP_FORM}（1Password。DevHub が op で読む）`;

export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name);
}

export interface DevhubRef {
  readonly kind: "devhub";
  readonly namespace: string;
  readonly name: string;
  readonly uri: string;
}

export interface OpRef {
  readonly kind: "op";
  readonly vault: string;
  readonly uri: string;
}

export type SecretRef = DevhubRef | OpRef;

/** Where a Claude API key is registered when `[claude] api_keys` names none yet. */
export const DEFAULT_API_KEY = `${DEVHUB}${DEFAULT_NAMESPACE}/anthropic-api-key`;

/** The command line's name for `register_secret` (`model/commands.ts`). */
export const REGISTER_SECRET = "シークレットを登録…";

export const IMPORT_HEADING =
  "Chrome / Edge から Cookie とパスワードを取り込む";

/**
 * The name of `import_from_browser` (`model/commands.ts`), wherever it is
 * offered.
 */
export const IMPORT_FROM_BROWSER = `${IMPORT_HEADING}…`;

/**
 * The namespace the passphrases of SSH keys are remembered in
 * (`main/secrets/ssh/passphrases.ts`). Only DevHub's SSH agent reads it: no
 * setting names a reference of it, and no Agent, program or extension is given
 * one's value.
 */
export const PASSPHRASE_NAMESPACE = "ssh-passphrases";

/** The command line's name for `migrate_secrets`. */
export const MIGRATE_SECRETS = "シークレットを参照に移す";

/** `rewrites`: what of the settings becomes what. */
export const migrates = (rewrites: string): string =>
  `コマンドラインの「${MIGRATE_SECRETS}」を実行すると、保存先の項目を \`${DEFAULT_REF_FORM}\` に移し、${rewrites}書き換えます。`;

export const BEFORE_REFERENCES = `以前の形（保存先の名前だけ）で書いたものなら、${migrates("この設定を参照に")}`;

export const REFERENCE_FORMS = `参照は ${DEVHUB_FORM} (DevHub の保存先。名前空間と名前はどちらも${SECRET_NAME_WORDS}) か、${OP_FORM} (1Password) のどちらかで書きます。`;

/**
 * Which of a reference's `parts` it lacks, by their `names`, and it written
 * whole. Undefined: it lacks none.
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

export function parseSecretRef(text: string): Result<SecretRef> {
  const said = JSON.stringify(text);
  if (text.startsWith(DEVHUB)) {
    const notOurs = (why: string): string =>
      `${said} は DevHub の参照ではありません: ${why}です。${REFERENCE_FORMS}`;
    const parts = text.slice(DEVHUB.length).split("/");
    const missing = lacking(DEVHUB, parts, DEVHUB_PARTS);
    if (missing !== undefined) return refused(missing);
    if (parts.length !== 2)
      return refused(
        notOurs(`${DEVHUB} のあとは ${spelledOf(DEVHUB_PARTS)} の 2 つだけ`),
      );
    const [namespace, name] = parts as [string, string];
    if (!isSecretName(namespace) || !isSecretName(name))
      return refused(notOurs(`名前空間と名前は${SECRET_NAME_WORDS}`));
    return ok({ kind: "devhub", namespace, name, uri: text });
  }
  if (text.startsWith(OP)) {
    const notOp = (why: string): string =>
      `${said} は 1Password の参照ではありません: ${why}。${REFERENCE_FORMS}`;
    if (hasControlCharacter(text))
      return refused(notOp("制御文字は書けません"));
    const parts = text.slice(OP.length).split("/");
    const missing = lacking(
      OP,
      parts,
      parts.length === 4 ? OP_SECTION_PARTS : OP_PARTS,
    );
    if (missing !== undefined) return refused(missing);
    if (parts.length > 4)
      return refused(
        notOp(
          `${OP} のあとは ${spelledOf(OP_PARTS)} か ${spelledOf(OP_SECTION_PARTS)} だけです`,
        ),
      );
    return ok({ kind: "op", vault: parts[0]!, uri: text });
  }
  return refused(
    `シークレットの参照ではありません${NOT_SHOWN}。${REFERENCE_FORMS}`,
  );
}

/**
 * What a reference calls its secret, without where it is kept:
 * `openai-api-key`; of 1Password's, the item and what is in it.
 */
export function secretRefName(uri: string): string {
  return uri.replace(new RegExp(`^${REFERENCE_START}[^/]+/`, "u"), "");
}

export function secretRefProblem(text: string): string | undefined {
  const parsed = parseSecretRef(text);
  return parsed.kind === "refused" ? parsed.refusal : undefined;
}

export const KEPT_PASSPHRASE = `DevHub が覚えた ${SSH_PASSPHRASE}`;

const PASSPHRASES_ALONE = `${KEPT_PASSPHRASE}のものです。読むのは DevHub の SSH エージェントだけで、設定にもコマンドにも書けません。別の名前空間を使ってください。`;

export function isPassphrase(ref: SecretRef): boolean {
  return ref.kind === "devhub" && ref.namespace === PASSPHRASE_NAMESPACE;
}

/** Why `ref` is nobody's to name but DevHub's SSH agent's. */
export function reservedRefProblem(ref: SecretRef): string | undefined {
  return isPassphrase(ref)
    ? `${ref.uri} の名前空間 ${PASSPHRASE_NAMESPACE} は、${PASSPHRASES_ALONE}`
    : undefined;
}

/**
 * Why no setting or command may name `text`: it is no reference, or a reserved
 * one.
 */
export function namedRefProblem(text: string): string | undefined {
  const parsed = parseSecretRef(text);
  return parsed.kind === "refused"
    ? parsed.refusal
    : reservedRefProblem(parsed.value);
}

export function secretRef(text: string): SecretRef {
  const parsed = parseSecretRef(text);
  if (parsed.kind === "refused") throw new Refusal(parsed.refusal);
  return parsed.value;
}

export function devhubRef(namespace: string, name: string): DevhubRef {
  const parsed = secretRef(`${DEVHUB}${namespace}/${name}`);
  if (parsed.kind !== "devhub") throw new Error("not a DevHub reference");
  return parsed;
}

export function parseDevhubRef(text: string): Result<DevhubRef> {
  const parsed = parseSecretRef(text);
  if (parsed.kind === "refused") return parsed;
  if (parsed.value.kind === "devhub") return ok(parsed.value);
  return refused(
    `${JSON.stringify(text)} は 1Password の参照です。ここに書けるのは DevHub の保存先の参照 ${DEVHUB_FORM} だけです。`,
  );
}

export function storedRef(text: string): DevhubRef {
  const parsed = parseDevhubRef(text);
  if (parsed.kind === "refused") throw new Refusal(parsed.refusal);
  return parsed.value;
}

export function namedStoredRef(text: string): DevhubRef {
  const ref = storedRef(text);
  const reserved = reservedRefProblem(ref);
  if (reserved !== undefined) throw new Refusal(reserved);
  return ref;
}

/** A reference's source, what `[secrets] remember_until_quit` lists. */
export function sourceOf(ref: SecretRef): string {
  return ref.kind === "devhub"
    ? devhubSource(ref.namespace)
    : `${OP}${ref.vault}`;
}

export function devhubSource(namespace: string): string {
  return `${DEVHUB}${namespace}`;
}

/** None: it is of DevHub's store. */
export function vaultOf(source: string): string | undefined {
  return source.startsWith(OP) ? source.slice(OP.length) : undefined;
}

/** None: it is 1Password's. */
export function namespaceOf(source: string): string | undefined {
  return source.startsWith(DEVHUB) ? source.slice(DEVHUB.length) : undefined;
}

/** A longer word's end is no scheme's. */
export function holdsReference(text: string): boolean {
  return new RegExp(`(?:^|[^A-Za-z0-9+.-])${REFERENCE_START}`, "u").test(text);
}

export function secretSourceProblem(text: string): string | undefined {
  const said = JSON.stringify(text);
  const forms = `ソースは ${DEVHUB_SOURCE_FORM} (DevHub の保存先) か ${OP_SOURCE_FORM} (1Password) で書きます。`;
  const notSource = (scheme: string, takes: string): string =>
    `${said} はソースではありません: ${scheme} のあとは${takes}だけです。${forms}`;
  if (text.startsWith(DEVHUB)) {
    const namespace = text.slice(DEVHUB.length);
    if (namespace === PASSPHRASE_NAMESPACE)
      return `${said} の名前空間は、${PASSPHRASES_ALONE}`;
    return isSecretName(namespace)
      ? undefined
      : notSource(DEVHUB, `名前空間 1 つ (${SECRET_NAME_WORDS}) `);
  }
  if (text.startsWith(OP)) {
    const vault = text.slice(OP.length);
    return vault.trim() !== "" &&
      !vault.includes("/") &&
      !hasControlCharacter(vault)
      ? undefined
      : notSource(OP, "保管庫の名前 1 つ");
  }
  return `ソースではありません${NOT_SHOWN}。${forms}`;
}

/** Where 1Password's ssh-agent listens on a Mac, as `IdentityAgent` names it. */
export const ONE_PASSWORD_AGENT =
  "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock";

/** A record of a secret as it is written, on disk and in an answer. */
export function withRefUri<
  R extends { readonly ref: { readonly uri: string } },
>(record: R): Omit<R, "ref"> & { readonly ref: string } {
  return { ...record, ref: record.ref.uri };
}
