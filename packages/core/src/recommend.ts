import type { Fit, LocalModelStatus, Media } from "./types";

/** How a local model runs here, in the words people see. */
export type FitLevel = "great" | "slow" | "none";

export function fitLevel(fit: Fit): FitLevel {
	if (fit === "gpu") return "great";
	if (fit === "none") return "none";
	return "slow";
}

/** How the version of `model` that would be installed runs on this computer. */
export function localFit(model: LocalModelStatus): Fit {
	return model.variants.find((v) => v.id === model.variant)?.fit ?? "none";
}

/** How well a model runs, best first. */
export const FIT_ORDER: Fit[] = ["gpu", "offload", "cpu", "none"];
/** Few-step models, which make a first picture in seconds, fastest first. */
const QUICK_MODELS = ["sdxl-turbo", "z-image-turbo", "flux-schnell"];

/**
 * The local model to recommend on this computer for `media`: ready ones
 * first, then ones installing, then the best fit, the quickest and the
 * smallest. None when nothing would run on the graphics card, since a model
 * that takes minutes per picture is a poor first impression.
 */
export function bestLocal(
	models: LocalModelStatus[],
	media: Media = "image",
): LocalModelStatus | undefined {
	const fit = (model: LocalModelStatus) => FIT_ORDER.indexOf(localFit(model));
	const quick = (model: LocalModelStatus) => {
		const index = QUICK_MODELS.indexOf(model.id);
		return index === -1 ? QUICK_MODELS.length : index;
	};
	return models
		.filter(
			(m) =>
				m.media === media &&
				// A first picture is made from words: one that only edits, or an
				// upscaler, needs a picture to start from.
				(media !== "image" || m.tasks.includes("text-to-image")) &&
				!m.tasks.includes("upscale") &&
				m.variant != null &&
				(localFit(m) === "gpu" || localFit(m) === "offload"),
		)
		.sort(
			(a, b) =>
				Number(b.ready) - Number(a.ready) ||
				Number(b.state !== "available") - Number(a.state !== "available") ||
				fit(a) - fit(b) ||
				quick(a) - quick(b) ||
				a.size - b.size,
		)[0];
}
