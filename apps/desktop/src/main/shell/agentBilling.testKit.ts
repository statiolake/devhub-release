import { anExecResult } from "../runtime/runtime.testKit.js";
import { anAgentProfileId } from "../../model/ids.testKit.js";
import type { AgentProfileId } from "../../model/ids.js";
import { aConfiguredAgentProfile } from "../../model/configTables/agentProfiles.testKit.js";
import type { KeyState } from "../../model/apiKey.js";
import { defaultConfig, type Config } from "../../model/config.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { ClaudeConfig } from "../../model/configTables/claude.js";
import type { SecretRef } from "../../model/secretRef.js";
import { SecretValue } from "../secrets/secretValue.js";
import { AgentBilling, type AgentBillingPorts } from "./agentBilling.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { UsageLimits } from "./usageLimits.js";
import type { Runtime } from "../runtime/runtime.js";
import { fakeOf } from "../../model/fake.testKit.js";

/** The one Claude profile there is where a test says no others. */
export const PROFILE = anAgentProfileId("claude");

/** A Claude profile whose `CLAUDE_CONFIG_DIR` is `configDir`, or its CLI's own. */
export const claudeProfile = (
	id: AgentProfileId,
	configDir?: string,
): ConfiguredAgentProfile =>
	aConfiguredAgentProfile({
		id,
		display_name: id,
		kind: "claude",
		command: "claude",
		env: configDir === undefined ? {} : { CLAUDE_CONFIG_DIR: configDir },
	});

/**
 * An `AgentBilling` over the files in `folder`, with these settings on the
 * defaults: keys that are there until reading one says otherwise, no spend yet
 * and a plan nothing has been read of. `did` is what it asked of the Agents and of
 * the person's settings, in order; `said`, its notices.
 */
export function billingIn(
	folder: string,
	settings: {
		readonly claude?: Partial<ClaudeConfig>;
		readonly profiles?: readonly ConfiguredAgentProfile[];
	},
	ports: Partial<AgentBillingPorts> = {},
) {
	const defaults = defaultConfig();
	const config: Config = {
		...defaults,
		agent_profiles: [...(settings.profiles ?? [claudeProfile(PROFILE)])],
		claude: { ...defaults.claude, ...settings.claude },
	};
	const did: string[] = [];
	const said: BoardNotice[] = [];
	/** Each command run on the Agent's machine (a delivery file dropped). */
	const ran: (readonly string[])[] = [];
	const usageLimits = new UsageLimits();
	const month = {
		from: 0,
		spendUsd: 0,
		countedUsd: 0,
		limitUsd: 0,
		remainingUsd: 0,
	};
	/** What is known of each key: one not named here is registered. */
	const keys = new Map<string, KeyState>();
	const keyState = (source: SecretRef): KeyState =>
		keys.get(source.uri) ?? "registered";
	let credit = true;
	const billing = new AgentBilling({
		config: () => config,
		notices: noticesInto(said),
		stateFolder: folder,
		agentIds: () => new Set(),
		agentDisplayName: () => "Worker",
		conversation: async (agentId) => ({
			restart: async ({ limitLifted } = {}) => {
				did.push(
					`restart ${agentId}${limitLifted === true ? ", its limit lifted" : ""}`,
				);
			},
		}),
		keyProbe: {
			state: keyState,
			readable: (source) => keyState(source) === "registered",
			known: async (source) => keyState(source),
			settled: async (source) => keyState(source),
			learned: (source, state) => {
				keys.set(source.uri, state);
			},
		},
		apiSpend: {
			current: () => (credit ? month : { ...month, exhausted: { at: 0 } }),
			read: async () => undefined,
			get exhausted() {
				return !credit;
			},
			creditExhausted: () => {
				credit = false;
			},
		},
		asideUsed: () => {
			did.push("aside");
		},
		usageLimits,
		usageLimitsChanged: () => {
			did.push("readout");
		},
		secretResolver: () => ({
			resolve: async () => new SecretValue("s3cret-api-key"),
		}),
		secretMissing: (ref) => {
			did.push(`register ${ref}`);
		},
		launchEnvironment: () => ({}),
		machineRuntime: () =>
			fakeOf<Runtime>("Runtime", {
				exec: async ({ argv }: { readonly argv: readonly string[] }) => {
					ran.push(argv);
					return anExecResult();
				},
			}),
		changed: () => undefined,
		...ports,
	});
	return { billing, usageLimits, did, said, ran };
}
