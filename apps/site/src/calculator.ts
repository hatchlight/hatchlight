import "./styles.css";
import { createTranslator, matchLanguage } from "@hatchlight/i18n";
import {
	type Billing,
	clampVolume,
	compare,
	type HatchlightSetup,
	PRESETS,
	VERIFIED_ON,
} from "./calculator-pricing";
import { LANGUAGES } from "./languages";
import de from "./locales/de.json";
import en from "./locales/en.json";
import es from "./locales/es.json";
import fr from "./locales/fr.json";
import ja from "./locales/ja.json";
import ptBR from "./locales/pt-BR.json";

const CATALOGS: Record<string, Record<string, string>> = {
	en,
	"pt-BR": ptBR,
	es,
	de,
	fr,
	ja,
};

const language = matchLanguage(
	[document.documentElement.lang],
	LANGUAGES.map((item) => item.code),
	"en",
);
const translator = createTranslator(language, en, CATALOGS[language]);
type Key = Parameters<typeof translator.t>[0];

const $ = <T extends Element = HTMLElement>(selector: string) =>
	document.querySelector<T>(selector) as T;

function money(value: number): string {
	const digits = value > 0 && value < 0.01 ? 3 : 2;
	return translator.number(value, {
		style: "currency",
		currency: "USD",
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
	});
}

const SETUP_DETAIL: Record<HatchlightSetup, Key> = {
	falBudget: "calc.setup.falBudget.detail",
	falQuality: "calc.setup.falQuality.detail",
	imagineArt: "calc.setup.imagineArt.detail",
	hybrid: "calc.setup.hybrid.detail",
	local: "calc.setup.local.detail",
};

const imagesInput = $<HTMLInputElement>("[data-images]");
const videosInput = $<HTMLInputElement>("[data-videos]");
const imagesRange = $<HTMLInputElement>("[data-images-range]");
const videosRange = $<HTMLInputElement>("[data-videos-range]");
const setupSelect = $<HTMLSelectElement>("[data-setup]");
const setupDetail = $("[data-setup-detail]");
const rows = $("[data-rows]");
const bars = $("[data-bars]");
const live = $("[data-live]");

function billing(): Billing {
	const checked = document.querySelector<HTMLInputElement>(
		'input[name="billing"]:checked',
	);
	return checked?.value === "annual" ? "annual" : "monthly";
}

function setup(): HatchlightSetup {
	const value = setupSelect.value;
	if (
		value === "falBudget" ||
		value === "falQuality" ||
		value === "imagineArt" ||
		value === "hybrid" ||
		value === "local"
	)
		return value;
	return "falBudget";
}

function volume() {
	return clampVolume(Number(imagesInput.value), Number(videosInput.value));
}

function syncInputs(images: number, videos: number): void {
	imagesInput.value = String(images);
	videosInput.value = String(videos);
	imagesRange.value = String(Math.min(Number(imagesRange.max), images));
	videosRange.value = String(Math.min(Number(videosRange.max), videos));
}

function diffText(
	subscriptionMonthly: number,
	hatchlightMonthly: number,
): string {
	const delta = subscriptionMonthly - hatchlightMonthly;
	if (Math.abs(delta) < 0.005) return translator.t("calc.same");
	if (delta > 0) return translator.t("calc.moreThan", { amount: money(delta) });
	return translator.t("calc.cheaperThan", { amount: money(-delta) });
}

function cell(text: string, label: string): HTMLTableCellElement {
	const td = document.createElement("td");
	td.dataset.label = label;
	td.textContent = text;
	return td;
}

function render(): void {
	const current = volume();
	syncInputs(current.images, current.videos);
	const chosen = setup();
	setupDetail.textContent = translator.t(SETUP_DETAIL[chosen]);
	const result = compare(current, billing(), chosen);
	const quotes = [result.hatchlight, ...result.subscriptions];
	const peak = Math.max(...quotes.map((quote) => quote.monthly), 0.01);

	rows.replaceChildren();
	bars.replaceChildren();

	for (const quote of quotes) {
		const tr = document.createElement("tr");
		if (quote.kind === "hatchlight") tr.classList.add("calc-us");
		const name = document.createElement("th");
		name.scope = "row";
		name.textContent =
			quote.kind === "hatchlight"
				? translator.t("calc.hatchlight")
				: quote.name;
		tr.append(name);
		const plan =
			quote.kind === "hatchlight"
				? translator.t(SETUP_DETAIL[chosen])
				: quote.covers
					? quote.plan
					: translator.t("calc.doesNotCover", { plan: quote.plan });
		tr.append(
			cell(plan, translator.t("calc.col.plan")),
			cell(
				quote.kind === "hatchlight" && chosen === "local"
					? translator.t("calc.apiZero")
					: money(quote.monthly),
				translator.t("calc.col.monthly"),
			),
			cell(
				quote.kind === "hatchlight" && chosen === "local"
					? translator.t("calc.apiZero")
					: money(quote.annual),
				translator.t("calc.col.annual"),
			),
			cell(
				quote.kind === "hatchlight"
					? "—"
					: diffText(quote.monthly, result.hatchlight.monthly),
				translator.t("calc.col.diff"),
			),
		);
		rows.append(tr);

		const bar = document.createElement("div");
		bar.className =
			quote.kind === "hatchlight" ? "calc-bar calc-bar-us" : "calc-bar";
		const label = document.createElement("span");
		label.textContent =
			quote.kind === "hatchlight"
				? translator.t("calc.hatchlight")
				: quote.name;
		const track = document.createElement("i");
		track.style.width = `${Math.max(2, (quote.monthly / peak) * 100)}%`;
		const value = document.createElement("b");
		value.textContent =
			quote.kind === "hatchlight" && chosen === "local"
				? translator.t("calc.apiZero")
				: money(quote.monthly);
		bar.append(label, track, value);
		bars.append(bar);
	}

	live.textContent = translator.t("calc.live", {
		images: current.images,
		videos: current.videos,
		cost:
			chosen === "local"
				? translator.t("calc.apiZero")
				: money(result.hatchlight.monthly),
	});

	for (const button of document.querySelectorAll<HTMLButtonElement>(
		"[data-preset]",
	)) {
		const preset = PRESETS[button.dataset.preset as keyof typeof PRESETS];
		const active =
			preset != null &&
			preset.images === current.images &&
			preset.videos === current.videos;
		button.setAttribute("aria-pressed", active ? "true" : "false");
	}
}

for (const button of document.querySelectorAll<HTMLButtonElement>(
	"[data-preset]",
)) {
	button.addEventListener("click", () => {
		const preset = PRESETS[button.dataset.preset as keyof typeof PRESETS];
		if (!preset) return;
		syncInputs(preset.images, preset.videos);
		render();
	});
}

imagesRange.addEventListener("input", () => {
	imagesInput.value = imagesRange.value;
	render();
});
videosRange.addEventListener("input", () => {
	videosInput.value = videosRange.value;
	render();
});
imagesInput.addEventListener("input", render);
videosInput.addEventListener("input", render);
setupSelect.addEventListener("change", render);
for (const radio of document.querySelectorAll<HTMLInputElement>(
	'input[name="billing"]',
)) {
	radio.addEventListener("change", render);
}

const verifiedNote = document.querySelector("[data-verified-note]");
if (verifiedNote) {
	verifiedNote.textContent = translator.t("calc.method.verified", {
		date: translator.date(VERIFIED_ON, {
			day: "numeric",
			month: "long",
			year: "numeric",
			timeZone: "UTC",
		}),
	});
}

render();
