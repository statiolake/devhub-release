/**
 * The acts that cannot be taken back, break something or reach others: the
 * person decides each, unless they left it to the Agents beforehand. The one
 * list: the leader's charter, the screener's criteria (`SCREENER_CRITERIA`),
 * the examples of a question (`KIND_CARDS`), the grant (`grantMessage`) and
 * its refusal (`permissionProblem`) are built from it.
 *
 * **What holds it.** `refused` are the words no entry of `[orchestrator]
 * permissions` may have, so that none of these is granted beforehand; an
 * entry is a `devhub --tell` command prefix. That is all DevHub checks: a
 * shell command an Agent runs (`git push --force`, `gh pr merge`) is not
 * looked at for any of them. An act whose words say `unseen` is not
 * recognised even in that list, and rests on the Agents reading the rule.
 *
 * The words are exact enough to leave out what an Agent does as a matter of
 * course: merging a working branch into another working branch, and clearing
 * away a worktree with no work left in it. Work left is what keeps a worktree
 * from being cleaned up (`checkTaskWorktrees`): what would be lost with it is
 * in the act.
 */

interface Act {
  readonly ja: string;
  readonly en: string;
  readonly held:
    | { readonly refused: readonly string[] }
    /** Why no word of an entry tells it. */
    | { readonly unseen: string };
}

export const IRREVERSIBLE_ACTS = {
  delete: {
    ja: "作業が残っていないワークツリーを除くデータ・ブランチ・コミットしていない変更・どのブランチにもないコミットなどの削除",
    en: "deleting data, branches, uncommitted changes, commits on no branch and the like (not a worktree with no work left in it)",
    held: { refused: ["delete", "remove", "rm"] },
  },
  forcePush: {
    ja: "force-push",
    en: "a force-push",
    held: { refused: ["force", "push"] },
  },
  merge: {
    ja: "main など共有ブランチへのマージ",
    en: "a merge into a shared branch such as main",
    held: { refused: ["merge"] },
  },
  release: {
    ja: "リリース",
    en: "a release",
    held: { refused: ["release"] },
  },
  deploy: {
    ja: "デプロイ",
    en: "a deploy",
    held: { refused: ["deploy"] },
  },
  production: {
    ja: "本番への apply や作業",
    en: "an apply or other work on production",
    held: { unseen: "no command says which environment it works on" },
  },
  contact: {
    ja: "Slack・メールなどでの他人・外部・マスターへのメッセージ",
    en: "a message to others, outside or to the master (Slack, mail)",
    held: { refused: ["send-external"] },
  },
  money: {
    ja: "お金がかかること",
    en: "spending money",
    held: { unseen: "no command says what it costs" },
  },
  access: {
    ja: "権限や公開範囲の変更",
    en: "a change of permissions or of who can see something",
    // Making something public is seen; a change of permissions is not.
    held: { refused: ["publish"] },
  },
} as const satisfies Readonly<Record<string, Act>>;

const ACTS: readonly Act[] = Object.values(IRREVERSIBLE_ACTS);

/** The acts as one list, for a sentence or a bracket. */
export const IRREVERSIBLE = {
  ja: ACTS.map((act) => act.ja).join("、"),
  en: ACTS.map((act) => act.en).join(", "),
} as const;

/** The words that make an entry of `[orchestrator] permissions` one of the acts. */
export const IRREVERSIBLE_WORDS: readonly string[] = ACTS.flatMap(({ held }) =>
  "refused" in held ? held.refused : [],
);
