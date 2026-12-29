import { ThemeCatalog } from "./theme.js";

export function builtin(name: string) {
  const theme = new ThemeCatalog().find(name);
  if (!theme) throw new Error(`no ${name}`);
  return theme;
}
