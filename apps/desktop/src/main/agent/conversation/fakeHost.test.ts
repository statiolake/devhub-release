/** The fake hosts keep the real one's rules (`conversationHost.suite.ts`). */

import { hostOn } from "./conversationHost.js";
import { describeConversationHost } from "./conversationHost.suite.js";
import { FakeHost, FakeMachine } from "./fakeHost.testKit.js";
import { HostLink } from "./hostLink.js";

describeConversationHost("the fake", async () => {
	const host = new FakeHost();
	return {
		host,
		print: (line) => host.print(line),
		end: async () => host.end(),
		lose: () => host.lose(),
	};
});

describeConversationHost("a link on the fake machine", async () => {
	const machine = new FakeMachine();
	const link = new HostLink(machine, "/state/a");
	return {
		host: hostOn(
			link,
			(session) => ({ file: "claude", args: session, env: {} }),
			({ args }, mark) => machine.host.restart(args, mark),
		),
		print: (line) => machine.host.print(line),
		end: async () => machine.endHost(),
		lose: () => machine.loseStreams(),
	};
});
