/**
 * The sections of the Settings window, by the name main opens one by, in the
 * order they are shown, which is a Mac's: what applies to the whole app
 * first, the collections next (in the order they appear in the sidebar), the
 * surfaces after them, and Advanced last. Each is what its tab says, and what
 * a sentence that sends the person there calls it.
 */
export const SETTINGS_SECTION_NAMES = {
  General: "一般",
  Workspaces: "ワークスペース",
  Agents: "エージェント",
  Actions: "アクション",
  Keyboard: "キーボード",
  Terminal: "ターミナル",
  Editor: "エディタ",
  Extensions: "拡張機能",
  Secrets: "シークレット",
  Trust: "信頼",
  Advanced: "詳細",
} as const;

export type SettingsSection = keyof typeof SETTINGS_SECTION_NAMES;

export const SETTINGS_SECTIONS = Object.keys(
  SETTINGS_SECTION_NAMES,
) as readonly SettingsSection[];

/** A section and, of the Editor's, the language whose server is to be added: as the hash and the push say it. */
export function settingsPlace(
  section: SettingsSection,
  language?: string,
): string {
  return language === undefined ? section : `${section}/${language}`;
}

/** `settingsPlace`, read. */
export function readSettingsPlace(place: string): {
  readonly section: SettingsSection;
  readonly language?: string;
} {
  const [named, ...language] = place.split("/");
  const section = SETTINGS_SECTIONS.find((one) => one === named);
  if (section === undefined)
    throw new Error(`The settings have no section "${place}"`);
  return language.length === 0
    ? { section }
    : { section, language: language.join("/") };
}
