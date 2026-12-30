import type { RpcChannel } from "./extensionHost.js";
import type { HostIdentity } from "./extensionHost.js";

export const aHostIdentity = (
	over: Partial<HostIdentity> = {},
): HostIdentity => ({
	roles: ["machine", "toolchain"],
	pid: 1,
	node: "v24",
	digest: "",
	...over,
});

/** As on a framed port, a message crosses as JSON and after the post. */
export function channelPair(): [RpcChannel, RpcChannel] {
	type Side = {
		onMessage?: (message: unknown) => void;
		onClose?: () => void;
		closed: boolean;
	};
	const sides: [Side, Side] = [{ closed: false }, { closed: false }];
	const channel = (me: Side, other: Side): RpcChannel => ({
		post(message) {
			const copy = JSON.parse(JSON.stringify(message)) as unknown;
			queueMicrotask(() => {
				if (!other.closed) other.onMessage?.(copy);
			});
		},
		listen(onMessage, onClose) {
			me.onMessage = onMessage;
			me.onClose = onClose;
		},
		close() {
			for (const side of [me, other]) {
				if (side.closed) continue;
				side.closed = true;
				queueMicrotask(() => side.onClose?.());
			}
		},
	});
	return [channel(sides[0], sides[1]), channel(sides[1], sides[0])];
}
