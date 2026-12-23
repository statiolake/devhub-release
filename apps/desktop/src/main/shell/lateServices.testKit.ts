/** DevHub's services for a test's `AppController`: the ones it gives. */

import { type Answers, fakeOf } from "../../model/fake.testKit.js";
import { LateServices, type StartedServices } from "./lateServices.js";

/**
 * The services as made, of which `given` are the test's own (each as much of
 * one as the test uses). The use of another
 * one is refused (`fakeOf`).
 */
export function servicesWith(given: Answers<StartedServices>): LateServices {
	const services = new LateServices();
	services.make(fakeOf<StartedServices>("Services", given));
	return services;
}
