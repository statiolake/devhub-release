import { FakePtyServer } from "./fakePtyServer.testKit.js";
import { describePtyServer } from "./ptyServer.suite.js";

describePtyServer("the PTY server in memory", () => ({
	server: new FakePtyServer(),
	root: "/work",
}));
