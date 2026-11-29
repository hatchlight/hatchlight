import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
	isImproveWith,
	isTranslateWith,
	PREFERENCE_KINDS,
	type Settings,
	type SettingsChange,
	type UserContext,
} from "./types";

/** Nothing is spent until asked: the model on this computer, if installed. */
export const DEFAULT_SETTINGS: Settings = {
	translateWith: "local",
	improveWith: "auto",
	assistantWith: "auto",
	otherAppsPaid: false,
	otherAppsModel: null,
	otherAppsSampling: false,
	blindPicks: false,
	writerModel: null,
	eyesModel: null,
	preferredModels: {},
};

export interface SettingsStore {
	get(ctx: UserContext): Promise<Settings>;
	set(ctx: UserContext, change: SettingsChange): Promise<Settings>;
}

/** The preferred models in what a file holds: kinds and ids only. */
function preferredModelsIn(value: unknown): Settings["preferredModels"] {
	const found: Settings["preferredModels"] = {};
	if (!value || typeof value !== "object") return found;
	for (const kind of PREFERENCE_KINDS) {
		if (!Object.hasOwn(value, kind)) continue;
		const id = (value as Record<string, unknown>)[kind];
		if (typeof id === "string" && id) found[kind] = id;
	}
	return found;
}

type SettingsFile = Record<string, Partial<Settings>>;

/** Settings in a JSON file, one entry per user. */
export class FileSettingsStore implements SettingsStore {
	/** Serializes changes so concurrent ones cannot overwrite each other. */
	private pending: Promise<unknown> = Promise.resolve();

	constructor(private path: string) {}

	private async read(): Promise<SettingsFile> {
		const file = Bun.file(this.path);
		if (!(await file.exists())) return {};
		return (await file.json().catch(() => ({}))) as SettingsFile;
	}

	async get(ctx: UserContext): Promise<Settings> {
		const mine = (await this.read())[ctx.userId] ?? {};
		return {
			translateWith: isTranslateWith(mine.translateWith)
				? mine.translateWith
				: DEFAULT_SETTINGS.translateWith,
			improveWith: isImproveWith(mine.improveWith)
				? mine.improveWith
				: DEFAULT_SETTINGS.improveWith,
			assistantWith: isImproveWith(mine.assistantWith)
				? mine.assistantWith
				: DEFAULT_SETTINGS.assistantWith,
			otherAppsPaid: mine.otherAppsPaid === true,
			otherAppsModel:
				typeof mine.otherAppsModel === "string" ? mine.otherAppsModel : null,
			otherAppsSampling: mine.otherAppsSampling === true,
			blindPicks:
				typeof mine.blindPicks === "boolean"
					? mine.blindPicks
					: DEFAULT_SETTINGS.blindPicks,
			writerModel:
				typeof mine.writerModel === "string" ? mine.writerModel : null,
			eyesModel: typeof mine.eyesModel === "string" ? mine.eyesModel : null,
			preferredModels: preferredModelsIn(mine.preferredModels),
		};
	}

	set(ctx: UserContext, change: SettingsChange): Promise<Settings> {
		const next = this.pending.then(async () => {
			const data = await this.read();
			const { preferredModels, ...rest } = change;
			const mine = { ...data[ctx.userId], ...rest };
			if (preferredModels) {
				// One kind at a time, so changes made at once are all kept.
				mine.preferredModels = preferredModelsIn({
					...preferredModelsIn(mine.preferredModels),
					...preferredModels,
				});
			}
			data[ctx.userId] = mine;
			await mkdir(dirname(this.path), { recursive: true });
			// Written aside and renamed, so a crash cannot leave it half written.
			const tmp = `${this.path}.${crypto.randomUUID()}.tmp`;
			await writeFile(tmp, JSON.stringify(data, null, 2));
			await rename(tmp, this.path);
			return this.get(ctx);
		});
		this.pending = next.catch(() => {});
		return next;
	}

	/** Gives `from`'s choices to `to`, unless `to` already made some. */
	moveUser(from: string, to: string): Promise<void> {
		const next = this.pending.then(async () => {
			const data = await this.read();
			if (!Object.hasOwn(data, from) || Object.hasOwn(data, to)) return;
			data[to] = data[from] as Partial<Settings>;
			delete data[from];
			await mkdir(dirname(this.path), { recursive: true });
			const tmp = `${this.path}.${crypto.randomUUID()}.tmp`;
			await writeFile(tmp, JSON.stringify(data, null, 2));
			await rename(tmp, this.path);
		});
		this.pending = next.catch(() => {});
		return next;
	}
}
