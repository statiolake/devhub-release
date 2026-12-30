/**
 * What a phone may reach of what the pages and main say to each other
 * (`docs/web-ui.md`, "What a phone may do"): of the families named here, the
 * members that say so (`phone`, `ipc/calls.ts`). The server's table
 * (`main/web/webCalls.ts`) and the phone's page (`web/`) both read it here.
 *
 * It takes both: a family not named here is not the phone's, whatever its
 * members say, and a member that does not say is not, in a family that is.
 *
 * What the window's document asks alone and the phone asks too is a family of
 * the phone's own beside the window's (`PHONE_CONVERSATION_CALLS`,
 * `PHONE_INTENT_CALLS`), and so is what only the phone's page asks
 * (`PHONE_EDIT_CALLS`, `PHONE_PAGE_CALLS`, `PHONE_STREAM_CALLS`): no page of DevHub's reaches
 * those (`phoneIpc`, `main/pageIpc.ts`).
 */

import { AGENT_ACTION_CALLS } from "./agentActions.js";
import {
	AGENT_PROFILE_CALLS,
	APPEARANCE_CALLS,
	PHONE_INTENT_CALLS,
	PROJECTION_CALLS,
} from "./appShell.js";
import {
	type Family,
	type PhoneUse,
	type PhoneAsker,
	isPhones,
} from "./calls.js";
import { PHONE_CONVERSATION_CALLS, PHONE_EDIT_CALLS } from "./conversation.js";
import { DRAFT_CALLS } from "./drafts.js";
import { ESCALATION_EMBED_CALLS } from "./escalationEmbeds.js";
import { LINK_CALLS } from "./links.js";
import { ORCHESTRATOR_CALLS } from "./orchestrator.js";
import { ORCHESTRATOR_BOARD_CALLS } from "./orchestratorBoard.js";
import { PAGE_CALLS } from "./page.js";
import { PICKER_CALLS } from "./picker.js";
import { REPOSITORY_STATUS_CALLS } from "./repositoryStatus.js";
import { ROW_CALLS } from "./rows.js";
import { SLIDE_CALLS } from "./slides.js";
import { USAGE_LIMIT_CALLS } from "./usageLimits.js";
import { WEB_PICTURE_CALLS } from "./webPicture.js";
import { PHONE_PAGE_CALLS, PHONE_STREAM_CALLS } from "./webWire.js";
import { WORKSPACE_OPENING_CALLS } from "./workspaceOpening.js";

export const PHONE_FAMILIES = [
	AGENT_ACTION_CALLS,
	AGENT_PROFILE_CALLS,
	APPEARANCE_CALLS,
	DRAFT_CALLS,
	ESCALATION_EMBED_CALLS,
	LINK_CALLS,
	ORCHESTRATOR_BOARD_CALLS,
	ORCHESTRATOR_CALLS,
	PAGE_CALLS,
	PHONE_CONVERSATION_CALLS,
	PHONE_EDIT_CALLS,
	PHONE_INTENT_CALLS,
	PHONE_PAGE_CALLS,
	PHONE_STREAM_CALLS,
	PICKER_CALLS,
	PROJECTION_CALLS,
	REPOSITORY_STATUS_CALLS,
	ROW_CALLS,
	SLIDE_CALLS,
	USAGE_LIMIT_CALLS,
	WEB_PICTURE_CALLS,
	WORKSPACE_OPENING_CALLS,
] as const satisfies readonly Family<
	Readonly<Record<string, unknown>>,
	PhoneAsker | undefined
>[];

const members = PHONE_FAMILIES.flatMap((family) => Object.values(family));

export interface PhoneCall {
	readonly kind: "call";
	readonly channel: string;
	readonly phone: PhoneUse;
	readonly asker: PhoneAsker | undefined;
}

export const PHONE_CALLS: ReadonlyMap<string, PhoneCall> = new Map(
	members
		.filter(
			(member): member is typeof member & PhoneCall =>
				member.kind === "call" && isPhones(member),
		)
		.map((member) => [member.channel, member]),
);

/** The states a phone's page hears: as its stream opens, and as each changes. */
export const PHONE_STATES: readonly string[] = members
	.filter(({ phone }) => phone === "hears")
	.map(({ channel }) => channel);
