/**
 * The acts that cannot be taken back, break something or reach others: the
 * person decides each, unless they left it to the Agents beforehand. The one
 * list everything that names them is built from.
 *
 * **What holds it.** `refused` are the words no entry of `[orchestrator]
 * permissions` may have, so that none of these is granted beforehand; an entry
 * is a `devhub --tell` command prefix. That is all DevHub checks: a shell
 * command an Agent runs (`git push --force`, `gh pr merge`) is not looked at
 * for any of them. An act whose words say `unseen` is not recognised even in
 * that list, and rests on the Agents reading the rule.
 *
 * The words are exact enough to leave out what an Agent does as a matter of
 * course: merging a working branch into another working branch, and clearing
 * away a worktree with no work left in it.
 */

import { LOOSE_COMMITS, UNCOMMITTED } from "./workAtRisk.js";
import type { Words } from "./escalationKinds.js";
interface Act extends Words {
  readonly held:
    | { readonly kind: "refused"; readonly words: readonly string[] }
    /** Why no word of an entry tells it. */
    | { readonly kind: "unseen"; readonly why: string };
}

export const IRREVERSIBLE_ACTS = {
  delete: {
    ja: `作業が残っていないワークツリーを除くデータ・ブランチ・${UNCOMMITTED}・${LOOSE_COMMITS}などの削除`,
    en: "deleting data, branches, uncommitted changes, commits on no branch and the like (not a worktree with no work left in it)",
    held: { kind: "refused", words: ["delete", "remove", "rm"] },
  },
  forcePush: {
    ja: "force-push",
    en: "a force-push",
    held: { kind: "refused", words: ["force", "push"] },
  },
  merge: {
    ja: "main など共有ブランチへのマージ",
    en: "a merge into a shared branch such as main",
    held: { kind: "refused", words: ["merge"] },
  },
  release: {
    ja: "リリース",
    en: "a release",
    held: { kind: "refused", words: ["release"] },
  },
  deploy: {
    ja: "デプロイ",
    en: "a deploy",
    held: { kind: "refused", words: ["deploy"] },
  },
  production: {
    ja: "本番への apply や作業",
    en: "an apply or other work on production",
    held: {
      kind: "unseen",
      why: "no command says which environment it works on",
    },
  },
  contact: {
    ja: "Slack・メールなどでの他人・外部・マスターへのメッセージ",
    en: "a message to others, outside or to the master (Slack, mail)",
    held: { kind: "refused", words: ["send-external"] },
  },
  money: {
    ja: "お金がかかること",
    en: "spending money",
    held: { kind: "unseen", why: "no command says what it costs" },
  },
  access: {
    ja: "権限や公開範囲の変更",
    en: "a change of permissions or of who can see something",
    // Making something public is seen; a change of permissions is not.
    held: { kind: "refused", words: ["publish"] },
  },
} as const satisfies Readonly<Record<string, Act>>;

const ACTS: readonly Act[] = Object.values(IRREVERSIBLE_ACTS);

export const IRREVERSIBLE = {
  ja: ACTS.map((act) => act.ja).join("、"),
  en: ACTS.map((act) => act.en).join(", "),
} as const;

export const IRREVERSIBLE_WORDS: readonly string[] = ACTS.flatMap(({ held }) =>
  held.kind === "refused" ? held.words : [],
);

export const IRREVERSIBLE_IS = "取り消せない・壊す・外に届く";
