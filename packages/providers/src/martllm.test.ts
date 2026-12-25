import { expect, test } from "bun:test";
import { providerContract } from "./contract";
import { MartLLMProvider } from "./martllm";
import { collect, ctx, modelOf, params, scripted } from "./testing";

providerContract(new MartLLMProvider());

const PNG = new Uint8Array([1, 2, 3]); // base64 "AQID"
const URL = "https://api.martllm.com/v1/images/generations";

test("generates in one request and reports what it cost", async () => {
	const { fetch, calls } = scripted([
		[
			200,
			{
				data: [{ b64_json: "AQID" }, { b64_json: "AQID" }],
				usage: { cost_usd: 0.0099 },
			},
		],
	]);
	const martllm = new MartLLMProvider(fetch);
	const handle = await martllm.submit({
		model: modelOf(martllm, "martllm/google/nano-banana-3"),
		params: params({ aspectRatio: "16:9", count: 2 }),
		references: [],
	});
	expect(calls).toHaveLength(0); // nothing is sent until the job is followed

	expect(await collect(martllm.events(handle, ctx()))).toEqual([
		{ type: "progress", message: "Generating", stage: "generating" },
		{
			type: "completed",
			outputs: [
				{ data: PNG, mime: "image/png" },
				{ data: PNG, mime: "image/png" },
			],
			costUsd: 0.0099,
		},
	]);
	expect(calls[0]).toEqual({
		url: URL,
		method: "POST",
		auth: "Bearer k",
		body: {
			model: "google/nano-banana-3",
			prompt: "a red fox",
			n: 2,
			response_format: "b64_json",
			aspect_ratio: "16:9",
		},
	});
});

test("references go in input_images on the same route", async () => {
	const { fetch, calls } = scripted([[200, { data: [{ b64_json: "AQID" }] }]]);
	const martllm = new MartLLMProvider(fetch);
	const handle = await martllm.submit({
		model: modelOf(martllm, "martllm/bytedance/seedream-v5-5"),
		params: params(),
		references: [{ data: PNG, mime: "image/png" }],
	});
	const events = await collect(martllm.events(handle, ctx()));
	// No cost in the answer: the engine estimates it instead.
	expect(events.at(-1)).toEqual({
		type: "completed",
		outputs: [{ data: PNG, mime: "image/png" }],
	});
	expect(calls[0]?.url).toBe(URL);
	expect(calls[0]?.body).toEqual({
		model: "bytedance/seedream-v5-5",
		prompt: "a red fox",
		n: 1,
		response_format: "b64_json",
		input_images: ["data:image/png;base64,AQID"],
	});
});

test("a refusal becomes a failed job with MartLLM's message", async () => {
	const { fetch } = scripted([
		[
			401,
			{
				error: {
					message: "Invalid, revoked, or expired API key.",
					type: "authentication_error",
					code: "invalid_api_key",
				},
			},
		],
	]);
	const martllm = new MartLLMProvider(fetch);
	const handle = await martllm.submit({
		model: modelOf(martllm, "martllm/google/nano-banana-2"),
		params: params(),
		references: [],
	});
	expect(await collect(martllm.events(handle, ctx()))).toEqual([
		{ type: "progress", message: "Generating", stage: "generating" },
		{ type: "failed", error: "Invalid, revoked, or expired API key." },
	]);
});

test("an answer with no picture is a failed job", async () => {
	const martllm = new MartLLMProvider(scripted([[200, { data: [] }]]).fetch);
	const handle = await martllm.submit({
		model: modelOf(martllm, "martllm/google/nano-banana-2"),
		params: params(),
		references: [],
	});
	expect((await collect(martllm.events(handle, ctx()))).at(-1)).toEqual({
		type: "failed",
		error: "MartLLM returned no images",
	});
});

test("a model that reads no pictures offers no edits", () => {
	const martllm = new MartLLMProvider();
	const words = modelOf(martllm, "martllm/google/nano-banana-3");
	expect(words.operations).toEqual(["generate"]);
	expect(words.capabilities.maxReferenceImages).toBe(0);
	expect(modelOf(martllm, "martllm/google/nano-banana-2").operations).toContain(
		"edit",
	);
});
