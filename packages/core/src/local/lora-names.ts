import { open } from "node:fs/promises";

/**
 * Z-Image's layers as kohya's trainers flatten their names. The engine turns
 * every `_` of those into a `.`, so it looks for `feed.forward`, finds no such
 * layer and leaves more than a third of the LoRA out, saying so only in its
 * log.
 */
const FLAT =
	/^(?:lora_unet|lycoris)_(layers|noise_refiner|context_refiner)_(\d+)_(attention|feed_forward|adaLN_modulation)_(to_q|to_k|to_v|to_out_0|to_out|qkv|out|w[123]|\d+)\.(.+)$/;

/** The name the engine knows a Z-Image LoRA's tensor by. */
export function engineName(name: string): string {
	const match = FLAT.exec(name);
	if (!match) return name;
	const [, block, n, part, layer, rest] = match;
	const inner = layer === "to_out_0" ? "to_out.0" : layer;
	return `diffusion_model.${block}.${n}.${part}.${inner}.${rest}`;
}

/** A header larger than this is not a LoRA's. */
const MAX_HEADER_BYTES = 100 * 1024 * 1024;

/**
 * Writes a copy of a Z-Image LoRA to `to` with the names the engine knows,
 * its weights as they are. False, writing nothing, when it has them already.
 */
export async function writeWithEngineNames(
	from: string,
	to: string,
): Promise<boolean> {
	const file = Bun.file(from);
	if (file.size < 8) return false;
	const head = new DataView(await file.slice(0, 8).arrayBuffer());
	const length = Number(head.getBigUint64(0, true));
	if (length > MAX_HEADER_BYTES || 8 + length > file.size) return false;
	const header = JSON.parse(await file.slice(8, 8 + length).text()) as Record<
		string,
		unknown
	>;
	const renamed = Object.fromEntries(
		Object.entries(header).map(([name, tensor]) => [engineName(name), tensor]),
	);
	const names = Object.keys(renamed);
	// Nothing to rename, or two tensors that would become one.
	if (names.length !== Object.keys(header).length) return false;
	if (names.every((name) => name in header)) return false;
	let json = new TextEncoder().encode(JSON.stringify(renamed));
	// The weights start at a multiple of eight, as the format asks.
	const padded = new Uint8Array(Math.ceil(json.length / 8) * 8).fill(0x20);
	padded.set(json);
	json = padded;
	const size = new Uint8Array(8);
	new DataView(size.buffer).setBigUint64(0, BigInt(json.length), true);
	const out = await open(to, "wx");
	try {
		await out.writeFile(size);
		await out.writeFile(json);
		for await (const chunk of file.slice(8 + length).stream()) {
			await out.writeFile(chunk);
		}
	} finally {
		await out.close();
	}
	return true;
}
