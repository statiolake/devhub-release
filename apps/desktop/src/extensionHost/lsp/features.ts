/**
 * What each feature is in the protocol: the request it is asked by
 * (`REQUESTS`), and, read from the protocol package's own declaration of
 * that request, the server capability that offers it, the client capability
 * that announces it and the method that registers it. So what a server
 * provides is read by one rule, whether its `initialize` says it or a
 * registration does.
 */

import type { LspClientFeature } from "../../model/languageServerTable.js";
import { isRecord, stringsIn } from "../../model/record.js";
import {
  CodeActionRequest,
  CompletionRequest,
  CompletionResolveRequest,
  DeclarationRequest,
  DefinitionRequest,
  DocumentFormattingRequest,
  DocumentRangeFormattingRequest,
  DocumentSymbolRequest,
  ExecuteCommandRequest,
  HoverRequest,
  ImplementationRequest,
  InlineCompletionRequest,
  PrepareRenameRequest,
  ReferencesRequest,
  RenameRequest,
  SemanticTokensRangeRequest,
  SemanticTokensRequest,
  SignatureHelpRequest,
  TypeDefinitionRequest,
} from "vscode-languageserver-protocol/node";
import type { LspTriggers } from "../../ipc/extensionHost.js";
import {
  type Feature,
  type RequestFeature,
  type TriggeredFeature,
  TRIGGERED_FEATURES,
} from "../../model/languageRequests.js";

/** What the package declares of a request. */
interface DeclaredRequest {
  readonly method: string;
  /** The method it is registered by, where that is another. */
  readonly registrationMethod?: string;
  /** The capabilities it is offered by, as paths (`renameProvider.prepareProvider`). */
  readonly capabilities: {
    readonly client?: string | undefined;
    readonly server?: string | undefined;
  };
}

const REQUESTS: Readonly<Record<RequestFeature, DeclaredRequest>> = {
  definition: DefinitionRequest,
  declaration: DeclarationRequest,
  typeDefinition: TypeDefinitionRequest,
  implementation: ImplementationRequest,
  references: ReferencesRequest,
  hover: HoverRequest,
  signatureHelp: SignatureHelpRequest,
  rename: RenameRequest,
  prepareRename: PrepareRenameRequest,
  codeAction: CodeActionRequest,
  executeCommand: ExecuteCommandRequest,
  rangeFormatting: DocumentRangeFormattingRequest,
  formatting: DocumentFormattingRequest,
  documentSymbol: DocumentSymbolRequest,
  completion: CompletionRequest,
  completionResolve: CompletionResolveRequest,
  inlineCompletion: InlineCompletionRequest,
  semanticTokens: SemanticTokensRequest,
  semanticTokensRange: SemanticTokensRangeRequest,
};

/** The method `feature` is asked by. */
export function methodOf(feature: RequestFeature): string {
  return REQUESTS[feature].method;
}

/** A feature as a server offers it. */
interface Offered {
  readonly feature: RequestFeature;
  /** The key of the server's capabilities it is under (`renameProvider`). */
  readonly provider: string;
  /** The option of that capability which must be on too (`prepareProvider`). */
  readonly option: string | undefined;
  /** The `textDocument` capability DevHub announces it by; none: it is no document's. */
  readonly client: string | undefined;
  /** The method a dynamic registration names; none: DevHub announces none (`CLIENT_CAPABILITIES`). */
  readonly registration: string | undefined;
}

const OFFERED: readonly Offered[] = (
  Object.keys(REQUESTS) as RequestFeature[]
).map((feature) => {
  const [provider = "", option] = pathOf(REQUESTS[feature].capabilities.server);
  const [of, client] = pathOf(REQUESTS[feature].capabilities.client);
  // One offered by an option of another's capability is registered with that one.
  const whole = Object.values(REQUESTS).find(
    ({ capabilities }) => capabilities.server === provider,
  );
  const ofDocument = of === "textDocument";
  return {
    feature,
    provider,
    // The package names no option for the whole document's tokens, which are
    // offered on their own as the viewport's are.
    option: feature === "semanticTokens" ? "full" : option,
    client: ofDocument ? client : undefined,
    registration: ofDocument
      ? (whole?.registrationMethod ?? whole?.method)
      : undefined,
  };
});

function pathOf(capability: string | undefined): string[] {
  return capability?.split(".") ?? [];
}

/** Whether a capability's (or a registration's) `options` offer `one`. */
function offers({ option }: Offered, options: unknown): boolean {
  if (option === undefined) return true;
  const value = isRecord(options) ? options[option] : undefined;
  return isOffered(value);
}

/** Whether the value a server gives an option it may give options of its own offers it: `true` or `{…}`. */
export function isOffered(value: unknown): boolean {
  return value === true || isRecord(value);
}

/**
 * What a server's `initialize` capabilities provide. Diagnostics are pushed
 * (`publishDiagnostics`), so every running server provides them.
 */
export function featuresOf(capabilities: unknown): Set<Feature> {
  const features = new Set<Feature>(["diagnostics"]);
  if (!isRecord(capabilities)) return features;
  for (const one of OFFERED) {
    const value = capabilities[one.provider];
    if (value === undefined || value === null || value === false) continue;
    if (offers(one, value)) features.add(one.feature);
  }
  return features;
}

/** The features a `client/registerCapability` registration adds. */
export function featuresOfRegistration(
  method: string,
  options: unknown,
): readonly Feature[] {
  return OFFERED.filter(
    (one) => one.registration === method && offers(one, options),
  ).map((one) => one.feature);
}

function triggerList(options: unknown): string[] | undefined {
  if (!isRecord(options)) return undefined;
  // Signature help's `retriggerCharacters` (`,` `)`) ask again while it shows: one list here.
  const list = [
    ...new Set(
      ["triggerCharacters", "retriggerCharacters"].flatMap((key) => {
        const value = options[key];
        return stringsIn(value).filter((one) => one !== "");
      }),
    ),
  ];
  return list.length > 0 ? list : undefined;
}

/** Each triggered feature's characters in the options `optionsOf` finds for it. */
function triggersIn(optionsOf: (one: Offered) => unknown): LspTriggers {
  const triggers: Partial<Record<TriggeredFeature, string[]>> = {};
  for (const feature of TRIGGERED_FEATURES) {
    const one = OFFERED.find((offered) => offered.feature === feature);
    const list = one && triggerList(optionsOf(one));
    if (list) triggers[feature] = list;
  }
  return triggers;
}

/** The trigger characters of a server's `initialize` capabilities, by feature. */
export function triggersOf(capabilities: unknown): LspTriggers {
  return triggersIn(({ provider }) =>
    isRecord(capabilities) ? capabilities[provider] : undefined,
  );
}

/** The trigger characters a `client/registerCapability` registration adds. */
export function triggersOfRegistration(
  method: string,
  options: unknown,
): LspTriggers {
  return triggersIn(({ registration }) =>
    registration === method ? options : undefined,
  );
}

/**
 * The features a server's `disable` switches off (`[editor.language_servers.*]`),
 * named by the client capability that announces them: never asked of it,
 * whatever it says it provides. A name DevHub asks no server yet
 * (`inlayHint`, `codeLens`, …) switches off none of today's.
 */
export function disabledFeatures(
  disable: readonly LspClientFeature[],
): ReadonlySet<Feature> {
  const names: ReadonlySet<string | undefined> = new Set(disable);
  return new Set(
    OFFERED.filter(({ client }) => names.has(client)).map(
      ({ feature }) => feature,
    ),
  );
}
