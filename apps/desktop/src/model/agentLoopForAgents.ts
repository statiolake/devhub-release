export const NO_LOOP_RUNS =
  "このエージェントに動いている繰り返しはありません。";

/**
 * What an Agent that asks for a loop is told, and it alone: with the command
 * it does it by. The person's words are `agentLoop.ts`'s.
 */

/** The line that stops an Agent's own loop. */
export const LOOP_STOP_LINE = "devhub --tell agent loop stop";

/** How many loops an Agent has. */
export const ONE_LOOP = "1 つのエージェントに繰り返しは 1 つ";

/** Why a CLI's own schedule is not relied on. */
export const IDLE_CLI_STOPPED = "DevHub は待機中の CLI を止めるので";

/** The Agent has a loop of `setter`'s (`alice が`, `人が`), and asked for its own. */
export const loopOfAnother = (setter: string): string =>
  `このエージェントには${setter}設定した繰り返しがあり、${ONE_LOOP}です。それが済んだのなら ${LOOP_STOP_LINE} で終えてから設定し直し、済んでいないならそのままにして、要ることを答えに書いてください。`;

export const NO_LOOP_FOR_AGENT = `${NO_LOOP_RUNS}始めるには devhub --tell agent loop <エージェント> --every <間隔> --text <指示> を使ってください。`;

/** `next` asked of a loop whose interval, `every` in words, was given. */
export const loopIsFixed = (every: string): string =>
  `この繰り返しの間隔は ${every} に決められているので、次に来る時は変えられません。用が済んだなら ${LOOP_STOP_LINE} で終えてください。`;
