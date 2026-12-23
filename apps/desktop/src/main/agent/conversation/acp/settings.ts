/**
 * The model, effort and mode of an ACP session, as the agent last said them, in
 * either of the shapes ACP has for them.
 */

import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import { field, stringField } from "./wire.js";
import {
	EMPTY_SESSION,
	type AgentSetting,
	type SettingName,
} from "../../../../model/conversation.js";

export class AcpSettings {
	private current: {
		model: AgentSetting;
		effort: AgentSetting;
		mode: AgentSetting;
	} = {
		model: EMPTY_SESSION.model,
		effort: EMPTY_SESSION.effort,
		mode: EMPTY_SESSION.mode,
	};

	private effortOption: string | undefined;

	/** What each is now, and what the agent offers for it. */
	get all(): Readonly<Record<SettingName, AgentSetting>> {
		return this.current;
	}

	/** The `configId` the agent knows `which` by. */
	configId(which: "model" | "effort"): string | undefined {
		return which === "model" ? "model" : this.effortOption;
	}

	/** `which` is `value` now, of the choices it had. */
	set(which: SettingName, value: string): void {
		this.current[which] = { ...this.current[which], current: value };
	}

	read(
		configOptions: JsonValue | undefined,
		modes: JsonValue | undefined,
	): void {
		if (Array.isArray(configOptions)) {
			for (const option of configOptions) {
				if (!isJsonObject(option)) continue;
				const category =
					stringField(option, "category") ?? stringField(option, "id");
				const which: SettingName | undefined =
					category === "model"
						? "model"
						: category === "mode"
							? "mode"
							: category === "thought_level"
								? "effort"
								: undefined;
				if (which === undefined) continue;
				if (which === "effort") this.effortOption = stringField(option, "id");
				const choices = field(option, "options");
				this.current[which] = {
					current: stringField(option, "currentValue"),
					choices: (Array.isArray(choices) ? choices : []).flatMap((choice) => {
						if (!isJsonObject(choice)) return [];
						const value = stringField(choice, "value");
						if (value === undefined) return [];
						const detail = stringField(choice, "description");
						return [
							{
								id: value,
								label: stringField(choice, "name") ?? value,
								...(detail === undefined ? {} : { detail }),
							},
						];
					}),
				};
			}
		}
		// The older `modes` shape, which ACP keeps beside config options.
		if (isJsonObject(modes) && this.current.mode.choices.length === 0) {
			const available = field(modes, "availableModes");
			this.current.mode = {
				current: stringField(modes, "currentModeId"),
				choices: (Array.isArray(available) ? available : []).flatMap((mode) =>
					isJsonObject(mode) && stringField(mode, "id") !== undefined
						? [
								{
									id: stringField(mode, "id")!,
									label: stringField(mode, "name") ?? stringField(mode, "id")!,
								},
							]
						: [],
				),
			};
		}
	}
}
