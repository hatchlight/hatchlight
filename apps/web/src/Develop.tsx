import {
	develop,
	egg,
	type Hatch,
	hatchAt,
	latent,
	loadImage,
	openHatch,
	stepHatch,
} from "@hatchlight/motion";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import shellUrl from "./assets/egg-shell.jpg";

/** Develop and latent frames redraw at film speed: lively, and cheap. */
export const FRAME_MS = 1000 / 24;
const DEVELOP_MS = 1600;
/** Canvases stay small; they are covered by the real picture once done. */
const CANVAS_MAX = 480;

export const reduceMotion = () =>
	typeof window !== "undefined" &&
	window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function canvasSize(ratio: number): [number, number] {
	return ratio >= 1
		? [CANVAS_MAX, Math.round(CANVAS_MAX / ratio)]
		: [Math.round(CANVAS_MAX * ratio), CANVAS_MAX];
}

/** The egg's texture, read once. Without it there is no egg, only light. */
let shell: HTMLImageElement | null = null;
let readingShell: Promise<void> | null = null;
function readShell(): Promise<void> {
	readingShell ??= loadImage(shellUrl).then(
		(image) => {
			shell = image;
		},
		() => {
			readingShell = null;
		},
	);
	return readingShell;
}

/** How dark the egg is while the job waits, and once it stopped. */
const DIM = { waiting: 0.55, running: 0, stopped: 0.65 };

/** How far in focus a picture still being made is. */
const forming = (fraction: number | undefined) =>
	0.35 + 0.55 * (fraction ?? 0.5);

/**
 * A picture still being made: an egg that cracks as `fraction` grows, and
 * opens once the model shows the picture, which comes into focus from there.
 * Nothing is drawn over it; its status goes below.
 */
export function LatentFrame(props: {
	ratio: number;
	fraction: number | undefined;
	/** The picture as the model has it now, when it shows one. */
	preview?: string;
	hatch: Hatch;
	state: keyof typeof DIM;
	/** Keeps eggs side by side from moving together. */
	seed: number;
}) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const { hatch } = props;
	// Read by the animation loop without restarting it on every progress event.
	const latest = useRef(props);
	latest.current = props;
	const picture = useRef<HTMLImageElement | null>(null);
	const [width, height] = canvasSize(props.ratio);

	const paint = useRef((element: HTMLCanvasElement, now: number) => {
		const { hatch, fraction, state, seed } = latest.current;
		const still = reduceMotion();
		stepHatch(hatch, { fraction, dim: DIM[state] }, now);
		if (still) {
			// Nothing moves by itself: each change is drawn where it ended.
			hatch.dim = DIM[state];
			hatch.crack = Math.max(hatch.crack, fraction ?? 0);
			if (picture.current) develop(element, picture.current, 0.9);
			else if (shell)
				egg(element, {
					shell,
					progress: hatch.crack,
					dim: hatch.dim,
					still,
				});
			else latent(element, 0.3, 0);
			return;
		}
		const moment = hatchAt(hatch, now);
		if (picture.current && (moment.phase === "picture" || !shell)) {
			// Comes in softly where the shell was.
			const since = moment.phase === "picture" ? moment.since : 0;
			const entering = shell ? 0.2 + 0.8 * Math.min(1, since / 800) : 1;
			develop(element, picture.current, forming(fraction) * entering);
		} else if (shell && moment.phase !== "picture") {
			const open = moment.phase === "open" ? moment.open : 0;
			const crack = moment.phase === "egg" ? moment.crack : 1;
			egg(element, {
				shell,
				progress: hatch.known || crack > 0 ? crack : undefined,
				open,
				time: now,
				seed,
				dim: hatch.dim,
				still: state !== "running" || hatch.seenAt !== null,
			});
		} else latent(element, fraction, now);
	});

	// The egg gives way to the picture once the model shows one.
	useEffect(() => {
		if (!props.preview) return;
		let current = true;
		loadImage(props.preview)
			.then((image) => {
				if (!current) return;
				picture.current = image;
				openHatch(hatch, performance.now());
				const element = canvas.current;
				if (element && reduceMotion()) {
					paint.current(element, performance.now());
				}
			})
			.catch(() => {});
		return () => {
			current = false;
		};
	}, [props.preview, hatch]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: with reduced motion nothing else redraws the egg as the job advances
	useEffect(() => {
		const element = canvas.current;
		if (element && reduceMotion()) paint.current(element, performance.now());
	}, [props.fraction, props.state]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: resizing the canvas clears it, so a new size starts the drawing again
	useLayoutEffect(() => {
		const element = canvas.current;
		if (!element) return;
		// Drawn at once, so the frame is never blank while animation frames wait.
		paint.current(element, performance.now());
		let stopped = false;
		void readShell().then(() => {
			if (!stopped) paint.current(element, performance.now());
		});
		let frame = 0;
		let last = 0;
		const draw = () => {
			const now = performance.now();
			// An egg that stopped needs no more drawing once it has darkened.
			if (
				latest.current.state === "stopped" &&
				Math.abs(hatch.dim - DIM.stopped) < 0.01
			)
				return;
			frame = requestAnimationFrame(draw);
			// The opening is quick, so it uses every frame the screen has.
			if (hatchAt(hatch, now).phase !== "open" && now - last < FRAME_MS) return;
			last = now;
			paint.current(element, now);
		};
		if (!reduceMotion()) frame = requestAnimationFrame(draw);
		return () => {
			stopped = true;
			cancelAnimationFrame(frame);
		};
	}, [width, height, hatch, props.state === "stopped"]);

	return (
		<div
			className="relative overflow-hidden rounded-2xl bg-panel"
			style={{ aspectRatio: String(props.ratio) }}
		>
			<canvas
				ref={canvas}
				width={width}
				height={height}
				className="absolute inset-0 h-full w-full"
			/>
		</div>
	);
}

/**
 * A finished picture. With `fresh`, the egg opens if it has not yet, and the
 * picture comes into focus once; otherwise it simply fades in.
 */
export function DevelopedImage(props: {
	src: string;
	alt: string;
	fresh: boolean;
	/**
	 * How developed the picture already looked while forming, 0 to 1, so the
	 * last stretch continues from there instead of starting over from noise.
	 */
	from?: number;
	/** The egg it comes out of, when it was seen being made. */
	hatch?: Hatch;
	seed?: number;
	/** Width over height, to hold the frame's shape before the image loads. */
	ratio: number;
	className?: string;
}) {
	const canvas = useRef<HTMLCanvasElement>(null);
	// Where the picture was when it finished forming, read once.
	// Behind a shell still closed, none of it was seen yet.
	const [from] = useState(() => {
		const closed =
			props.hatch &&
			hatchAt(props.hatch, performance.now()).phase !== "picture";
		return Math.min(props.from ?? 0, closed ? 0.3 : 1);
	});
	const [developing, setDeveloping] = useState(
		() => props.fresh && !reduceMotion(),
	);

	const { hatch, seed = 0 } = props;
	const [firstRatio] = useState(props.ratio);

	// Before the first paint, so the egg does not blink as it changes hands.
	useLayoutEffect(() => {
		const element = canvas.current;
		if (!developing || !element) return;
		// The frame's shape, whatever the picture's: nothing in it is squashed.
		[element.width, element.height] = canvasSize(firstRatio);
		let frame = 0;
		let stopped = false;
		let image: HTMLImageElement | null = null;
		let start: number | null = null;
		let last = 0;
		const draw = () => {
			const time = performance.now();
			frame = requestAnimationFrame(draw);
			const moment = hatch && shell ? hatchAt(hatch, time) : null;
			if (moment?.phase !== "open" && time - last < FRAME_MS) return;
			last = time;
			if (moment && hatch && shell && moment.phase !== "picture") {
				egg(element, {
					shell,
					progress:
						moment.phase === "open"
							? 1
							: hatch.known || moment.crack > 0
								? moment.crack
								: undefined,
					open: moment.phase === "open" ? moment.open : 0,
					time,
					seed,
					dim: hatch.dim,
					still: hatch.seenAt !== null,
				});
				return;
			}
			if (!image) return;
			start ??= time;
			const t = Math.min(1, (time - start) / DEVELOP_MS);
			// Fast at first, lingering as the last details come in.
			develop(element, image, from + (1 - from) * (1 - (1 - t) ** 3));
			if (t === 1) {
				cancelAnimationFrame(frame);
				setDeveloping(false);
			}
		};
		draw();
		loadImage(props.src)
			.then((loaded) => {
				if (stopped) return;
				image = loaded;
				last = 0;
				if (hatch) openHatch(hatch, performance.now());
				cancelAnimationFrame(frame);
				draw();
			})
			.catch(() => setDeveloping(false));
		return () => {
			stopped = true;
			cancelAnimationFrame(frame);
		};
	}, [developing, props.src, from, hatch, seed, firstRatio]);

	return (
		<span
			className="relative block"
			style={developing ? { aspectRatio: String(props.ratio) } : undefined}
		>
			<img
				src={props.src}
				alt={props.alt}
				loading="lazy"
				className={`${props.className ?? ""} ${
					developing
						? "opacity-0"
						: // A developed print is already on screen; only the others fade in.
							props.fresh
							? ""
							: "print-in"
				}`}
			/>
			{developing && (
				<canvas
					ref={canvas}
					className={`absolute inset-0 h-full w-full ${props.className ?? ""}`}
				/>
			)}
		</span>
	);
}
