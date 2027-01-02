import type {
	ModelSpec,
	ProviderAdapter,
	ProviderContext,
	ProviderEvent,
	ProviderRequest,
} from "@hatchlight/core";
import {
	BUSY_WHILE_WAITING,
	type Fetch,
	failedEvent,
	refusal,
	send,
	toDataUri,
} from "./http";

const API = "https://api.martllm.com/v1/images/generations";

const WIDE = ["1:1", "3:2", "16:9", "21:9", "9:16", "2:3", "3:4", "4:5", "4:3"];

function spec(
	slug: string,
	name: string,
	aspectRatios: string[],
	maxReferenceImages: number,
): ModelSpec {
	return {
		id: `martllm/${slug}`,
		providerId: "martllm",
		providerModelId: slug,
		name,
		media: "image",
		operations: maxReferenceImages > 0 ? ["generate", "edit"] : ["generate"],
		capabilities: {
			aspectRatios,
			seed: false,
			maxCount: 4,
			maxReferenceImages,
		},
	};
}

/**
 * The ratios and picture limits are the ones each model's own schema lists
 * (`GET https://api.martllm.com/v1/models/<id>`).
 */
const MODELS: ModelSpec[] = [
	spec("google/nano-banana-2", "Nano Banana 2", [...WIDE, "5:4"], 14),
	spec("google/nano-banana-3", "Nano Banana 3", [...WIDE, "5:4"], 0),
	spec(
		"bytedance/seedream-v5-5",
		"Seedream 5.5",
		[...WIDE, "5:4", "2:1", "1:2", "3:1", "1:3"],
		10,
	),
];

export interface MartLLMHandle {
	body: Record<string, unknown>;
}

/**
 * MartLLM's pictures answer in a single request, so the work happens in
 * `events` and a job cannot be re-attached after a restart. Reference
 * pictures go in `input_images` on the same route; a model that makes
 * pictures from words only is sent to its own version that reads pictures.
 */
export class MartLLMProvider implements ProviderAdapter<MartLLMHandle> {
	id = "martllm";
	name = "MartLLM";
	keyEnv = "MARTLLM_API_KEY";
	requiresKey = true;
	resumable = false;

	constructor(private fetch: Fetch = globalThis.fetch) {}

	listModels(): ModelSpec[] {
		return MODELS;
	}

	async submit(request: ProviderRequest): Promise<MartLLMHandle> {
		const { params, references } = request;
		return {
			body: {
				model: request.model.providerModelId,
				prompt: params.prompt,
				n: params.count,
				response_format: "b64_json",
				...(params.aspectRatio && { aspect_ratio: params.aspectRatio }),
				...(references.length > 0
					? { input_images: references.map((r) => toDataUri(r.data, r.mime)) }
					: {}),
				...params.extras,
			},
		};
	}

	async *events(
		handle: MartLLMHandle,
		ctx: ProviderContext,
	): AsyncIterable<ProviderEvent> {
		yield { type: "progress", message: "Generating", stage: "generating" };
		const response = await send(
			this.fetch,
			API,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${ctx.apiKey}`,
					"content-type": "application/json",
				},
				body: JSON.stringify(handle.body),
				signal: ctx.signal,
			},
			this.name,
		);
		if (!response.ok) {
			yield failedEvent(await refusal(response, this.name, BUSY_WHILE_WAITING));
			return;
		}
		const result = (await response.json()) as {
			data?: { b64_json?: string }[];
			usage?: { cost_usd?: number | null };
		};
		const images = (result.data ?? []).flatMap((d) => d.b64_json ?? []);
		if (images.length === 0) {
			yield { type: "failed", error: "MartLLM returned no images" };
			return;
		}
		yield {
			type: "completed",
			// The engine reads the real type from the bytes.
			outputs: images.map((image) => ({
				data: new Uint8Array(Buffer.from(image, "base64")),
				mime: "image/png",
			})),
			...(result.usage?.cost_usd != null && {
				costUsd: result.usage.cost_usd,
			}),
		};
	}
}
