import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lorasFolder } from "./linked";
import { engineName, writeWithEngineNames } from "./lora-names";
import { readSafetensorsHeader } from "./shelf";
import { safetensors } from "./testing";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true });
});
async function temporary() {
	const dir = await mkdtemp(join(tmpdir(), "hatchlight-names-"));
	dirs.push(dir);
	return dir;
}
const read = (path: string) =>
	readSafetensorsHeader(Bun.file(path), () => new Error("unreadable"));

test("flattened Z-Image names become the engine's, and others stay", () => {
	const at = (name: string) => engineName(name);
	expect(at("lora_unet_layers_23_feed_forward_w3.lora_up.weight")).toBe(
		"diffusion_model.layers.23.feed_forward.w3.lora_up.weight",
	);
	expect(at("lora_unet_layers_0_attention_to_out_0.alpha")).toBe(
		"diffusion_model.layers.0.attention.to_out.0.alpha",
	);
	expect(at("lora_unet_noise_refiner_1_attention_qkv.lora_down.weight")).toBe(
		"diffusion_model.noise_refiner.1.attention.qkv.lora_down.weight",
	);
	expect(at("lora_unet_layers_2_adaLN_modulation_0.alpha")).toBe(
		"diffusion_model.layers.2.adaLN_modulation.0.alpha",
	);
	expect(at("lycoris_layers_0_feed_forward_w1.lokr_w1")).toBe(
		"diffusion_model.layers.0.feed_forward.w1.lokr_w1",
	);
	for (const name of [
		"__metadata__",
		"diffusion_model.layers.0.attention.to_q.lora_A.weight",
		"lora_unet_input_blocks_4_1_proj_in.alpha",
	]) {
		expect(at(name)).toBe(name);
	}
});

test("a copy has the new names and the same weights; the file stays", async () => {
	const dir = await temporary();
	const from = join(dir, "flat.safetensors");
	const flat = [
		"lora_unet_layers_0_feed_forward_w1.alpha",
		"lora_unet_layers_0_attention_to_q.alpha",
	];
	const bytes = safetensors(flat, { ss_output_name: "x" });
	bytes.set([1, 2, 3, 4], bytes.length - 4);
	await Bun.write(from, bytes);
	const folder = await lorasFolder([{ id: "flat", path: from, rename: true }], {
		dir: join(dir, "job"),
		cache: join(dir, "cache"),
		throughWindows: true,
	});
	const to = join(folder.dir, "flat.safetensors");
	const header = await read(to);
	expect(header.keys).toEqual([
		"diffusion_model.layers.0.feed_forward.w1.alpha",
		"diffusion_model.layers.0.attention.to_q.alpha",
	]);
	expect(header.metadata).toEqual({ ss_output_name: "x" });
	const copy = new Uint8Array(await Bun.file(to).arrayBuffer());
	expect([...copy.slice(-4)]).toEqual([1, 2, 3, 4]);
	expect((copy.length - 4) % 8).toBe(0);
	expect([...new Uint8Array(await Bun.file(from).arrayBuffer())]).toEqual([
		...bytes,
	]);
	await folder.remove();
	expect((await read(from)).keys).toEqual(flat);
});

test("nothing is written when the names are known, or two would be one", async () => {
	const dir = await temporary();
	const to = join(dir, "to.safetensors");
	for (const keys of [
		["diffusion_model.layers.0.attention.to_q.alpha"],
		[
			"diffusion_model.layers.0.attention.to_q.alpha",
			"lora_unet_layers_0_attention_to_q.alpha",
		],
	]) {
		const from = join(dir, "from.safetensors");
		await Bun.write(from, safetensors(keys));
		expect(await writeWithEngineNames(from, to)).toBe(false);
		expect(await Bun.file(to).exists()).toBe(false);
	}
});
