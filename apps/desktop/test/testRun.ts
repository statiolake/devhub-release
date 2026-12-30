/**
 * A vitest run's folder, first of the global setups: its workers are given it
 * as their temporary place, and it goes last.
 */
import { openTestRun } from "../src/model/temp.testKit";

export default (): (() => void) => openTestRun().end;
