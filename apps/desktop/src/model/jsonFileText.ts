/** `value` as the text of a JSON file a person may open: indented, ended by a line break. */
export const jsonFileText = (value: unknown): string =>
  `${JSON.stringify(value, null, 2)}\n`;
