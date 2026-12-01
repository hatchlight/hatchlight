import { storedValue } from "@hatchlight/core/legacy";
import { followsPictures } from "@hatchlight/core/library";
import {
	followsGuide,
	GUIDE_KINDS,
	type GuideKind,
	type LibraryEntry,
	type LibraryKind,
	MAX_LORAS,
	type Media,
	type ModelSpec,
	type ProviderStatus,
} from "@hatchlight/core/types";
import { useMutation } from "@tanstack/react-query";
import {
	ArrowUp,
	ChevronDown,
	ImagePlus,
	Loader2,
	Plus,
	Sparkles,
	Square,
	X,
} from "lucide-react";
import {
	type Dispatch,
	type ReactNode,
	type SetStateAction,
	useEffect,
	useId,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import {
	PromptInput,
	PromptInputActions,
	PromptInputTextarea,
} from "@/components/chat/prompt-input";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	Sheet,
	SheetContent,
	SheetHeader,
	SheetTitle,
} from "@/components/ui/sheet";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { Adjust } from "./Adjust";
import { api, assetUrl, useDemo, useLibrary } from "./api";
import { Extend } from "./Extend";
import { outlines } from "./guide";
import { useI18n } from "./i18n";
import { type ChosenLora, LoraPicker, useLoras } from "./Loras";
import { MaskPainter } from "./MaskPainter";
import { linkedTag } from "./ModelFolders";
import { PickerDialog } from "./Picker";

export interface Draft {
	prompt: string;
	modelIds: string[];
	aspectRatio?: string;
	count: number;
	durationSeconds?: number;
	/** How much a model that redraws the reference changes it. */
	strength?: number;
	/** The area of the reference to redraw; the rest is kept. */
	maskAssetId?: string;
	/** LoRAs for the models that take them. */
	loras?: ChosenLora[];
	/** A character and a style from the library, added by the server. */
	characterId?: string;
	styleId?: string;
	/** A picture whose outlines, pose or depth the new one follows. */
	guide?: {
		assetId: string;
		kind: GuideKind;
		ready: boolean;
		strength?: number;
	};
}

interface Props {
	models: ModelSpec[];
	providers: ProviderStatus[];
	references: string[];
	setReferences: Dispatch<SetStateAction<string[]>>;
	busy: boolean;
	error: string | null;
	/** Sends the turn; the prompt is cleared only once it is accepted. */
	onSubmit(draft: Draft): Promise<unknown>;
	/** The chosen picture: a column on wide screens, a sheet on narrow ones. */
	inspector: {
		content: ReactNode;
		/** False while no picture is chosen: there is no column, nor button. */
		chosen: boolean;
		/** Leaves the picture: the column goes with it. */
		onClose(): void;
	};
	/** Shown above the prompt: the session's results. */
	children?: ReactNode;
}

const STORAGE_KEY = "hatchlight.models";
/** From this width the settings open above the prompt, not in a sheet. */
const WIDE = "(min-width: 1024px) and (min-height: 560px)";
/**
 * From this width the chosen picture has a column of its own too; below it
 * the picture opens in a sheet, so the turns keep room to breathe. Matches
 * the `roomy` breakpoint in index.css.
 */
export const ROOMY = "(min-width: 1200px)";
/** The ratio item that leaves the shape to each model. */
const DEFAULT_RATIO = "default";
/** The length item that leaves each model at its shortest. */
const SHORTEST = "shortest";

/** The longest side of the outline preview, made in the browser. */
const PREVIEW_SIDE = 512;

/**
 * The outlines the engine will find in a picture, as a picture to show:
 * made here only to preview them, with the engine's own method.
 */
async function outlinePreview(src: string): Promise<string> {
	const picture = new Image();
	picture.crossOrigin = "anonymous";
	picture.src = src;
	await picture.decode();
	const scale = Math.min(
		1,
		PREVIEW_SIDE / Math.max(picture.naturalWidth, picture.naturalHeight),
	);
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
	canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));
	const context = canvas.getContext("2d");
	if (!context) throw new Error("No canvas to draw on");
	context.drawImage(picture, 0, 0, canvas.width, canvas.height);
	const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
	pixels.data.set(outlines(pixels.data, canvas.width, canvas.height));
	context.putImageData(pixels, 0, 0);
	return canvas.toDataURL("image/png");
}

/** Makes `ids` the models the composer starts with next time. */
export function rememberModels(ids: string[]): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
	} catch {
		// Storage can be unavailable; the composer then starts with none.
	}
}

function savedModels(): string[] {
	try {
		const value = JSON.parse(storedValue(localStorage, STORAGE_KEY) ?? "[]");
		return Array.isArray(value) ? value : [];
	} catch {
		return [];
	}
}

function useMedia(media: string): boolean {
	return useSyncExternalStore(
		(change) => {
			const query = window.matchMedia(media);
			query.addEventListener("change", change);
			return () => query.removeEventListener("change", change);
		},
		() => window.matchMedia(media).matches,
	);
}

/** A part of the settings, opened by its button in the prompt. */
type Panel = "models" | "format" | "more";

const LABEL = "font-mono text-[11px] tracking-[0.14em] text-dim uppercase";

export function Composer(props: Props) {
	const { models, providers, references, setReferences, inspector } = props;
	const { t, explain, number, language } = useI18n();
	const ids = {
		prompt: useId(),
		panel: useId(),
		ratio: useId(),
		count: useId(),
		strength: useId(),
		length: useId(),
		guideKind: useId(),
		guideMap: useId(),
		guideStrength: useId(),
	};
	const wide = useMedia(WIDE);
	const roomy = useMedia(ROOMY);
	// The settings open one part at a time, above the prompt; on narrow
	// screens, in a sheet.
	const [panel, setPanel] = useState<Panel | null>(null);
	const [prompt, setPrompt] = useState("");
	const [chosen, setChosen] = useState<string[]>(savedModels);
	// A public demo has one model: chosen from the start, and nothing else
	// to choose.
	const demo = useDemo() !== null;
	useEffect(() => {
		if (!demo || models.length === 0) return;
		if (!models.some((m) => chosen.includes(m.id))) {
			setChosen(models.map((m) => m.id));
		}
	}, [demo, models, chosen]);
	const [aspectRatio, setAspectRatio] = useState("");
	const [count, setCount] = useState(1);
	const [media, setMedia] = useState<Media>("image");
	// The picker window, to find and set up another model.
	const [picking, setPicking] = useState(false);
	const [seconds, setSeconds] = useState<number | null>(null);
	// Unset, the slider shows the chosen models' own strength.
	const [moved, setStrength] = useState<number | null>(null);
	const [loras, setLoras] = useState<ChosenLora[]>([]);
	const known = useLoras();
	// A character and a style from the library, kept after sending like
	// the guide: the next try usually keeps them.
	const library = useLibrary();
	const [applied, setApplied] = useState<Record<LibraryKind, string | null>>({
		character: null,
		style: null,
	});
	const entries = library.data ?? [];
	const character = entries.find((e) => e.id === applied.character) ?? null;
	const style = entries.find((e) => e.id === applied.style) ?? null;
	/** Applies an entry: its ratio and model fill what is not chosen yet. */
	const apply = (entry: LibraryEntry) => {
		setApplied((current) => ({ ...current, [entry.kind]: entry.id }));
		if (entry.aspectRatio && !aspectRatio) setAspectRatio(entry.aspectRatio);
		const preferred = models.find((m) => m.id === entry.modelId);
		if (preferred) {
			setMedia(preferred.media);
			setChosen([preferred.id]);
		}
	};
	const fileInput = useRef<HTMLInputElement>(null);
	// The area of the reference to redraw, for the reference it was marked on.
	const [mask, setMask] = useState<{
		reference: string;
		id: string;
		/** The marks as painted, to show over the picture. */
		marks: string;
	} | null>(null);
	// A picture to follow the outlines, pose or depth of, and how.
	const [guide, setGuide] = useState<string | null>(null);
	const [guideKind, setGuideKind] = useState<GuideKind>("outlines");
	const [guideMap, setGuideMap] = useState(false);
	// Unset, the slider shows the chosen models' own strength.
	const [guideMoved, setGuideMoved] = useState<number | null>(null);
	const [guidePreview, setGuidePreview] = useState<string | null>(null);
	const guideInput = useRef<HTMLInputElement>(null);
	const [painting, setPainting] = useState(false);
	const [extending, setExtending] = useState(false);
	// The reference being turned or cropped.
	const [adjusting, setAdjusting] = useState<string | null>(null);
	// A richer prompt offered for the one written; nothing changes until used.
	const [suggestion, setSuggestion] = useState<string | null>(null);
	const [improving, setImproving] = useState<AbortController | null>(null);
	const [improveError, setImproveError] = useState<unknown>(null);
	// A public demo takes no uploads, and has no language model to write with:
	// references are the visitor's own pictures, used as they are.
	const [only] = references.length === 1 ? references : [];
	const marked = only != null && mask?.reference === only ? mask : null;
	const maskId = marked?.id ?? null;
	// Marking an area is offered when a picture model here can use it.
	const canMask = models.some(
		(m) => m.media === "image" && m.capabilities.mask != null,
	);

	const ready = new Set(
		providers.filter((p) => p.hasKey || !p.requiresKey).map((p) => p.id),
	);
	/** Why a model cannot be used right now, if it cannot. */
	const blocked = (model: ModelSpec): string | null => {
		if (!ready.has(model.providerId)) {
			return t("composer.blocked.needsKey", { model: model.name });
		}
		if (references.length > model.capabilities.maxReferenceImages) {
			return model.capabilities.maxReferenceImages === 0
				? t("composer.blocked.noReferences", { model: model.name })
				: t("composer.blocked.tooManyReferences", {
						model: model.name,
						count: model.capabilities.maxReferenceImages,
					});
		}
		if (maskId && model.capabilities.mask == null) {
			return t("composer.blocked.noMask", { model: model.name });
		}
		if (
			model.capabilities.needsReference &&
			references.length === 0 &&
			// The character's pictures, only where the server adds them.
			!(character?.pictureIds.length && followsPictures(model.capabilities))
		) {
			return t("composer.blocked.needsReference", { model: model.name });
		}
		if (
			guide &&
			model.media === "image" &&
			!followsGuide(model.capabilities.guide, {
				kind: guideKind,
				ready: guideMap,
			})
		) {
			return model.capabilities.guide?.kinds.includes(guideKind)
				? t("composer.blocked.guideNeedsMap", { model: model.name })
				: t("composer.blocked.noGuide", { model: model.name });
		}
		return null;
	};
	// Images and videos are chosen separately: they differ in cost by orders of
	// magnitude, and nobody compares one against the other.
	// An upscaler is offered on pictures made, not here.
	const offered = models.filter(
		(m) => m.media === media && m.capabilities.upscale == null,
	);
	const selected = offered.filter((m) => chosen.includes(m.id) && !blocked(m));
	const offeredRatios = [
		...new Set(selected.flatMap((m) => m.capabilities.aspectRatios)),
	];
	const maxCount = Math.max(1, ...selected.map((m) => m.capabilities.maxCount));
	const durations = [
		...new Set(selected.flatMap((m) => m.capabilities.durations ?? [])),
	].sort((a, b) => a - b);
	// Some models redraw the reference picture: how much is up to the person.
	const redrawer = selected.find((m) => m.capabilities.strength != null);
	const redrawing = references.length > 0 && redrawer != null;
	// A marked part is redrawn more than a whole picture, unless moved.
	const strength =
		moved ??
		(maskId
			? (redrawer?.capabilities.mask ?? redrawer?.capabilities.strength)
			: redrawer?.capabilities.strength);
	// A guide is offered once a chosen model follows one, and stays while set.
	const guiding = media === "image" && guide != null;
	const guider = selected.find((m) => m.capabilities.guide != null);
	const canGuide = media === "image" && (guide != null || guider != null);
	const guideStrength =
		guideMoved ?? guider?.capabilities.guide?.strength ?? 0.75;
	// Models that follow their pictures as examples, rather than redraw or
	// enlarge them, keep the people in them: characters. Ideogram Character,
	// which needs one, is such a model.
	const followsPeople =
		media === "image" &&
		selected.some(
			(m) =>
				m.capabilities.maxReferenceImages > 0 &&
				m.capabilities.strength == null &&
				m.capabilities.upscale == null,
		);
	// LoRAs are offered for the families the chosen models take.
	const loraBases = [
		...new Set(selected.flatMap((m) => m.capabilities.loraBase ?? [])),
	];
	// At most MAX_LORAS for each family: each model gets its own family's.
	const sentLoras = loraBases.flatMap((base) =>
		loras
			.filter((chosen) =>
				known.data?.some((lora) => lora.id === chosen.id && lora.base === base),
			)
			.slice(0, MAX_LORAS),
	);
	// A redrawn picture keeps the reference's shape, and a guided one its
	// guide's: no ratio to choose.
	const ratios =
		(redrawing && selected.every((m) => m.capabilities.strength != null)) ||
		(guiding && selected.every((m) => m.capabilities.guide != null))
			? []
			: offeredRatios;
	const ratio = ratios.includes(aspectRatio) ? aspectRatio : "";
	const each = Math.min(count, maxCount);
	const length =
		seconds != null && durations.includes(seconds) ? seconds : null;

	// Without storage, the selection lasts for this visit only.
	useEffect(() => rememberModels(chosen), [chosen]);

	// Open on the kind of output the remembered models make, e.g. after a
	// first video chosen in the welcome.
	const settled = useRef(false);
	useEffect(() => {
		if (settled.current || models.length === 0) return;
		settled.current = true;
		const kinds = models
			.filter((m) => chosen.includes(m.id))
			.map((m) => m.media);
		if (kinds.length > 0 && !kinds.includes("image")) setMedia("video");
	}, [models, chosen]);

	const upload = useMutation({
		mutationFn: api.upload,
		onSuccess: (asset) => setReferences([...references, asset.id]),
	});
	const guideUpload = useMutation({
		mutationFn: api.upload,
		onSuccess: (asset) => setGuide(asset.id),
	});

	// The outlines the engine will find, shown before anything is made.
	const previewing = guide != null && guideKind === "outlines" && !guideMap;
	useEffect(() => {
		setGuidePreview(null);
		if (!previewing || guide == null) return;
		let current = true;
		outlinePreview(assetUrl(guide)).then(
			(url) => {
				if (current) setGuidePreview(url);
			},
			// Without a preview, the picture itself is shown.
			() => {},
		);
		return () => {
			current = false;
		};
	}, [previewing, guide]);

	// Kept in a ref too, so a second click before the next render is ignored
	// and the request stops when the composer goes away.
	const improvingRef = useRef<AbortController | null>(null);
	useEffect(() => () => improvingRef.current?.abort(), []);
	// The prompt as typed now, to drop a suggestion for one since changed.
	const promptRef = useRef(prompt);
	promptRef.current = prompt;

	const stopImproving = () => {
		improvingRef.current?.abort();
		improvingRef.current = null;
		setImproving(null);
	};

	const improve = async () => {
		const idea = prompt.trim();
		if (idea === "" || improvingRef.current) return;
		const controller = new AbortController();
		improvingRef.current = controller;
		setImproving(controller);
		setImproveError(null);
		try {
			const { prompt: better } = await api.improvePrompt(
				{
					prompt: idea,
					modelIds: selected.map((m) => m.id),
					editing: references.length > 0,
					language,
				},
				controller.signal,
			);
			// Written for a prompt that is no longer there: using it would
			// overwrite what was typed since.
			if (!controller.signal.aborted && promptRef.current.trim() === idea) {
				// Not under what was open: it is what was asked for.
				setPanel(null);
				setSuggestion(better);
			}
		} catch (problem) {
			if (!controller.signal.aborted) setImproveError(problem);
		} finally {
			if (improvingRef.current === controller) {
				improvingRef.current = null;
				setImproving(null);
			}
		}
	};

	const canSend = prompt.trim() !== "" && selected.length > 0 && !props.busy;
	const submit = () => {
		if (!canSend) return;
		const sent = prompt.trim();
		const accepted = props.onSubmit({
			prompt: sent,
			modelIds: selected.map((m) => m.id),
			aspectRatio: ratio || undefined,
			count: each,
			// Unset, each model uses its shortest length.
			durationSeconds: length ?? undefined,
			// Unmoved, each model redraws by its own.
			strength: redrawing && moved != null ? moved : undefined,
			maskAssetId: maskId ?? undefined,
			loras: sentLoras.length > 0 ? sentLoras : undefined,
			characterId: character?.id,
			styleId: style?.id,
			// Unmoved, each model follows the guide by its own strength. The guide
			// stays after sending, unlike references: the next try usually
			// keeps the same layout.
			guide:
				guiding && guide
					? {
							assetId: guide,
							kind: guideKind,
							ready: guideMap,
							...(guideMoved != null && { strength: guideMoved }),
						}
					: undefined,
		});
		// Kept when refused, so nothing typed is lost; cleared once accepted,
		// unless it was changed meanwhile.
		void accepted.then(
			() => setPrompt((current) => (current.trim() === sent ? "" : current)),
			() => {},
		);
		setPanel(null);
		// Whatever was offered was for the prompt just sent.
		stopImproving();
		setSuggestion(null);
		setImproveError(null);
	};

	// A window of its own replaces the settings sheet, so the two never stack.
	const leaveSheet = () => {
		if (!wide) setPanel(null);
	};

	// Chosen models that have a key but are ruled out by the reference images.
	const overReferenceLimit =
		selected.length === 0 &&
		offered.some((m) => chosen.includes(m.id) && ready.has(m.providerId));
	// Why the guide leaves no chosen model, when it is the guide: a model
	// that follows this kind but only from a map, or none that follows one.
	const guideBlocked = guiding
		? offered.filter(
				(m) =>
					chosen.includes(m.id) &&
					references.length <= m.capabilities.maxReferenceImages,
			)
		: [];
	const blockedByGuide =
		guideBlocked.length === 0
			? null
			: guideBlocked.some((m) =>
						m.capabilities.guide?.kinds.includes(guideKind),
					)
				? t("composer.guideNeedsMap")
				: t("composer.guideNoModel");
	const error =
		props.error ??
		(upload.error ? explain(upload.error) : null) ??
		(guideUpload.error ? explain(guideUpload.error) : null) ??
		(improveError ? explain(improveError) : null) ??
		(overReferenceLimit
			? (blockedByGuide ?? t("composer.tooManyReferences"))
			: null);
	const total = selected.length * each;
	const hasLoras =
		known.data?.some((lora) => loraBases.includes(lora.base)) ?? false;

	// What was attached stays in sight: it changes what is made.
	const attached = references.length > 0 && (
		<div className="flex flex-col gap-2.5">
			<span className={LABEL}>
				{followsPeople
					? t("composer.characters")
					: t("composer.referenceImages")}
			</span>
			<ul
				className="flex flex-wrap gap-2"
				aria-label={
					followsPeople
						? t("composer.characters")
						: t("composer.referenceImages")
				}
			>
				{references.map((id) => (
					<li key={id} className="relative">
						{demo ? (
							<img
								src={assetUrl(id)}
								alt={t("common.reference")}
								className="block size-14 rounded-[10px] object-cover"
							/>
						) : (
							<button
								type="button"
								onClick={() => {
									leaveSheet();
									setAdjusting(id);
								}}
								aria-label={t("composer.adjust")}
								title={t("composer.adjust")}
								className="block rounded-[10px] outline-none focus-visible:ring-3 focus-visible:ring-ring/60"
							>
								<img
									src={assetUrl(id)}
									alt={t("common.reference")}
									className="size-14 rounded-[10px] object-cover transition-opacity hover:opacity-80"
								/>
							</button>
						)}
						{id === only && marked && (
							// The marked area, as it was painted.
							<img
								src={marked.marks}
								alt=""
								className="pointer-events-none absolute inset-0 size-14 rounded-[10px] object-cover opacity-55"
							/>
						)}
						<button
							type="button"
							aria-label={t("composer.removeReference")}
							onClick={() => setReferences(references.filter((r) => r !== id))}
							className="absolute -top-1.5 -right-1.5 grid size-6 place-items-center rounded-full border border-line-strong bg-panel-2 text-soft outline-none after:absolute after:-inset-2 hover:text-ink focus-visible:ring-3 focus-visible:ring-ring/60"
						>
							<X className="size-3.5" />
						</button>
					</li>
				))}
				<li hidden={demo}>
					<button
						type="button"
						onClick={() => fileInput.current?.click()}
						disabled={upload.isPending}
						aria-label={
							upload.isPending
								? t("composer.uploading")
								: t("composer.addReference")
						}
						title={t("composer.addReference")}
						className="grid size-14 place-items-center rounded-[10px] border border-dashed border-line-strong text-dim outline-none transition-colors hover:border-dim hover:text-ink focus-visible:ring-3 focus-visible:ring-ring/60 disabled:opacity-60"
					>
						{upload.isPending ? (
							<Loader2 className="size-[18px] animate-spin" />
						) : (
							<Plus className="size-[18px]" />
						)}
					</button>
				</li>
			</ul>
			{only != null && canMask && !demo && (
				<div className="flex flex-wrap gap-1.5">
					<Button
						variant="outline"
						onClick={() => {
							leaveSheet();
							setPainting(true);
						}}
					>
						{maskId ? t("composer.editArea") : t("composer.markArea")}
					</Button>
					<Button
						variant="outline"
						onClick={() => {
							leaveSheet();
							setExtending(true);
						}}
					>
						{t("composer.extend")}
					</Button>
					{maskId && (
						<Button
							variant="ghost"
							onClick={() => setMask(null)}
							className="text-dim"
						>
							{t("composer.removeMask")}
						</Button>
					)}
				</div>
			)}
			{followsPeople && references.length > 0 && (
				<p className="text-xs leading-relaxed text-dim">
					{t("composer.charactersHint")}
				</p>
			)}
			{redrawing && strength != null && (
				<div className="flex flex-col gap-3">
					<div className="flex items-baseline justify-between">
						<span id={ids.strength} className={LABEL}>
							{t("composer.strength")}
						</span>
						<span className="font-mono text-[13px]">
							{number(strength, { style: "percent" })}
						</span>
					</div>
					<Slider
						aria-labelledby={ids.strength}
						min={0.1}
						max={1}
						step={0.05}
						value={[strength]}
						onValueChange={(value) =>
							setStrength(
								typeof value === "number" ? value : (value[0] ?? strength),
							)
						}
						format={{ style: "percent" }}
						locale={language}
						getAriaValueText={(_, value) =>
							t("composer.strengthValue", {
								amount: number(value, { style: "percent" }),
							})
						}
						className="py-2"
					/>
				</div>
			)}
		</div>
	);
	const panels = {
		models: (
			<>
				{models.some((m) => m.media === "video") && (
					<Tabs
						value={media}
						onValueChange={(value) => setMedia(value as Media)}
					>
						<TabsList aria-label={t("composer.output")} className="w-full">
							<TabsTrigger value="image">{t("composer.images")}</TabsTrigger>
							<TabsTrigger value="video">{t("composer.video")}</TabsTrigger>
						</TabsList>
					</Tabs>
				)}
				<fieldset className="flex min-w-0 flex-col gap-1.5">
					<legend className={cn(LABEL, "mb-2.5")}>
						{t("composer.models")}
					</legend>
					{offered
						.filter((m) => ready.has(m.providerId) || chosen.includes(m.id))
						.map((model) => {
							const reason = blocked(model);
							const on = chosen.includes(model.id) && !reason;
							return (
								<Toggle
									key={model.id}
									variant="outline"
									pressed={on}
									disabled={reason !== null}
									title={reason ?? model.id}
									onPressedChange={(pressed) =>
										setChosen(
											pressed
												? [...chosen, model.id]
												: chosen.filter((id) => id !== model.id),
										)
									}
									className="h-auto min-h-11 w-full justify-start gap-2.5 rounded-xl border-line bg-panel px-3 py-2 text-left font-normal hover:bg-panel-2 aria-pressed:border-orange aria-pressed:bg-panel aria-pressed:hover:bg-panel-2"
								>
									<i
										aria-hidden="true"
										className={cn(
											"size-2 shrink-0 rounded-full",
											ready.has(model.providerId) ? "bg-good" : "bg-dim",
										)}
									/>
									<span className="min-w-0 flex-1 truncate">{model.name}</span>
									{/* A model from another app's folder says which app. */}
									<span className="shrink-0 font-mono text-[11px] text-dim">
										{model.linked
											? linkedTag(t, model.linked)
											: model.providerId}
									</span>
								</Toggle>
							);
						})}
					<Button
						variant="outline"
						hidden={demo}
						onClick={() => {
							leaveSheet();
							setPicking(true);
						}}
						className="min-h-11 justify-start gap-2 rounded-xl border-dashed text-dim hover:text-ink dark:bg-transparent"
					>
						<Plus />
						{t("composer.chooseModel")}
					</Button>
				</fieldset>
			</>
		),
		format: (
			<>
				{ratios.length > 0 && (
					<div className="flex flex-col gap-2.5">
						<span id={ids.ratio} className={LABEL}>
							{t("composer.ratio")}
						</span>
						<ToggleGroup
							aria-labelledby={ids.ratio}
							value={[ratio || DEFAULT_RATIO]}
							onValueChange={(values) => {
								const [value = DEFAULT_RATIO] = values;
								setAspectRatio(value === DEFAULT_RATIO ? "" : value);
							}}
							className="grid w-full grid-cols-4 gap-1.5"
						>
							{[DEFAULT_RATIO, ...ratios].map((value) => (
								<ToggleGroupItem
									key={value}
									value={value}
									variant="outline"
									className="h-[52px] min-w-0 rounded-[10px] border-line bg-panel px-1 font-mono text-xs leading-tight wrap-anywhere whitespace-normal text-soft aria-pressed:border-ink aria-pressed:bg-panel-2 aria-pressed:text-ink"
								>
									{value === DEFAULT_RATIO ? t("composer.ratioDefault") : value}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
					</div>
				)}

				{maxCount > 1 && (
					<div className="flex flex-col gap-3">
						<div className="flex items-baseline justify-between">
							<span id={ids.count} className={LABEL}>
								{media === "video"
									? t("composer.videoCount")
									: t("composer.imageCount")}
							</span>
							<span className="font-mono text-[13px]">{number(each)}</span>
						</div>
						<Slider
							aria-labelledby={ids.count}
							min={1}
							max={maxCount}
							step={1}
							value={[each]}
							onValueChange={(value) =>
								setCount(typeof value === "number" ? value : (value[0] ?? 1))
							}
							locale={language}
							className="py-2"
						/>
					</div>
				)}

				{durations.length > 0 && (
					<div className="flex flex-col gap-2.5">
						<span id={ids.length} className={LABEL}>
							{t("composer.length")}
						</span>
						<Select
							value={length == null ? SHORTEST : String(length)}
							onValueChange={(value) =>
								setSeconds(value && value !== SHORTEST ? Number(value) : null)
							}
							items={[
								{ value: SHORTEST, label: t("composer.lengthShortest") },
								...durations.map((d) => ({
									value: String(d),
									label: t("format.seconds", { seconds: d }),
								})),
							]}
						>
							<SelectTrigger
								aria-labelledby={ids.length}
								className="h-10 w-full rounded-xl bg-panel data-[size=default]:h-10"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={SHORTEST}>
									{t("composer.lengthShortest")}
								</SelectItem>
								{durations.map((d) => (
									<SelectItem key={d} value={String(d)}>
										{t("format.seconds", { seconds: d })}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				)}
			</>
		),
		more: (
			<>
				{!demo && (
					<div>
						<Button
							variant="outline"
							onClick={() => fileInput.current?.click()}
							disabled={upload.isPending}
						>
							<ImagePlus />
							{upload.isPending
								? t("composer.uploading")
								: t("composer.addReference")}
						</Button>
					</div>
				)}

				{canGuide && (
					<div className="flex flex-col gap-2.5">
						<span className={LABEL}>{t("composer.guide")}</span>
						<div className="flex flex-wrap items-start gap-2">
							{guide ? (
								<div className="relative">
									<img
										src={guidePreview ?? assetUrl(guide)}
										alt={
											guidePreview
												? t("composer.guidePreview")
												: t("composer.guide")
										}
										className="block size-20 rounded-[10px] bg-black object-contain"
									/>
									<button
										type="button"
										aria-label={t("composer.removeGuide")}
										onClick={() => setGuide(null)}
										className="absolute -top-1.5 -right-1.5 grid size-6 place-items-center rounded-full border border-line-strong bg-panel-2 text-soft outline-none after:absolute after:-inset-2 hover:text-ink focus-visible:ring-3 focus-visible:ring-ring/60"
									>
										<X className="size-3.5" />
									</button>
								</div>
							) : (
								<button
									type="button"
									hidden={demo}
									onClick={() => guideInput.current?.click()}
									disabled={guideUpload.isPending}
									aria-label={
										guideUpload.isPending
											? t("composer.uploading")
											: t("composer.addGuide")
									}
									title={t("composer.addGuide")}
									className="grid size-20 place-items-center rounded-[10px] border border-dashed border-line-strong text-dim outline-none transition-colors hover:border-dim hover:text-ink focus-visible:ring-3 focus-visible:ring-ring/60 disabled:opacity-60"
								>
									{guideUpload.isPending ? (
										<Loader2 className="size-[18px] animate-spin" />
									) : (
										<Plus className="size-[18px]" />
									)}
								</button>
							)}
							{references.length > 0 && (
								<Button
									variant="outline"
									onClick={() => {
										// The picture last chosen, e.g. from the gallery.
										const last = references.at(-1);
										if (last == null) return;
										setGuide(last);
										setReferences(references.filter((id) => id !== last));
									}}
								>
									{t("composer.guideFromReference")}
								</Button>
							)}
						</div>
						{guidePreview && (
							<p className="text-xs leading-relaxed text-dim">
								{t("composer.guidePreviewHint")}
							</p>
						)}
						<span id={ids.guideKind} className="sr-only">
							{t("composer.guideKind")}
						</span>
						<ToggleGroup
							aria-labelledby={ids.guideKind}
							value={[guideKind]}
							onValueChange={(values) => {
								const [value] = values;
								if (value) setGuideKind(value as GuideKind);
							}}
							className="grid w-full grid-cols-3 gap-1.5"
						>
							{GUIDE_KINDS.map((kind) => (
								<ToggleGroupItem
									key={kind}
									value={kind}
									variant="outline"
									className="h-10 min-w-0 rounded-[10px] border-line bg-panel px-1 text-xs text-soft aria-pressed:border-ink aria-pressed:bg-panel-2 aria-pressed:text-ink"
								>
									{kind === "outlines"
										? t("composer.guideOutlines")
										: kind === "pose"
											? t("composer.guidePose")
											: t("composer.guideDepth")}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
						<label
							htmlFor={ids.guideMap}
							className="flex items-center justify-between gap-3 text-sm"
						>
							{t("composer.guideMap")}
							<Switch
								id={ids.guideMap}
								checked={guideMap}
								onCheckedChange={setGuideMap}
							/>
						</label>
						{guideKind !== "outlines" && !guideMap && (
							<p className="text-xs leading-relaxed text-dim">
								{t("composer.guideMapHint")}
							</p>
						)}
						<div className="flex items-baseline justify-between">
							<span id={ids.guideStrength} className={LABEL}>
								{t("composer.guideStrength")}
							</span>
							<span className="font-mono text-[13px]">
								{number(guideStrength, { style: "percent" })}
							</span>
						</div>
						<Slider
							aria-labelledby={ids.guideStrength}
							min={0.1}
							max={1}
							step={0.05}
							value={[guideStrength]}
							onValueChange={(value) =>
								setGuideMoved(
									typeof value === "number"
										? value
										: (value[0] ?? guideStrength),
								)
							}
							format={{ style: "percent" }}
							locale={language}
							getAriaValueText={(_, value) =>
								t("composer.guideStrengthValue", {
									amount: number(value, { style: "percent" }),
								})
							}
							className="py-2"
						/>
					</div>
				)}

				{entries.length > 0 && (
					<div className="flex flex-col gap-2.5">
						<span className={LABEL}>{t("composer.library")}</span>
						{(["character", "style"] as const).map((kind) => {
							const on = kind === "character" ? character : style;
							const offeredEntries = entries.filter((e) => e.kind === kind);
							if (on) {
								return (
									<div
										key={kind}
										className="flex items-center gap-2 rounded-xl border border-line bg-panel py-1 pr-1 pl-1.5 text-sm"
									>
										{on.pictureIds[0] ? (
											<img
												src={assetUrl(on.pictureIds[0])}
												alt=""
												className="size-8 shrink-0 rounded-lg object-cover"
											/>
										) : null}
										<span className="min-w-0 flex-1 truncate" title={on.name}>
											{kind === "character"
												? t("composer.characterApplied", { name: on.name })
												: t("composer.styleApplied", { name: on.name })}
										</span>
										<Button
											variant="ghost"
											size="icon"
											onClick={() =>
												setApplied((current) => ({ ...current, [kind]: null }))
											}
											aria-label={t("composer.libraryRemove", {
												name: on.name,
											})}
										>
											<X aria-hidden="true" />
										</Button>
									</div>
								);
							}
							if (offeredEntries.length === 0) return null;
							const label =
								kind === "character"
									? t("composer.chooseCharacter")
									: t("composer.chooseStyle");
							return (
								<Select
									key={kind}
									value={null}
									onValueChange={(next: string | null) => {
										const entry = offeredEntries.find((e) => e.id === next);
										if (entry) apply(entry);
									}}
								>
									<SelectTrigger
										aria-label={label}
										className="h-10 w-full rounded-xl bg-panel data-[size=default]:h-10"
									>
										<SelectValue placeholder={label} />
									</SelectTrigger>
									<SelectContent alignItemWithTrigger={false}>
										{offeredEntries.map((entry) => (
											<SelectItem key={entry.id} value={entry.id}>
												{entry.name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							);
						})}
					</div>
				)}

				{hasLoras && (
					<div className="flex flex-col gap-2.5">
						<span className={LABEL}>{t("composer.styles")}</span>
						<LoraPicker bases={loraBases} value={loras} onChange={setLoras} />
					</div>
				)}
			</>
		),
	};
	// What is set in the rest of the settings, for the button that opens them.
	const set = [
		character?.name,
		style?.name,
		guiding && t("composer.guide"),
		sentLoras.length > 0 && t("composer.styles"),
	].filter(Boolean);
	const chips: { id: Panel; text: string; tour?: string }[] = [
		{
			id: "models",
			text:
				selected.length === 0
					? t("composer.summaryNone")
					: selected.length === 1
						? (selected[0]?.name ?? "")
						: t("composer.summaryModels", { count: selected.length }),
			tour: "composer-models",
		},
		...(ratios.length > 0 || maxCount > 1 || durations.length > 0
			? [
					{
						id: "format" as const,
						text:
							[
								ratio,
								each > 1 && t("composer.summaryEach", { count: each }),
								length != null && t("format.seconds", { seconds: length }),
							]
								.filter(Boolean)
								.join(" · ") || t("composer.format"),
					},
				]
			: []),
		...(!demo || canGuide || entries.length > 0 || hasLoras
			? [
					{
						id: "more" as const,
						text: set.join(", ") || t("composer.more"),
						tour: hasLoras ? "composer-styles" : "composer-settings",
					},
				]
			: []),
	];
	const names: Record<Panel, string> = {
		models: t("composer.models"),
		format: t("composer.format"),
		more: t("composer.more"),
	};
	const opened = chips.some((chip) => chip.id === panel) ? panel : null;
	// Closed for good when its button goes, as when the models change.
	if (panel && !opened) setPanel(null);
	// A panel above the prompt does not turn into a sheet, nor back.
	const [wasWide, setWasWide] = useState(wide);
	if (wasWide !== wide) {
		setWasWide(wide);
		setPanel(null);
	}
	// A sheet keeps what it shows until it has gone.
	const [last, setLast] = useState<Panel>("models");
	if (opened && last !== opened) setLast(opened);
	const body = (
		<div className="flex flex-col gap-[22px]">{panels[opened ?? last]}</div>
	);
	// What is new in the region above the prompt is at its top.
	const region = useRef<HTMLDivElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: they are what brings something new
	useEffect(() => {
		if (region.current) region.current.scrollTop = 0;
	}, [opened, suggestion]);
	// The panel comes before its button: the keyboard goes to it.
	const panelRef = useRef<HTMLElement>(null);
	useEffect(() => {
		if (opened && wide) panelRef.current?.focus();
	}, [opened, wide]);

	return (
		<>
			<section
				aria-label={t("composer.promptAndResults")}
				className="flex min-h-0 min-w-0 flex-col"
				// From anywhere here, the prompt and the buttons included.
				onKeyDown={(event) => {
					if (event.key !== "Escape" || event.defaultPrevented) return;
					if (!wide || !opened || event.nativeEvent.isComposing) return;
					setPanel(null);
					document.getElementById(`${ids.panel}-${opened}`)?.focus();
				}}
			>
				<div className="min-h-0 flex-1 overflow-y-auto">{props.children}</div>
				<div className="mx-auto flex max-h-[88%] w-full max-w-[820px] shrink-0 flex-col gap-2.5 px-3 pt-2.5 pb-3 max-lg:border-t max-lg:border-[#1a1a1e] max-lg:bg-[#0c0c0f] lg:px-7 lg:pt-2 lg:pb-6">
					{/* Whatever does not fit scrolls: the prompt is always whole. */}
					<div
						ref={region}
						className="-m-1 flex min-h-0 flex-col gap-2.5 overflow-y-auto p-1 empty:hidden"
					>
						{wide && opened && (
							<section
								ref={panelRef}
								id={ids.panel}
								tabIndex={-1}
								aria-label={names[opened]}
								// A rule of the page would draw a box around it all: what is inside
								// shows the focus as it moves on.
								className="shrink-0 rounded-2xl border border-line bg-panel p-4 outline-none!"
							>
								{body}
							</section>
						)}
						{suggestion != null && (
							<section
								aria-label={t("composer.suggestion")}
								className="rise-in shrink-0 rounded-2xl border border-line bg-panel p-4"
							>
								<h3 className={LABEL}>{t("composer.suggestion")}</h3>
								<p className="mt-1.5 leading-relaxed">{suggestion}</p>
								<div className="mt-3 flex flex-wrap gap-1.5">
									<Button
										onClick={() => {
											setPrompt(suggestion);
											setSuggestion(null);
										}}
									>
										{t("composer.suggestionUse")}
									</Button>
									<Button
										variant="outline"
										onClick={improve}
										disabled={improving != null}
									>
										{t("composer.suggestionAnother")}
									</Button>
									<Button
										variant="ghost"
										onClick={() => setSuggestion(null)}
										className="text-dim"
									>
										{t("composer.suggestionDiscard")}
									</Button>
								</div>
							</section>
						)}
						{attached}
					</div>
					{/* Out of what scrolls: a refusal is never missed. */}
					<p
						role="alert"
						className="max-h-[20dvh] shrink-0 overflow-y-auto text-sm text-danger empty:hidden"
					>
						{error}
					</p>
					<PromptInput
						maxHeight="min(240px, 25dvh)"
						value={prompt}
						onValueChange={(value) => {
							setPrompt(value);
							setImproveError(null);
						}}
						onSubmit={submit}
						data-tour="composer-prompt"
						className="flex flex-col gap-1.5 shrink-0 rounded-[20px] bg-panel pl-4 lg:pl-[18px]"
					>
						<label htmlFor={ids.prompt} className="sr-only">
							{t("composer.prompt")}
						</label>
						<PromptInputTextarea
							id={ids.prompt}
							placeholder={
								references.length > 0
									? media === "video"
										? t("composer.placeholder.motion")
										: t("composer.placeholder.change")
									: media === "video"
										? t("composer.placeholder.video")
										: t("composer.placeholder.image")
							}
						/>
						<PromptInputActions className="items-end justify-between gap-2">
							<div className="-ml-2 flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
								{chips.map((chip) => (
									<Button
										key={chip.id}
										id={`${ids.panel}-${chip.id}`}
										variant="ghost"
										aria-label={
											chip.text === names[chip.id]
												? undefined
												: `${names[chip.id]}: ${chip.text}`
										}
										aria-haspopup={wide ? undefined : "dialog"}
										aria-expanded={opened === chip.id}
										aria-controls={
											wide && opened === chip.id ? ids.panel : undefined
										}
										data-tour={chip.tour}
										onClick={(event) => {
											event.stopPropagation();
											setPanel(opened === chip.id ? null : chip.id);
										}}
										className="max-w-56 max-md:min-h-10 gap-1.5 px-2.5 text-[13px] font-normal text-soft aria-expanded:bg-panel-2 aria-expanded:text-ink"
									>
										<span className="truncate">{chip.text}</span>
										<ChevronDown aria-hidden="true" className="text-dim" />
									</Button>
								))}
								{demo ? null : improving ? (
									<Button
										variant="ghost"
										onClick={(event) => {
											event.stopPropagation();
											stopImproving();
										}}
										className="gap-2 px-2.5 text-[13px] font-normal text-dim"
									>
										<Square className="size-3 fill-current" />
										<span className="animate-pulse">
											{t("composer.improving")}
										</span>
										<span className="sr-only">{t("composer.improveStop")}</span>
									</Button>
								) : (
									<Button
										variant="ghost"
										onClick={(event) => {
											event.stopPropagation();
											void improve();
										}}
										disabled={prompt.trim() === ""}
										className="gap-2 px-2.5 text-[13px] font-normal text-dim"
									>
										<Sparkles />
										{t("composer.improve")}
									</Button>
								)}
							</div>
							<Button
								variant="aurora"
								onClick={(event) => {
									event.stopPropagation();
									submit();
								}}
								disabled={!canSend}
								data-tour="composer-generate"
								aria-label={
									total > 0
										? t("composer.make", { count: total })
										: t("composer.generate")
								}
								title={
									total > 0
										? t("composer.make", { count: total })
										: t("composer.generate")
								}
								className="min-h-11 min-w-11 px-3 text-[15px]"
							>
								{/* More than one says how many: it may cost. */}
								{total > 1 && <span>{number(total)}</span>}
								<ArrowUp aria-hidden="true" />
							</Button>
						</PromptInputActions>
					</PromptInput>
				</div>
			</section>
			{roomy && inspector.chosen && (
				<aside
					aria-label={t("inspector.label")}
					className="flex min-h-0 flex-col gap-3 overflow-y-auto border-l border-[#1a1a1e] px-5 py-4"
				>
					<div className="flex items-center justify-between gap-2">
						<h2 className="text-sm font-medium text-soft">
							{t("inspector.label")}
						</h2>
						<Button
							variant="ghost"
							size="icon"
							aria-label={t("common.close")}
							onClick={inspector.onClose}
						>
							<X aria-hidden="true" />
						</Button>
					</div>
					{inspector.content}
				</aside>
			)}
			{!wide && (
				<Sheet
					open={opened != null}
					onOpenChange={(open) => {
						if (!open) setPanel(null);
					}}
				>
					<SheetContent
						side="bottom"
						className="max-h-[85dvh] gap-0 rounded-t-3xl border-line bg-rail"
					>
						<SheetHeader className="px-5 pt-5 pb-3">
							<SheetTitle className="font-display text-xl font-bold">
								{names[opened ?? last]}
							</SheetTitle>
						</SheetHeader>
						<div className="min-h-0 overflow-y-auto px-5 pb-8">{body}</div>
					</SheetContent>
				</Sheet>
			)}
			{!roomy && (
				<Sheet
					open={inspector.chosen}
					onOpenChange={(open) => {
						if (!open) inspector.onClose();
					}}
				>
					{/* From the side where there is room, else from below. */}
					<SheetContent
						side={wide ? "right" : "bottom"}
						className={
							wide
								? "gap-0 border-line bg-rail data-[side=right]:w-[min(26rem,90vw)] data-[side=right]:sm:max-w-[26rem]"
								: "max-h-[85dvh] gap-0 rounded-t-3xl border-line bg-rail"
						}
					>
						<SheetHeader className="px-5 pt-5 pb-3">
							<SheetTitle className="font-display text-xl font-bold">
								{t("inspector.label")}
							</SheetTitle>
						</SheetHeader>
						<div className="min-h-0 overflow-y-auto px-5 pb-8">
							{inspector.content}
						</div>
					</SheetContent>
				</Sheet>
			)}
			{/* Outside the panels: a file may be chosen after one closes. */}
			<input
				ref={fileInput}
				type="file"
				accept="image/png,image/jpeg,image/webp"
				hidden
				onChange={(event) => {
					const file = event.target.files?.[0];
					if (file) {
						upload.mutate(file);
						// It shows above the prompt, which a sheet covers.
						leaveSheet();
					}
					event.target.value = "";
				}}
			/>
			<input
				ref={guideInput}
				type="file"
				accept="image/png,image/jpeg,image/webp"
				hidden
				onChange={(event) => {
					const file = event.target.files?.[0];
					if (file) guideUpload.mutate(file);
					event.target.value = "";
				}}
			/>
			{adjusting != null && (
				<Adjust
					src={assetUrl(adjusting)}
					onDone={async (picture) => {
						const asset = await api.upload(
							new File([picture], "adjusted", { type: picture.type }),
						);
						// Takes the old one's place; a mask drawn on it no longer fits.
						setReferences((current) =>
							current.map((id) => (id === adjusting ? asset.id : id)),
						);
						setAdjusting(null);
					}}
					onClose={() => setAdjusting(null)}
				/>
			)}
			{extending && only != null && (
				<Extend
					src={assetUrl(only)}
					onDone={async (picture, area, marks) => {
						const [larger, mask] = await Promise.all([
							api.upload(
								new File([picture], "extended", { type: picture.type }),
							),
							api.upload(new File([area], "mask.png", { type: area.type })),
						]);
						// The larger picture takes the old one's place, its new part
						// marked to be drawn.
						setReferences((current) =>
							current.map((id) => (id === only ? larger.id : id)),
						);
						setMask({ reference: larger.id, id: mask.id, marks });
						setExtending(false);
					}}
					onClose={() => setExtending(false)}
				/>
			)}
			{painting && only != null && (
				<MaskPainter
					src={assetUrl(only)}
					mask={maskId ? assetUrl(maskId) : null}
					onDone={async (blob, marks) => {
						const asset = await api.upload(
							new File([blob], "mask.png", { type: "image/png" }),
						);
						setMask({ reference: only, id: asset.id, marks });
						setPainting(false);
					}}
					onClose={() => setPainting(false)}
				/>
			)}
			{picking && (
				<PickerDialog
					media={media}
					onClose={() => setPicking(false)}
					onUse={(modelId, kind) => {
						setMedia(kind);
						setChosen((current) =>
							current.includes(modelId) ? current : [...current, modelId],
						);
						setPicking(false);
					}}
				/>
			)}
		</>
	);
}
