import {
	isPreferenceKind,
	type ModelSpec,
	PREFERENCE_KINDS,
	type SettingsChange,
} from "@hatchlight/core/types";
import { canBePreferred, isLocal } from "@hatchlight/tools";
import type { Api } from "./api";
import {
	COMMON_HELP,
	type Command,
	EXIT,
	json,
	table,
	UsageError,
} from "./command";

/** The model a name means, by its id or without `local/`, if it may be preferred. */
async function preferable(api: Api, name: string): Promise<ModelSpec> {
	const models = await api.models();
	const model =
		models.find((m) => m.id === name) ??
		models.find((m) => m.id === `local/${name}`);
	if (!model) {
		const id = name.replace(/^local\//, "");
		const { models: catalog } = await api.localModels();
		throw new UsageError(
			catalog.some((m) => m.id === id)
				? `${name} is not installed. Install it with \`hatchlight install ${id}\`.`
				: `No model ${name}. See \`hatchlight models\`.`,
		);
	}
	if (!isLocal(model)) {
		throw new UsageError(
			`${model.id} does not run on this computer. Only local models can be preferred, so a preference never spends.`,
		);
	}
	if (!canBePreferred(model)) {
		throw new UsageError(
			`${model.id} cannot be preferred: only models that make pictures can.`,
		);
	}
	return model;
}

/** The models a person says to use when a generation names none. */
export const PREFER_COMMANDS: Record<string, Command> = {
	prefer: {
		summary: "Say which model to use when none is named",
		usage: `Usage: hatchlight prefer
       hatchlight prefer <model> [--kind <k>]
       hatchlight prefer --clear [--kind <k>]

Sets the local model used when none is named, for any prompt or for prompts
of a kind, in \`hatchlight generate\`, by agents and by other apps. It comes
before the models you picked most in comparisons. Without a model, lists
what is set.

  --kind <k>        ${PREFERENCE_KINDS.slice(0, 5).join(", ")},
                    ${PREFERENCE_KINDS.slice(5).join(", ")} (default any)
  --clear           Clear every preference, or with --kind that one
${COMMON_HELP}`,
		options: {
			kind: { type: "string" },
			clear: { type: "boolean", default: false },
		},
		remote: ([name], values) =>
			name === undefined && values.clear !== true
				? null
				: "an API token cannot change preferences.",
		async run(values, [name, ...extra], { api, io }) {
			const { kind } = values;
			const clear = values.clear === true;
			if (kind !== undefined && !isPreferenceKind(kind)) {
				throw new UsageError(
					`--kind takes one of ${PREFERENCE_KINDS.join(", ")}.`,
				);
			}
			if (extra.length > 0) throw new UsageError("Give one model.");
			if (clear && name !== undefined) {
				throw new UsageError("Give a model or --clear, not both.");
			}
			if (name === undefined && !clear && kind !== undefined) {
				throw new UsageError("Give a model or --clear with --kind.");
			}
			if (name !== undefined || clear) {
				const model = name === undefined ? null : await preferable(api, name);
				const kinds = kind ? [kind] : model ? ["any"] : PREFERENCE_KINDS;
				const preferredModels: SettingsChange["preferredModels"] =
					Object.fromEntries(kinds.map((k) => [k, model?.id ?? null]));
				const saved = await api.setSettings({ preferredModels });
				// A server from before preferences ignores them, and answers as
				// if all went well.
				if (!saved.preferredModels) {
					throw new Error(
						"The Hatchlight running does not know preferences, so nothing was changed. Update Hatchlight, or restart it if it was updated while running.",
					);
				}
				if (values.json) {
					json(io, saved.preferredModels);
				} else if (model) {
					io.err(`Preferred for ${kinds[0]}: ${model.id}`);
				} else {
					io.err(
						kind
							? `No model is preferred for ${kind} now.`
							: "No model is preferred now.",
					);
				}
				return EXIT.ok;
			}
			// A server from before preferences has none.
			const { preferredModels = {} } = await api.settings();
			if (values.json) {
				json(io, preferredModels);
				return EXIT.ok;
			}
			const models = await api.models();
			const rows = PREFERENCE_KINDS.flatMap((k) => {
				const id = preferredModels[k];
				if (!id) return [];
				const model = models.find((m) => m.id === id);
				return [[k, id, model?.name ?? "not installed: not used"]];
			});
			if (rows.length === 0) {
				io.err(
					"No model is preferred. Set one with: hatchlight prefer <model> [--kind <kind>]",
				);
				return EXIT.ok;
			}
			for (const line of table(rows)) io.out(line);
			return EXIT.ok;
		},
	},
};
