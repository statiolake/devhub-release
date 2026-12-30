/** `which`: how many, and of what; `ids`: what to choose from. */
export function severalNamed(said: string, which: string, ids: string): string {
  return `${said} は ${which}に当たります。id で指定してください: ${ids}。`;
}
