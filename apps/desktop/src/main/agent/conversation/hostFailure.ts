/**
 * Why the link to an Agent's host could not do what it was asked: each kind
 * of failure, its words for the person, and the one rule of which failures
 * are the machine's.
 */

import { Refusal } from "../../../model/refusal.js";
import { failureWithoutLinks } from "../../../model/withoutLinks.js";
import { failureLine, NamedFailure } from "../../../model/failure.js";

/** Why the link to a host could not do what it was asked. */
export type HostLinkFailureCode =
	/** The host never wrote its `pid`, or ended before it did. */
	| "host_not_started"
	/** A write found no host running to take it. */
	| "host_gone"
	/** The state directory, or a file the contract says is in it, is not there. */
	| "state_missing"
	/** The journal is shorter than what was already read from it. */
	| "journal_truncated"
	/** The stream following the journal stopped for another reason. */
	| "stream_lost"
	/**
	 * A write did not complete: refused, or, for what DevHub writes of its own
	 * (a mark, a record), not taken before its deadline.
	 */
	| "write_failed"
	/**
	 * A line's write was not answered: not taken before its deadline, or the
	 * machine went out of reach under it. The line may have reached the CLI
	 * or not; nothing on this side says which.
	 */
	| "write_unanswered"
	/**
	 * A read DevHub needed of the host or its machine (opening the host, its
	 * small files, the end of its journal) did not complete: the machine did
	 * not answer in time, could not be reached, or could not run it.
	 */
	| "read_failed"
	/**
	 * A read or write the machine refused because DevHub stopped connecting
	 * to it until the person signs in again (`machine_sign_in_failed`): the
	 * host is out of reach as for `read_failed`, for as long as the sign-in
	 * stands, which no number of attempts makes shorter.
	 */
	| "sign_in_failed"
	/** The host's files say something the contract does not allow. */
	| "unreadable"
	/**
	 * A restart stopped the CLI and set the next one going, but not every
	 * process the old CLI started could be stopped (`processTree.ts`).
	 */
	| "left_running"
	/**
	 * The host cannot start its CLI again itself: an earlier DevHub's, whose
	 * records do not say which process its CLI is, or which does not take a
	 * restart's argv (`RESTART_SCRIPT`, `WRITE_EXIT.notInPlace`). Nothing was
	 * signalled; a host started in its place is the remedy (`hostOn`).
	 */
	| "not_in_place"
	/**
	 * No host could be started in the place of one that cannot start its CLI
	 * again (`AgentConversations`, `#replaceHost`). Whoever started none has said so
	 * to the person, with the program's own words as the notice's detail to
	 * copy; this failure's message is that sentence, in the person's words,
	 * so a caller that shows a failure's message shows nothing else, and one
	 * that raises a notice of its own for a failure raises none for this.
	 */
	| "not_replaced"
	/**
	 * The CLI was not to be started: its folder was not trusted or is not
	 * there, its profile gives a key as plain text. This failure's message is
	 * the refusal's, in the person's words. Asked for again it may ask them
	 * again, so it is not tried again by itself.
	 */
	| "start_refused";

/** Host files that are gone, for the person: `stateMissing` says when. */
export const STATE_GONE =
	"エージェントの CLI の記録がなくなっているため、この会話はもう読むことも送ることもできません。マシン側で削除されたか（ホームの掃除など）、DevHub のプロファイルかホームの場所が変わったか、このエージェントを含まない状態で起動した DevHub が残りものとして片付けたためです。エージェントを停止して、そのセッションを新しいエージェントで再開してください。";

/** Each failure for the person; the link's own words name its files. */
const SAID: Readonly<Record<HostLinkFailureCode, string | undefined>> = {
	host_not_started: "エージェントの CLI が起動しませんでした。",
	host_gone: "エージェントの CLI はもう動いていません。",
	state_missing: STATE_GONE,
	journal_truncated:
		"エージェントの CLI の記録が途中で切れているため、会話の続きを読めません。",
	stream_lost: "エージェントの CLI とのつながりが切れました。",
	write_failed: "エージェントの CLI に書き込めませんでした。",
	write_unanswered:
		"エージェントの CLI への書き込みに返事がなく、届いたかどうかわかりません。",
	read_failed:
		"エージェントの CLI の記録を読めませんでした。エージェントのマシンにつながるか確かめてください。",
	sign_in_failed:
		"エージェントのマシンにサインインできていないため、CLI に届きません。サインインし直してください。",
	unreadable: "エージェントの CLI の記録が DevHub に読める形ではありません。",
	left_running:
		"エージェントの CLI は止めましたが、CLI が始めたプロセスがまだ残っています。",
	not_in_place: "エージェントの CLI をそのままでは起動し直せませんでした。",
	// Its message is the person's already (`HostLinkFailureCode`).
	not_replaced: undefined,
	start_refused: undefined,
};

/** Whether `error` says the CLI's host has ended: nobody is left to hear or to answer. */
export function hostHasGone(error: unknown): error is HostLinkFailure {
	return error instanceof HostLinkFailure && error.code === "host_gone";
}

export class HostLinkFailure extends Refusal {
	constructor(
		readonly code: HostLinkFailureCode,
		message: string,
		/**
		 * For a failure of `lines`: the offset to attach from again, which is
		 * everything that was delivered whole before it.
		 */
		readonly offset: number | undefined,
		options?: ErrorOptions,
	) {
		super(message, SAID[code] ?? message, options);
		this.name = "HostLinkFailure";
	}
}

/**
 * Whether a failure is the machine's: it did not answer in time, could not be
 * reached, could not run what DevHub asked (a `PortFailure`, drawn as the
 * machine's; across the conversation engine's wire it is the same
 * `NamedFailure`, so it is told by its code), or DevHub stopped connecting to
 * it until it is signed in again. **The one rule** of what a machine failed,
 * which `linkFailure` takes a command's failure by, `lines` a stream's, and
 * `followsAgain` offers Retry by: `"sign_in"` for the last, `"machine"` for
 * the others, `undefined` for anything else.
 *
 * A machine's failure rejects one command before anything was read from it,
 * so whatever read the lines before it stands where the last whole line left
 * it, and doing the command again reads nothing twice.
 */
export function machineFailure(
	failure: unknown,
): "machine" | "sign_in" | undefined {
	if (!(failure instanceof NamedFailure)) return undefined;
	switch (failure.wire.code) {
		case "machine_timed_out":
		case "machine_unavailable":
		case "machine_command_failed":
			return "machine";
		case "machine_sign_in_failed":
			return "sign_in";
		default:
			return undefined;
	}
}

/** Whether a failure is the machine's (`machineFailure`). */
export function machineFailed(failure: unknown): failure is NamedFailure {
	return machineFailure(failure) !== undefined;
}

/** What the person is shown of a send that failed: a link's failure in its own words for them. */
export function sendFailureShown(failure: Error): string {
	return failure instanceof HostLinkFailure ? failure.shown : failure.message;
}

/** What of a link's commands a machine failed: a read, a write, or the answer to one. */
export type LinkCommandFailure = Extract<
	HostLinkFailureCode,
	"read_failed" | "write_failed" | "write_unanswered"
>;

/**
 * A command DevHub ran for a host that failed, as the link's failure when the
 * machine failed it (`machineFailure`): `code`, or `sign_in_failed` for a
 * sign-in that stands, with `said` and the machine's own words. It is the
 * same for a read as for a write: the host is out of reach for now, not over,
 * and following it again recovers (`AgentConversation.reattach`). Anything
 * else is handed on as it is: a `HostLinkFailure` already (a read too large
 * to take), or DevHub's own failure, which no attempt gets past.
 */
export function linkFailure(
	failure: unknown,
	code: LinkCommandFailure,
	said: string,
): unknown {
	if (failure instanceof HostLinkFailure) return failure;
	const machine = machineFailure(failure);
	if (machine === undefined) return failure;
	return new HostLinkFailure(
		machine === "sign_in" ? "sign_in_failed" : code,
		`${said}: ${failureWithoutLinks(failure)}`,
		undefined,
		{ cause: failure },
	);
}

/**
 * What opening a host that failed is (`openedLater`): asking the machine
 * where its home is, the read every other one needs first.
 */
export function openingFailure(failure: unknown): unknown {
	return linkFailure(
		failure,
		"read_failed",
		"DevHub はこのエージェントのホストを開けませんでした",
	);
}

/**
 * What composing the CLI a host is to start now came to, where it failed
 * (`hostOn`). One DevHub has a name for, and not the machine's, refuses this
 * start: nothing of the conversation was touched, and it can be asked for
 * again once what it says is mended. One without a name is a bug, handed on.
 */
export function engineStartFailure(failure: unknown): unknown {
	if (failure instanceof HostLinkFailure) return failure;
	const refused =
		failure instanceof Refusal
			? failure.shown
			: failure instanceof NamedFailure && machineFailure(failure) === undefined
				? failureLine(failure.wire)
				: undefined;
	if (refused !== undefined)
		return new HostLinkFailure("start_refused", refused, undefined, {
			cause: failure,
		});
	return linkFailure(
		failure,
		"read_failed",
		"DevHub はこのエージェントの CLI を起動する準備ができませんでした",
	);
}
