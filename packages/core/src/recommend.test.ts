import { describe, expect, test } from "bun:test";
import { bestLocal, fitLevel } from "./recommend";
import type { Fit, LocalModelStatus } from "./types";

const GB = 2 ** 30;

function local(
	id: string,
	fit: Fit,
	options: Partial<LocalModelStatus> = {},
): LocalModelStatus {
	return {
		id,
		name: id,
		media: "image",
		tasks: ["text-to-image"],
		commercial: { kind: "allowed" },
		state: "available",
		ready: false,
		installed: false,
		size: 7 * GB,
		variant: "v",
		variants: [
			{
				id: "v",
				label: "16-bit",
				engine: "e",
				memoryBytes: 8 * GB,
				fit,
				size: 7 * GB,
				files: [],
			},
		],
		...options,
	} as LocalModelStatus;
}

test("says how a model runs in plain levels", () => {
	expect(fitLevel("gpu")).toBe("great");
	expect(fitLevel("offload")).toBe("slow");
	expect(fitLevel("cpu")).toBe("slow");
	expect(fitLevel("none")).toBe("none");
});

describe("bestLocal", () => {
	test("prefers a quick model that fits the graphics card", () => {
		const pick = bestLocal([
			local("sdxl-base", "gpu", { size: 6 * GB }),
			local("sdxl-turbo", "gpu"),
			local("flux-schnell", "offload"),
		]);
		expect(pick?.id).toBe("sdxl-turbo");
	});

	test("prefers what is already installed or installing", () => {
		const pick = bestLocal([
			local("sdxl-turbo", "gpu"),
			local("sdxl-base", "gpu", { state: "downloading" }),
		]);
		expect(pick?.id).toBe("sdxl-base");
	});

	test("recommends nothing without a graphics card that runs it", () => {
		expect(
			bestLocal([local("sdxl-turbo", "cpu"), local("z", "none")]),
		).toBeUndefined();
	});

	test("recommends no image model that needs a picture to start from", () => {
		const edit = local("edit", "gpu", {
			tasks: ["image-edit"],
			ready: true,
			state: "installed",
		});
		expect(bestLocal([edit])).toBeUndefined();
		expect(bestLocal([edit, local("sdxl-base", "offload")])?.id).toBe(
			"sdxl-base",
		);
		const both = local("both", "gpu", {
			tasks: ["text-to-image", "image-edit"],
		});
		expect(bestLocal([both])?.id).toBe("both");
	});

	test("recommends a video model that starts from a picture", () => {
		const video = local("wan", "gpu", {
			media: "video",
			tasks: ["image-to-video"],
		});
		expect(bestLocal([video], "video")?.id).toBe("wan");
	});

	test("keeps to the media asked for", () => {
		const video = local("wan", "gpu", { media: "video" });
		expect(bestLocal([video], "image")).toBeUndefined();
		expect(bestLocal([video], "video")?.id).toBe("wan");
	});
});
