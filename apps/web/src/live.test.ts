import { expect, test } from "bun:test";
import {
	FetchEvents,
	isEventsConnected,
	parseEvents,
	watchEventsConnection,
} from "./live";

test("server-sent events are read whole, with what is still arriving kept", () => {
	const first = parseEvents(
		'event: ready\ndata: {}\n\nevent: job.updated\ndata: {"a":1}\n\nevent: pi',
	);
	expect(first.events).toEqual([
		{ type: "ready", data: "{}" },
		{ type: "job.updated", data: '{"a":1}' },
	]);
	expect(first.rest).toBe("event: pi");
	// The rest of the cut one comes with the next piece.
	const second = parseEvents(`${first.rest}ng\ndata: {}\n\n`);
	expect(second.events).toEqual([{ type: "ping", data: "{}" }]);
	expect(second.rest).toBe("");
	// Lines of data join; Windows line ends count; a comment alone is nothing.
	expect(
		parseEvents("data: one\r\ndata:two\r\n\r\n: keep-alive\n\n").events,
	).toEqual([{ type: "message", data: "one\ntwo" }]);
});

test("an error disconnects the live stream, and a ready reconnects it", () => {
	const listeners = new Map<
		string,
		Array<(message: { data: string }) => void>
	>();
	const fire = (type: string) => {
		for (const listener of listeners.get(type) ?? []) listener({ data: "" });
	};
	watchEventsConnection({
		addEventListener(type, listener) {
			const set = listeners.get(type) ?? [];
			set.push(listener);
			listeners.set(type, set);
		},
		close() {},
	});
	expect(isEventsConnected()).toBe(true);
	fire("error");
	expect(isEventsConnected()).toBe(false);
	fire("error");
	expect(isEventsConnected()).toBe(false);
	fire("ready");
	expect(isEventsConnected()).toBe(true);
});

test("a refused fetch reports the stream as dropped", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async () => {
		throw new Error("down");
	}) as unknown as typeof fetch;
	try {
		const events = new FetchEvents("/api/events");
		const dropped: unknown[] = [];
		events.addEventListener("error", () => dropped.push(true));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(dropped).toEqual([true]);
		events.close();
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("a ready arrives before the stream reports its drop", async () => {
	const originalFetch = globalThis.fetch;
	const text = new TextEncoder().encode("event: ready\ndata: {}\n\n");
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(text);
			controller.close();
		},
	});
	globalThis.fetch = (async () =>
		new Response(body, {
			status: 200,
			headers: { "content-type": "text/event-stream" },
		})) as unknown as typeof fetch;
	try {
		const events = new FetchEvents("/api/events");
		const seen: string[] = [];
		events.addEventListener("ready", () => seen.push("ready"));
		events.addEventListener("error", () => seen.push("error"));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(seen).toEqual(["ready", "error"]);
		events.close();
	} finally {
		globalThis.fetch = originalFetch;
	}
});
