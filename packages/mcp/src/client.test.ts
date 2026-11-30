import { expect, test } from "bun:test";
import type { ServerEvent } from "./client";
import { HatchlightClient } from "./client";

/** A server that sends these pieces of an event stream, as they come. */
function streaming(pieces: string[]) {
	return new HatchlightClient("http://127.0.0.1:1", async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				for (const piece of pieces) {
					controller.enqueue(new TextEncoder().encode(piece));
				}
				controller.close();
			},
		});
		return new Response(body, {
			headers: { "content-type": "text/event-stream" },
		});
	});
}

test("events are read from the stream, however it is cut", async () => {
	const progress = {
		type: "job.progress",
		jobId: "job_1",
		stage: "generating",
		step: 3,
		steps: 8,
	};
	const updated = { type: "job.updated", job: { id: "job_1" } };
	const models = { type: "models.changed" };
	const text = [
		// The stream's greeting carries no type, and is not passed on.
		"event: ready\r\ndata: {}\r\n\r\n",
		`event: job.progress\ndata: ${JSON.stringify(progress)}\n\n`,
		`event: models.changed\ndata: ${JSON.stringify(models)}\n\n`,
		`event: job.updated\ndata: ${JSON.stringify(updated)}\n\n`,
	].join("");
	// Cut in small pieces, through lines and characters.
	const pieces = text.match(/[\s\S]{1,7}/g) ?? [];
	const seen: ServerEvent[] = [];
	for await (const event of streaming(pieces).events(
		new AbortController().signal,
	)) {
		seen.push(event);
	}
	expect(seen).toEqual([progress, models, updated] as ServerEvent[]);

	// A line end cut between its two characters.
	const cut: ServerEvent[] = [];
	for await (const event of streaming([
		`data: ${JSON.stringify(progress)}\r\n\r`,
		"\n",
	]).events(new AbortController().signal)) {
		cut.push(event);
	}
	expect(cut).toEqual([progress] as ServerEvent[]);
});

test("stopping the stream ends it quietly", async () => {
	const stop = new AbortController();
	const client = new HatchlightClient("http://127.0.0.1:1", (_, init) => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				init?.signal?.addEventListener("abort", () =>
					controller.error(new DOMException("aborted", "AbortError")),
				);
			},
		});
		return Promise.resolve(new Response(body));
	});
	const reading = (async () => {
		for await (const _ of client.events(stop.signal)) {
			// Nothing comes.
		}
	})();
	stop.abort();
	await expect(reading).resolves.toBeUndefined();
});

test("the LoRAs installed are asked of the server", async () => {
	const asked: string[] = [];
	const loras = [{ id: "rexy", base: "sdxl" }];
	const client = new HatchlightClient("http://127.0.0.1:1", async (url) => {
		asked.push(url);
		return Response.json(loras);
	});
	expect(await client.loras()).toEqual(loras as never);
	expect(asked).toEqual(["http://127.0.0.1:1/api/loras"]);
});
