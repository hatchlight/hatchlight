import { afterEach, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { picture } from "@hatchlight/core/testing";
import type { LocalModelSpec } from "@hatchlight/core/types";
import { createApp } from "@hatchlight/server";
import { createTools, SpendGuard } from "@hatchlight/tools";
import { cleanups, TINY, terminal } from "./testing";

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * With nothing preferred, picked or drawn from the library but a style, the
 * model is the best that fits, as it was before there were preferences.
 */
test("with nothing preferred, the model is the best that fits, everywhere", async () => {
	const model = (
		id: string,
		quality: 1 | 2 | 3,
		defaults: Partial<LocalModelSpec["defaults"]> = {},
	): LocalModelSpec => ({
		...TINY,
		id,
		name: id,
		profile: {
			family: id,
			name: id,
			author: "Example",
			quality,
			speed: 1,
			text: false,
			bestFor: [],
		},
		defaults: { ...TINY.defaults, ...defaults },
	});
	const t = await terminal({
		localModels: [
			model("plain", 1),
			model("best", 3),
			model("redraws", 2, { references: { as: "init", max: 1 } }),
			model("follows", 1, { references: { as: "ref", max: 2 } }),
			model("guided", 1, {
				guide: { kinds: ["outlines"], makesMaps: ["outlines"], strength: 0.7 },
			}),
		],
	});
	const ids = ["plain", "best", "redraws", "follows", "guided"];
	for (const id of ids) await t.runtime.models.install(id);
	await t.runtime.models.idle();
	for (let i = 0; i < 200; i++) {
		if ((await t.api.models()).length >= ids.length + 2) break;
		await Bun.sleep(5);
	}
	const pictures: string[] = [];
	for (const size of [16, 32]) {
		pictures.push((await t.api.upload(picture(size, size))).id);
	}
	const [one, two] = pictures as [string, string];
	await writeFile(join(t.dir, "mine.png"), picture(32, 32));
	await t.api.addToLibrary({
		kind: "style",
		name: "Ink",
		prompt: "ink",
		pictureIds: [one],
	});

	const cli = async (...args: string[]) => {
		await t.run("generate", ["a portrait photo", "--json", ...args]);
		return t.json().jobs[0].modelId;
	};
	let turn: string | undefined;
	const { createTurn } = t.api;
	t.api.createTurn = (input) => {
		turn = input.modelIds[0];
		return createTurn(input);
	};
	const generate = createTools(t.api, {
		allowPaid: false,
		spend: new SpendGuard(null),
		files: false,
	}).find((tool) => tool.name === "generate");
	const agent = async (args: Record<string, unknown>) => {
		turn = undefined;
		await generate?.run(
			{ prompt: "a portrait photo", wait: false, ...args } as never,
			{ signal: new AbortController().signal, progress: async () => {} },
		);
		// Set by then, which the compiler cannot see.
		return turn as string | undefined;
	};
	for (const [args, asked, want] of [
		[[], {}, "best"],
		[["-r", "mine.png"], { reference_images: [one] }, "redraws"],
		[["-r", one, "-r", two], { reference_images: pictures }, "follows"],
		[["--guide", "mine.png"], { guide_image: one }, "guided"],
		[["--style", "Ink"], { style: "Ink" }, "best"],
		[
			["--style", "Ink", "-r", one],
			{ style: "Ink", reference_images: [one] },
			"redraws",
		],
	] as [string[], Record<string, unknown>, string][]) {
		expect({ args, used: await cli(...args) }).toEqual({
			args,
			used: `local/${want}`,
		});
		expect({ asked, used: await agent(asked) }).toEqual({
			asked,
			used: `local/${want}`,
		});
	}

	// Other apps, through both image APIs. Their jobs cannot run here.
	const app = createApp(t.runtime);
	const used: (string | undefined)[] = [];
	const make = t.runtime.service.createTurn.bind(t.runtime.service);
	t.runtime.service.createTurn = async (ctx, input) => {
		used.push(input.modelIds[0]);
		return make(ctx, input);
	};
	const init = Buffer.from(picture(8, 8)).toString("base64");
	for (const [path, body] of [
		["/v1/images/generations", { prompt: "a portrait photo" }],
		["/sdapi/v1/txt2img", { prompt: "a fox <style:Ink>" }],
		["/sdapi/v1/img2img", { prompt: "a fox", init_images: [init] }],
		["/sdapi/v1/img2img", { prompt: "a fox", init_images: [init, init] }],
		["/sdapi/v1/img2img", { prompt: "a fox", init_images: [init], mask: init }],
	] as [string, Record<string, unknown>][]) {
		await app.request(`http://localhost:4096${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	}
	expect(used).toEqual(
		["best", "best", "redraws", "follows", "redraws"].map(
			(id) => `local/${id}`,
		),
	);
});
