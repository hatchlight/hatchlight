import { describe, expect, test } from "bun:test";
import type { JobView, ModelSpec, TurnView } from "@hatchlight/core/types";
import type { Reel } from "./reel";
import { SpendGuard } from "./spend";
import {
	bestLocalModel,
	canBePreferred,
	createTools,
	defaultModel,
	preferredModel,
	type ToolContext,
} from "./tools";

const local = {
	id: "local/z",
	providerId: "local",
	name: "Z",
	media: "image",
	operations: ["generate"],
	capabilities: { aspectRatios: [], maxReferenceImages: 1, maxCount: 1 },
} as unknown as ModelSpec;
const paid = {
	...local,
	id: "fal/x",
	providerId: "fal",
	name: "X",
	pricing: { usdPerOutput: 0.04 },
} as unknown as ModelSpec;

/** A Reel that only knows its models and refuses everything else. */
function reel(): Reel & { turns: number } {
	const self = {
		turns: 0,
		models: async () => [local, paid],
		providers: async () =>
			[
				{ id: "local", hasKey: false, requiresKey: false },
				{ id: "fal", hasKey: true, requiresKey: true },
			] as never,
		session: async () => {
			throw new Error("no sessions");
		},
		createTurn: async () => {
			self.turns++;
			throw new Error("not in this test");
		},
		upload: async () => {
			throw new Error("no uploads");
		},
		gallery: async () => [],
		asset: async () => {
			throw new Error("no assets");
		},
		sessionUrl: (id: string) => `#/s/${id}`,
	};
	return self;
}

const context: ToolContext = {
	signal: new AbortController().signal,
	progress: async () => {},
};

describe("the tools for the assistant inside the app", () => {
	test("never touch files on this computer", async () => {
		const hatchlight = reel();
		const tools = createTools(hatchlight, {
			allowPaid: false,
			spend: new SpendGuard(null),
			files: false,
		});
		expect(tools.map((t) => t.name)).not.toContain("save_image");
		const generate = tools.find((t) => t.name === "generate");
		const result = await generate?.run(
			{ prompt: "a fox", reference_images: ["/etc/passwd"] },
			context,
		);
		expect(result?.isError).toBe(true);
		expect(result?.text).toContain("given by id");
		// Refused before anything was made.
		expect(hatchlight.turns).toBe(0);
	});

	test("a call whose arguments do not fit is refused, not thrown", async () => {
		const tools = createTools(reel(), {
			allowPaid: false,
			spend: new SpendGuard(null),
			files: false,
		});
		const generate = tools.find((t) => t.name === "generate");
		const result = await generate?.run(
			{ prompt: "a fox", reference_images: "ast_1" } as never,
			context,
		);
		expect(result?.isError).toBe(true);
		expect(result?.text).toContain("do not fit generate");
	});

	test("an agent the person runs may save files", () => {
		const tools = createTools(reel(), {
			allowPaid: false,
			spend: new SpendGuard(null),
			files: true,
		});
		expect(tools.map((t) => t.name)).toContain("save_image");
	});
});

describe("the character check", () => {
	const tools = (hatchlight: Reel) =>
		createTools(hatchlight, {
			allowPaid: false,
			spend: new SpendGuard(null),
			files: false,
		});
	const check = (hatchlight: Reel, args: Record<string, unknown>) =>
		tools(hatchlight)
			.find((t) => t.name === "check_consistency")
			?.run(args as never, context);

	test("says the score and what differs, and changes nothing", async () => {
		const asked: unknown[] = [];
		const hatchlight: Reel = {
			...reel(),
			checkConsistency: async (input) => {
				asked.push(input);
				return {
					score: 58,
					differences: ["coat is blue, should be green", "hair is shorter"],
					verdict: "different",
				};
			},
		};
		expect(
			tools(hatchlight).find((t) => t.name === "check_consistency")?.readOnly,
		).toBe(true);
		const result = await check(hatchlight, {
			image: "ast_2",
			like: ["ast_1"],
			traits: "green coat",
		});
		expect(result?.isError).toBeFalsy();
		expect(result?.text).toBe(
			"ast_2 scores 58/100 against ast_1: not the same character.\nDifferences:\n- coat is blue, should be green\n- hair is shorter",
		);
		expect(asked).toEqual([
			{ assetId: "ast_2", referenceAssetIds: ["ast_1"], traits: "green coat" },
		]);
	});

	test("compares with a library character's pictures and words", async () => {
		const asked: unknown[] = [];
		const rex = {
			id: "lib_rex",
			kind: "character" as const,
			name: "Rex",
			pictureIds: ["ast_1", "ast_2", "ast_3", "ast_4"],
			loras: [],
			prompt: "a corgi with a red scarf",
			notes: null,
			seed: null,
			aspectRatio: null,
			modelId: null,
			createdAt: 1,
			updatedAt: 1,
		};
		const hatchlight: Reel = {
			...reel(),
			library: async () => [
				rex,
				{ ...rex, id: "lib_bare", name: "Bare", pictureIds: [] },
			],
			checkConsistency: async (input) => {
				asked.push(input);
				return { score: 90, differences: [], verdict: "same" };
			},
		};
		const result = await check(hatchlight, {
			image: "ast_2",
			character: "rex",
		});
		expect(result?.isError).toBeFalsy();
		// Its other pictures, at most three, and what it looks like.
		expect(asked).toEqual([
			{
				assetId: "ast_2",
				referenceAssetIds: ["ast_1", "ast_3", "ast_4"],
				traits: "a corgi with a red scarf",
			},
		]);
		expect(
			(await check(hatchlight, { image: "ast_9", character: "bare" }))?.text,
		).toContain("Bare keeps no picture");
		expect((await check(hatchlight, { image: "ast_9" }))?.isError).toBe(true);
	});

	test("refuses paths, itself, too many references, and a Hatchlight without it", async () => {
		const hatchlight: Reel = {
			...reel(),
			checkConsistency: async () => {
				throw new Error("not called");
			},
		};
		for (const args of [
			{ image: "/tmp/a.png", like: ["ast_1"] },
			{ image: "ast_1", like: [] },
			{ image: "ast_1", like: ["ast_2", "ast_3", "ast_4", "ast_5"] },
		]) {
			const result = await check(hatchlight, args);
			expect(result?.text).toContain("do not fit check_consistency");
		}
		const itself = await check(hatchlight, { image: "ast_1", like: ["ast_1"] });
		expect(itself?.text).toContain("not itself");
		const without = await check(reel(), { image: "ast_2", like: ["ast_1"] });
		expect(without?.isError).toBe(true);
		expect(without?.text).toContain("cannot be compared here");
	});
});

describe("the model used when none is named", () => {
	const other = { ...local, id: "local/y", name: "Y" } as ModelSpec;
	const rank = (modelId: string, few: boolean) => ({
		modelId,
		few,
		name: modelId,
		media: "image" as const,
		comparisons: few ? 1 : 9,
		wins: few ? 1 : 7,
		winRate: 0.7,
		score: 0.4,
		msPerOutput: null,
		usdPerOutput: 0,
		exampleAssetId: null,
	});
	const asked: unknown[] = [];
	const ranked = (byKind: Record<string, ReturnType<typeof rank>[]>) => ({
		ranking: async (query: { kind?: string }) => {
			asked.push(query);
			return {
				models: byKind[query.kind ?? "all"] ?? [],
				comparisons: 9,
				minComparisons: 5,
			};
		},
	});

	test("is the one the person picks most for that kind of prompt", async () => {
		asked.length = 0;
		const reel = ranked({
			portrait: [rank("local/y", false)],
			all: [rank("local/z", false)],
		});
		expect(
			(await preferredModel(reel, [local, other], "a portrait of a cat", 0))
				?.id,
		).toBe("local/y");
		expect(asked).toEqual([{ kind: "portrait" }]);
		// No ranking for the kind: the person's overall favourite.
		expect((await preferredModel(reel, [local, other], "a beach", 0))?.id).toBe(
			"local/z",
		);
	});

	test("is never a model the person mostly picked against", async () => {
		const losing = { ...rank("local/y", false), wins: 2, winRate: 2 / 9 };
		expect(
			await preferredModel(
				ranked({ all: [losing] }),
				[local, other],
				"a fox",
				0,
			),
		).toBeNull();
		// So the best on paper is used.
		expect(bestLocalModel([local, other], 0)?.id).toBe("local/z");
	});

	test("is left to the best on paper while picks are few or out of reach", async () => {
		expect(
			await preferredModel(
				ranked({ all: [rank("local/y", true), rank("fal/x", false)] }),
				[local, other],
				"a fox",
				0,
			),
		).toBeNull();
		expect(await preferredModel({}, [local, other], "a fox", 0)).toBeNull();
		expect(bestLocalModel([local, other], 0)?.id).toBe("local/z");
	});
});

describe("the default model", () => {
	const named = (
		id: string,
		quality: number,
		capabilities: Partial<ModelSpec["capabilities"]> = {},
	) =>
		({
			...local,
			id: `local/${id}`,
			name: id,
			profile: { quality, speed: 1 },
			capabilities: { ...local.capabilities, ...capabilities },
		}) as ModelSpec;
	const best = named("best", 5);
	const picked = named("picked", 4);
	const any = named("any", 3);
	const portrait = named("portrait", 2, { maxReferenceImages: 0 });
	const photo = named("photo", 1);
	const models = [best, picked, any, portrait, photo];
	const preferring = (
		preferredModels: Record<string, string>,
		ranked = true,
	) => ({
		settings: async () => ({ preferredModels }),
		ranking: async () => ({
			models: ranked
				? [
						{
							modelId: "local/picked",
							few: false,
							name: "picked",
							media: "image" as const,
							comparisons: 9,
							wins: 7,
							winRate: 0.7,
							score: 0.4,
							msPerOutput: null,
							usdPerOutput: 0,
							exampleAssetId: null,
						},
					]
				: [],
			comparisons: 9,
			minComparisons: 5,
		}),
	});
	const set = { portrait: "local/portrait", any: "local/any" };
	const choose = async (
		from: Parameters<typeof defaultModel>[0],
		prompt: string,
		references = 0,
		among = models,
	) => (await defaultModel(from, among, { prompt, references }))?.id;

	test("is the kind's, then any's, then the one picked most, then the best", async () => {
		expect(await choose(preferring(set), "a portrait")).toBe("local/portrait");
		expect(await choose(preferring(set), "a fox")).toBe("local/any");
		expect(
			await choose(preferring({ portrait: "local/portrait" }), "a fox"),
		).toBe("local/picked");
		expect(await choose(preferring({}, false), "a fox")).toBe("local/best");
		expect(await choose({}, "a fox")).toBe("local/best");
		expect(await choose(preferring(set), "a fox", 0, [])).toBeUndefined();
	});

	test("looks through every kind the prompt is of, in order, before any", async () => {
		const photos = { any: "local/any", photo: "local/photo" };
		expect(await choose(preferring(photos), "a portrait photo")).toBe(
			"local/photo",
		);
		expect(
			await choose(preferring({ ...photos, ...set }), "a portrait photo"),
		).toBe("local/portrait");
		expect(
			await choose(preferring({ ...set, editing: "local/photo" }), "a fox", 1),
		).toBe("local/photo");
	});

	test("passes over a preference not installed, or that does not fit", async () => {
		expect(
			await choose(
				preferring({ ...set, portrait: "local/gone" }),
				"a portrait",
			),
		).toBe("local/any");
		// It takes no picture.
		expect(await choose(preferring(set), "a portrait", 1)).toBe("local/any");
		expect(await choose(preferring({ any: "local/gone" }), "a portrait")).toBe(
			"local/picked",
		);
		const guided = named("guided", 0, {
			guide: { kinds: ["pose"], makesMaps: [], strength: 0.7 },
		});
		expect(
			(
				await defaultModel(preferring(set), [...models, guided], {
					prompt: "a fox",
					references: 0,
					guide: { kind: "pose", ready: true },
				})
			)?.id,
		).toBe("local/guided");
	});

	test("is never a paid model, even one stored as preferred", async () => {
		expect(
			await choose(preferring({ any: "fal/x" }, false), "a fox", 0, [
				paid,
				best,
			]),
		).toBe("local/best");
		expect(canBePreferred(best)).toBe(true);
		for (const no of [
			paid,
			named("upscaler", 1, { upscale: 4 }),
			{ ...best, media: "video" as const },
		]) {
			expect(canBePreferred(no)).toBe(false);
		}
	});

	test("does without settings or a ranking that cannot be read", async () => {
		const broken = async () => {
			throw new Error("not now");
		};
		const good = preferring(set);
		expect(await choose({ ...good, settings: broken }, "a fox")).toBe(
			"local/picked",
		);
		expect(await choose({ ...good, ranking: broken }, "a fox")).toBe(
			"local/any",
		);
		expect(await choose({ settings: broken, ranking: broken }, "a fox")).toBe(
			"local/best",
		);
		// A server from before preferences says none.
		expect(await choose({ settings: async () => ({}) }, "a fox")).toBe(
			"local/best",
		);
	});

	test("is what an agent's generate uses, after a named model and a style's", async () => {
		const asked: string[][] = [];
		const hatchlight: Reel = {
			...reel(),
			...preferring(set),
			settings: async () => ({ preferredModels: set }) as never,
			models: async () => [...models, paid],
			library: async () =>
				[
					{
						id: "lib_ink",
						kind: "style",
						name: "Ink",
						pictureIds: [],
						loras: [],
						modelId: "local/photo",
					},
				] as never,
			createTurn: async (input) => {
				asked.push(input.modelIds);
				throw new Error("not in this test");
			},
		};
		const generate = createTools(hatchlight, {
			allowPaid: true,
			spend: new SpendGuard(null),
			files: false,
		}).find((t) => t.name === "generate");
		for (const args of [
			{ prompt: "a portrait" },
			{ prompt: "a fox" },
			{ prompt: "a portrait", style: "Ink" },
			{ prompt: "a portrait", style: "Ink", models: ["local/best"] },
		]) {
			await generate?.run(args, context).catch(() => {});
		}
		expect(asked).toEqual([
			["local/portrait"],
			["local/any"],
			["local/photo"],
			["local/best"],
		]);
	});
});

describe("the default model for a character", () => {
	const named = (
		id: string,
		quality: 1 | 2 | 3,
		capabilities: Partial<ModelSpec["capabilities"]> = {},
		operations: ModelSpec["operations"] = ["generate"],
	) =>
		({
			...local,
			id: `local/${id}`,
			name: id,
			operations,
			profile: { quality, speed: 1 },
			capabilities: { ...local.capabilities, ...capabilities },
		}) as ModelSpec;
	const redraws = named("redraws", 3, { strength: 0.75 });
	const sdxl = named("sdxl", 2, { strength: 0.75, loraBase: "sdxl" });
	const follows = named("follows", 1, { maxReferenceImages: 2 });
	const follows2 = named("follows2", 1, { maxReferenceImages: 2 });
	const edits = named("edits", 1, { maxReferenceImages: 2 }, ["edit"]);
	const flux = named("flux", 1, { maxReferenceImages: 0, loraBase: "flux" });
	const rex = {
		id: "lib_rex",
		kind: "character",
		name: "Rex",
		pictureIds: ["ast_rex"],
		loras: [] as { id: string; weight: number; trigger: null }[],
		prompt: null,
		modelId: null,
	};
	const rexy = [{ id: "rexy", weight: 1, trigger: null }];

	/** The model an agent's generate makes its turn with. */
	async function chosen(
		models: ModelSpec[],
		options: {
			character?: typeof rex;
			preferred?: Record<string, string>;
			ranked?: string | ((kind?: string) => string);
			loras?: () => Promise<unknown>;
			args?: Record<string, unknown>;
		} = {},
	) {
		let used: string | undefined;
		const { ranked } = options;
		const hatchlight = {
			...reel(),
			models: async () => models,
			library: async () => [
				options.character ?? rex,
				{ ...rex, id: "lib_ink", kind: "style", name: "Ink" },
			],
			loras: options.loras ?? (async () => [{ id: "rexy", base: "flux" }]),
			settings: async () => ({ preferredModels: options.preferred ?? {} }),
			ranking: async ({ kind }: { kind?: string }) => ({
				models: ranked
					? [
							{
								modelId: typeof ranked === "string" ? ranked : ranked(kind),
								few: false,
								winRate: 1,
							},
						]
					: [],
			}),
			createTurn: async (input: { modelIds: string[] }) => {
				used = input.modelIds[0];
				throw new Error("not in this test");
			},
		} as unknown as Reel;
		await createTools(hatchlight, {
			allowPaid: false,
			spend: new SpendGuard(null),
			files: false,
		})
			.find((t) => t.name === "generate")
			?.run(
				{ prompt: "Rex asleep", character: "Rex", ...options.args },
				context,
			)
			.catch(() => {});
		return used;
	}

	test("follows its pictures, whichever source decides", async () => {
		const models = [redraws, follows, follows2];
		expect(await chosen(models)).toBe("local/follows");
		expect(await chosen(models, { ranked: "local/redraws" })).toBe(
			"local/follows",
		);
		expect(await chosen(models, { ranked: "local/follows2" })).toBe(
			"local/follows2",
		);
		const preferred = { any: "local/redraws" };
		expect(await chosen(models, { preferred })).toBe("local/follows");
		expect(await chosen(models, { preferred: { any: "local/follows2" } })).toBe(
			"local/follows2",
		);
		// A model that only edits pictures has the character's to edit.
		expect(await chosen([redraws, edits])).toBe("local/edits");
	});

	test("else uses its LoRAs, before a preference that cannot", async () => {
		const character = { ...rex, loras: rexy };
		const models = [redraws, sdxl, flux];
		const preferences: Record<string, string>[] = [{}, { any: "local/sdxl" }];
		for (const preferred of preferences) {
			for (const ranked of [undefined, "local/redraws"]) {
				expect(await chosen(models, { character, preferred, ranked })).toBe(
					"local/flux",
				);
			}
		}
		// Among those that can, the preference and then the picks decide.
		const flux2 = { ...flux, id: "local/flux2" };
		const both = [...models, flux2];
		const preferred = { any: "local/flux2" };
		expect(await chosen(both, { character, preferred })).toBe("local/flux2");
		expect(await chosen(both, { character, ranked: "local/flux2" })).toBe(
			"local/flux2",
		);
		// So for a character of LoRAs alone.
		const bare = { ...character, pictureIds: [] };
		expect(await chosen(models, { character: bare })).toBe("local/flux");
	});

	test("a preference that can use it comes before any that follows pictures", async () => {
		const character = { ...rex, loras: rexy };
		const models = [redraws, follows, flux];
		const ranked = "local/follows";
		const preferred = { any: "local/flux" };
		expect(await chosen(models, { character, preferred, ranked })).toBe(
			"local/flux",
		);
		// None set, its pictures decide; so too when what is set cannot use it.
		expect(await chosen(models, { character })).toBe("local/follows");
		expect(
			await chosen(models, { character, preferred: { any: "local/redraws" } }),
		).toBe("local/follows");
		// The next preference that can, before the ranking.
		expect(
			await chosen(models, {
				character,
				preferred: { portrait: "local/redraws", ...preferred },
				ranked,
				args: { prompt: "a portrait of Rex" },
			}),
		).toBe("local/flux");
	});

	test("takes a model that redraws when the person gives its picture", async () => {
		const args = { reference_images: ["ast_rex"] };
		expect(await chosen([redraws], { args })).toBe("local/redraws");
	});

	test("with nothing that can use it, leaves the refusal to the server", async () => {
		expect(await chosen([redraws])).toBe("local/redraws");
		expect(await chosen([sdxl], { character: { ...rex, loras: rexy } })).toBe(
			"local/sdxl",
		);
		const onlyEdits = named("only", 1, { strength: 0.7 }, ["edit"]);
		expect(await chosen([onlyEdits])).toBe("local/only");
	});

	test("does without a list of LoRAs that cannot be read", async () => {
		const loras = async () => {
			throw new Error("not now");
		};
		const character = { ...rex, loras: rexy };
		expect(await chosen([redraws, flux], { character, loras })).toBe(
			"local/redraws",
		);
		expect(await chosen([redraws, follows], { character, loras })).toBe(
			"local/follows",
		);
	});

	test("its own pictures do not make the prompt editing", async () => {
		const models = [follows, follows2];
		const ranked = (kind?: string) =>
			kind === "editing" ? "local/follows2" : "local/follows";
		expect(await chosen(models, { ranked })).toBe("local/follows");
		const preferred = { any: "local/follows", editing: "local/follows2" };
		expect(await chosen(models, { preferred })).toBe("local/follows");
		// A picture the person gives does.
		const args = { reference_images: ["ast_mine"] };
		expect(await chosen(models, { preferred, args })).toBe("local/follows2");
		expect(await chosen(models, { ranked, args })).toBe("local/follows2");
	});

	test("without a character, the choice is as ever", async () => {
		const models = [redraws, sdxl, follows, flux];
		const none = { character: undefined };
		expect(await chosen(models, { args: none })).toBe("local/redraws");
		expect(await chosen(models, { args: { ...none, style: "Ink" } })).toBe(
			"local/redraws",
		);
		const refs = (n: number) => ({
			...none,
			reference_images: Array.from({ length: n }, (_, i) => `ast_${i}`),
		});
		expect(await chosen(models, { args: refs(1) })).toBe("local/redraws");
		expect(await chosen(models, { args: refs(2) })).toBe("local/follows");
		const guided = named("guided", 1, {
			guide: { kinds: ["pose"], makesMaps: [], strength: 0.7 },
		});
		expect(
			await chosen([...models, guided], {
				args: {
					...none,
					guide_image: "ast_g",
					guide_kind: "pose",
					guide_is_map: true,
				},
			}),
		).toBe("local/guided");
	});
});

describe("the spending guard", () => {
	const turn = (jobs: Partial<JobView>[]): TurnView =>
		({ id: "trn_1", jobs }) as unknown as TurnView;

	test("holds what a turn may cost, and refuses past the limit", () => {
		const spend = new SpendGuard(0.1);
		expect(spend.hold("a", [paid], 2, undefined)).toEqual({
			ok: true,
			usd: 0.08,
		});
		const refused = spend.hold("b", [paid], 1, undefined);
		expect(refused.ok).toBe(false);
		// Free models always fit.
		expect(spend.hold("c", [local], 4, undefined).ok).toBe(true);
		expect(spend.left()).toBeCloseTo(0.02);
	});

	test("counts what an ended turn really cost, once", () => {
		const spend = new SpendGuard(1);
		spend.hold("pending", [paid], 1, undefined);
		spend.rename("pending", "trn_1");
		const ended = turn([
			{
				providerId: "fal",
				modelId: "fal/x",
				status: "succeeded",
				costUsd: 0.03,
			},
		]);
		spend.settle(ended);
		spend.settle(ended);
		expect(spend.committed()).toBeCloseTo(0.03);
	});

	test("a released hold costs nothing", () => {
		const spend = new SpendGuard(1);
		spend.hold("pending", [paid], 1, undefined);
		spend.release("pending");
		expect(spend.committed()).toBe(0);
	});
});

describe("characters and styles", () => {
	test("a free local model they prefer is used unnamed; a paid one only when named", async () => {
		const asked: string[][] = [];
		const style = (modelId: string) => ({
			id: `lib_${modelId}`,
			kind: "style" as const,
			name: `Ink ${modelId}`,
			pictureIds: [],
			loras: [],
			prompt: null,
			notes: null,
			seed: null,
			aspectRatio: null,
			modelId,
			createdAt: 1,
			updatedAt: 1,
		});
		const hatchlight = {
			...reel(),
			library: async () => [style("local/z"), style("fal/x")],
			createTurn: async (input: { modelIds: string[] }) => {
				asked.push(input.modelIds);
				throw new Error("not in this test");
			},
		} as unknown as Reel;
		const generate = createTools(hatchlight, {
			allowPaid: true,
			spend: new SpendGuard(null),
			files: false,
		}).find((t) => t.name === "generate");
		await generate
			?.run({ prompt: "a fox", style: "Ink local/z" }, context)
			.catch(() => {});
		expect(asked.at(-1)).toEqual(["local/z"]);
		const result = await generate
			?.run({ prompt: "a fox", style: "Ink fal/x" }, context)
			.catch(() => null);
		// The free one was used instead of the paid one it prefers.
		expect(asked.at(-1)).toEqual(["local/z"]);
		expect(asked).toHaveLength(2);
		expect(result ?? null).toBeNull();
	});
});
