/**
 * What a secret is for (`docs/secrets.md`, "The Settings page"): each kind of
 * place that names one, and what is said of it in words. The page, the notice
 * that a secret is not registered and the question before one is removed all
 * say these.
 *
 * Pure: no import.
 */

import { ORCHESTRATOR_NAME } from "./windowTitles.js";

export const SSH_PASSPHRASE = "SSH の鍵のパスフレーズ";

export type SecretUse =
  /** `index`: its place in the order `[claude] api_keys` are used in. */
  | { readonly kind: "claude-key"; readonly index: number }
  /** A variable of a profile's `secret_env`; `name`: the profile's. */
  | {
      readonly kind: "profile";
      readonly name: string;
      readonly variable: string;
    }
  /** The same variable, as an Agent was opened with it. */
  | {
      readonly kind: "agent";
      readonly name: string;
      readonly variable: string;
    }
  | { readonly kind: "orchestrator"; readonly variable: string }
  | {
      readonly kind: "extension";
      readonly repository: string;
      readonly slot: string;
    }
  /** `name`: its own (`secretRefName`). */
  | { readonly kind: "for-agents"; readonly name: string }
  | { readonly kind: "ssh-key" }
  /** `key`: its file, or the reference it is at. */
  | { readonly kind: "ssh-passphrase"; readonly key: string };

interface UseSaid {
  /** A list's title, short enough to be read there. */
  readonly name: string;
  /**
   * Whose it is, or what tells it from another of that name; absent: the name
   * says it.
   */
  readonly of?: string;
  readonly place: string;
}

const variableOf = (of: string, name: string): UseSaid => ({
  name,
  of,
  place: `${of}の ${name}`,
});

export const CLAUDE_KEY = "Claude の API キー";

export function wordsOfUse(use: SecretUse): UseSaid {
  switch (use.kind) {
    case "claude-key":
      return {
        name: CLAUDE_KEY,
        ...(use.index === 0
          ? {}
          : { of: `${String(use.index + 1)} 番目に使うキー` }),
        place: "サブスクリプションの枠が尽きたときの Claude",
      };
    case "profile": {
      const of = `プロファイル「${use.name}」`;
      return variableOf(of, use.variable);
    }
    case "agent": {
      const of = `エージェント「${use.name}」`;
      return variableOf(of, use.variable);
    }
    case "orchestrator":
      return {
        name: use.variable,
        of: ORCHESTRATOR_NAME,
        place: `${ORCHESTRATOR_NAME} の ${use.variable}`,
      };
    case "extension": {
      const of = `拡張機能 ${use.repository}`;
      return { name: use.slot, of, place: `${of} の ${use.slot}` };
    }
    case "for-agents":
      return {
        name: use.name,
        of: "エージェントに使わせる",
        place: "エージェントが頼むコマンドとブラウザへの入力",
      };
    case "ssh-key":
      return { name: "SSH の秘密鍵", place: "SSH の署名" };
    case "ssh-passphrase":
      return {
        name: use.key,
        of: SSH_PASSPHRASE,
        place: `SSH の鍵 ${use.key}`,
      };
  }
}

/** `OPENAI_API_KEY（プロファイル「Codex」）`. */
export function purposeWords(use: SecretUse): string {
  const { name, of } = wordsOfUse(use);
  return of === undefined ? name : `${name}（${of}）`;
}

/**
 * Each a clause: 「登録するまで、」 and 「削除すると、」 go before it.
 * Profiles, and Agents, are said together.
 */
export function withoutWords(uses: readonly SecretUse[]): readonly string[] {
  const named = (kind: "profile" | "agent") =>
    [
      ...new Set(
        uses.flatMap((use) => (use.kind === kind ? [`「${use.name}」`] : [])),
      ),
    ].join("");
  const clause = (use: SecretUse): string => {
    switch (use.kind) {
      case "claude-key":
        return "Claude のサブスクリプションの枠が尽きても、この API キーには切り替わりません";
      case "profile":
        return `プロファイル${named("profile")}のエージェントを始められません`;
      case "agent":
        return `エージェント${named("agent")}を開き直せません`;
      case "orchestrator":
        return "Orchestrator のエージェントを始められません";
      case "extension":
        return `拡張機能 ${use.repository} は ${use.slot} を読めません`;
      case "for-agents":
        return "エージェントは、これを使うコマンドやブラウザでの入力を頼めません";
      case "ssh-key":
        return "DevHub はこの鍵で SSH の署名ができません";
      case "ssh-passphrase":
        return `DevHub は SSH の鍵 ${use.key} を開けません`;
    }
  };
  return [...new Set(uses.map(clause))];
}
