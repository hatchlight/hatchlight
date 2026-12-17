import { expect, test } from "bun:test";
import { providerContract } from "./contract";
import { ImagineArtProvider } from "./imagineart";
import { collect, ctx, modelOf as model, params, scripted } from "./testing";

providerContract(new ImagineArtProvider());

const STATUS = "https://api.imagine.art/v1/generations/g1/status";

test("submits a generation and polls it to its picture", async () => {
	const { fetch, calls } = scripted([
		[202, { status: "success", data: { id: "g1", status: "pending" } }],
		[200, { status: "success", data: { id: "g1", status: "pending" } }],
		[200, { status: "success", data: { id: "g1", status: "processing" } }],
		[
			200,
			{
				status: "success",
				data: {
					id: "g1",
					status: "completed",
					images: [{ url: "https://cdn.imagine.art/fox.png" }],
				},
			},
		],
	]);
	const imagineart = new ImagineArtProvider(fetch, 0);
	const handle = await imagineart.submit(
		{
			model: model(imagineart, "imagineart/imagineart-2.0"),
			params: params({ aspectRatio: "16:9" }),
			references: [],
		},
		ctx(),
	);

	expect(calls[0]).toEqual({
		url: "https://api.imagine.art/v1/image/generate",
		method: "POST",
		auth: "Bearer test-key",
		body: {
			model: "imagineart-2.0",
			input: { prompt: "a red fox", aspect_ratio: "16:9" },
		},
	});
	// The handle must survive being stored and read back.
	const restored = JSON.parse(JSON.stringify(handle));

	expect(await collect(imagineart.events(restored, ctx()))).toEqual([
		{ type: "progress", message: "Queued", stage: "queued" },
		{ type: "progress", message: "Generating", stage: "generating" },
		{
			type: "completed",
			outputs: [{ url: "https://cdn.imagine.art/fox.png" }],
		},
	]);
	expect(calls.slice(1).map((c) => c.url)).toEqual([STATUS, STATUS, STATUS]);
	expect(calls.every((c) => c.auth === "Bearer test-key")).toBe(true);
});

test("a rejected submission surfaces ImagineArt's message", async () => {
	const { fetch } = scripted([
		[401, { status: "error", code: 1000, message: "Invalid API key" }],
	]);
	const imagineart = new ImagineArtProvider(fetch, 0);
	expect(
		imagineart.submit(
			{
				model: model(imagineart, "imagineart/imagineart-1.5"),
				params: params(),
				references: [],
			},
			ctx(),
		),
	).rejects.toThrow("Invalid API key");
});

test("a generation that does not complete is reported as failed", async () => {
	const outcome = async (data: object) =>
		collect(
			new ImagineArtProvider(
				scripted([[200, { status: "success", data }]]).fetch,
				0,
			).events({ id: "g1" }, ctx()),
		);

	expect(
		await outcome({ id: "g1", status: "failed", error: "Prompt rejected" }),
	).toEqual([{ type: "failed", error: "Prompt rejected" }]);
	expect(await outcome({ id: "g1", status: "failed" })).toEqual([
		{ type: "failed", error: "The generation failed" },
	]);
	expect(await outcome({ id: "g1", status: "completed", images: [] })).toEqual([
		{ type: "failed", error: "ImagineArt returned no result" },
	]);
});

test("the key only ever goes to ImagineArt's own address", async () => {
	const { fetch, calls } = scripted([
		[
			200,
			{
				status: "success",
				data: {
					id: "g1",
					status: "completed",
					images: [{ url: "https://cdn.imagine.art/fox.png" }],
				},
			},
		],
	]);
	await collect(
		new ImagineArtProvider(fetch, 0).events({ id: "../../keys" }, ctx()),
	);
	expect(calls[0]?.url).toBe(
		"https://api.imagine.art/v1/generations/..%2F..%2Fkeys/status",
	);
});

test("a transient polling error is retried instead of losing the job", async () => {
	const flaky = scripted([
		[502, { status: "error", message: "Bad gateway" }],
		[429, { status: "error", message: "Slow down" }],
		[
			200,
			{
				status: "success",
				data: {
					id: "g1",
					status: "completed",
					images: [{ url: "https://cdn.imagine.art/fox.png" }],
				},
			},
		],
	]);
	const events = await collect(
		new ImagineArtProvider(flaky.fetch, 0).events({ id: "g1" }, ctx()),
	);
	expect(events.at(-1)).toMatchObject({ type: "completed" });

	const down = scripted(
		Array.from(
			{ length: 6 },
			() =>
				[503, { status: "error", message: "Unavailable" }] as [number, unknown],
		),
	);
	expect(
		await collect(
			new ImagineArtProvider(down.fetch, 0).events({ id: "g1" }, ctx()),
		),
	).toEqual([
		{
			type: "failed",
			error: "Unavailable",
			code: "connectionLost",
			params: { provider: "ImagineArt" },
		},
	]);
	expect(down.calls).toHaveLength(6);
});
