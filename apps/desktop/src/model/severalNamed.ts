/**
 * That `said` names more than one thing (`which`: how many, and of what),
 * with the ids to choose from: every reader of a name says it so.
 */
export function severalNamed(said: string, which: string, ids: string): string {
  return `${said} は ${which}に当たります。id で指定してください: ${ids}。`;
}
