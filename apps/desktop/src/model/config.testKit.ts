/** What the tests of `settings.toml` ask of it: a file made of settings, and what a refusal says. */

import { thrownBy } from "./failure.testKit.js";
import {
  type Config,
  configDocument,
  defaultConfig,
  parseConfig,
} from "./config.js";
import {
  ConfigError,
  type ConfigDiagnostic,
  type ValidationCode,
} from "./configError.js";
import { defaultsOf } from "./configTables/declare.js";
import { CONFIG_SCHEMA_VERSION } from "./configTables/index.js";
import { ORCHESTRATOR } from "./configTables/orchestrator.js";
import { configOntoDocument } from "./configWriting.js";
import { updateTomlDocument } from "./tomlDocument.js";
import { spelled } from "./tomlPath.js";

/** The default settings, with what each section named says instead. */
export function configWith(sections: {
  readonly [Name in keyof Config]?: Partial<Config[Name]>;
}): Config {
  const config = defaultConfig();
  const said = Object.entries(sections).map(([name, section]) => [
    name,
    Object.assign({}, config[name as keyof Config], section),
  ]);
  return Object.assign({}, config, Object.fromEntries(said));
}

/** `[orchestrator]` of a file that does not have it. */
export const DEFAULT_ORCHESTRATOR = defaultsOf(ORCHESTRATOR);

/** The file that says `config`, from one that says nothing. */
export const fileOf = (config: Config): string =>
  configOntoDocument(`version = ${String(CONFIG_SCHEMA_VERSION)}\n`, config);

/** The file that says every key of `config`, those at their defaults too. */
export const fullFileOf = (config: Config): string =>
  updateTomlDocument("", configDocument(config));

export const codeOf = (run: () => unknown): ValidationCode | undefined =>
  thrownBy(run, ConfigError)?.code;

/** The first line of a settings file: what it is written in, which nothing here is about. */
export const VERSION = "version = 1";
export const MINIMAL = `${VERSION}\n`;
/** The settings file that says `body` after it. */
export const settings = (body: string): string => `${MINIMAL}${body}`;
export const EMPTY_FONT = settings('[appearance]\nterminal_font_family = ""\n');

/** What a refusal says: its code, the key, and where it moved or why it went. */
export function refusalOf(text: string): SaidDiagnostic | undefined {
  const refused = thrownBy(() => parseConfig(text), ConfigError);
  return refused && asSaid(refused.diagnostic);
}

type SaidDiagnostic = Omit<ConfigDiagnostic, "path" | "entry" | "deletes"> & {
  readonly path?: string;
  readonly entry?: string;
  readonly deletes?: readonly string[];
};

/** `diagnostic` with its places as a sentence names them. */
export function asSaid({
  path,
  entry,
  deletes,
  ...rest
}: ConfigDiagnostic): SaidDiagnostic {
  return {
    ...rest,
    ...(path === undefined ? {} : { path: spelled(path) }),
    ...(entry === undefined ? {} : { entry: spelled(entry) }),
    ...(deletes === undefined ? {} : { deletes: deletes.map(spelled) }),
  };
}

export function pathOf(run: () => unknown): string | undefined {
  const refused = thrownBy(run, ConfigError);
  return refused && asSaid(refused.diagnostic).path;
}
