/**
 * The model, effort and mode of an ACP session, as the agent last said them, in
 * either of the shapes ACP has for them.
 */

import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import { objectsField, stringField } from "./wire.js";
import {
	EMPTY_SESSION,
	type AgentSetting,
	type SettingName,
} from "../../../../model/conversation.js";

export class AcpSettings {
	private current: Record<SettingName, AgentSetting> = {
		model: EMPTY_SESSION.model,
		effort: EMPTY_SESSION.effort,
		mode: EMPTY_SESSION.mode,
	};

	/** The option the agent keeps each by. The model's is `model` until it says. */
	private readonly options: {
		model: string;
		effort: string | undefined;
	} = { model: "model", effort: undefined };

	/** What each is now, and what the agent offers for it. */
	get all(): Readonly<Record<SettingName, AgentSetting>> {
		return this.current;
	}

	/** The `configId` the agent knows `which` by. */
	configId(which: Exclude<SettingName, "mode">): string | undefined {
		return this.options[which];
	}

	/** The setting a request about `option` is of; none named: the mode's, which has a request of its own. */
	settingOf(option: string | undefined): SettingName {
		if (option === undefined) return "mode";
		return option === this.options.model ? "model" : "effort";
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
				const id = stringField(option, "id");
				if (which !== "mode" && id !== undefined) this.options[which] = id;
				this.current[which] = {
					current: stringField(option, "currentValue"),
					choices: objectsField(option, "options").flatMap((choice) => {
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
			this.current.mode = {
				current: stringField(modes, "currentModeId"),
				choices: objectsField(modes, "availableModes").flatMap((mode) =>
					stringField(mode, "id") !== undefined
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
