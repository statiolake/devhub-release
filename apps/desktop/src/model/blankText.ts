/** `text` with every character but its line ends a blank: what follows it keeps its place. */
export const blankText = (text: string): string =>
  text.replace(/[^\n]/gu, (one) => " ".repeat(one.length));
