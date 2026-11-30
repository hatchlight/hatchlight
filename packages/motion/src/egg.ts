/**
 * The egg of the logo, cracking as a picture is made and opening once there
 * is one to show. The crack becomes the dark band of the logo.
 */

/** The logo's paths, in its own 376 by 448 box. */
const EGG =
	"M375.295 259.96C375.295 363.466 291.387 447.373 187.882 447.373C84.3765 447.373 0.46875 363.466 0.46875 259.96C0.46875 156.455 84.3765 0 187.882 0C291.387 0 375.295 156.455 375.295 259.96Z";
const BAND =
	"M204.275 198.725C196.591 182.578 186.563 128.298 186.563 128.298C186.387 127.229 184.85 127.229 184.674 128.298C184.674 128.298 178.573 169.797 170.9 188.735C163.227 207.674 159.099 224.271 142.831 224.271C129.673 224.271 122.035 207.635 114.763 188.735C107.491 169.836 100.989 128.298 100.989 128.298C100.813 127.229 99.2762 127.229 99.1002 128.298C99.1002 128.298 89.5931 179.757 82.2978 198.725C75.0025 217.693 60.7262 233.592 40.9437 236.851L-47.6016 251.918L40.9437 266.288C60.7262 269.546 72.4989 285.658 79.4896 304.834C86.4804 324.009 99.1002 378.732 99.1002 378.732C99.2762 379.8 100.813 379.8 100.989 378.732C100.989 378.732 107.977 337.822 114.763 315.36C121.549 292.899 128.956 279.825 142.831 279.825C156.707 279.825 162.329 289.981 170.9 315.36C179.471 340.74 184.674 378.732 184.674 378.732C184.85 379.8 186.387 379.8 186.563 378.732C186.563 378.732 202.329 314.671 208.263 298.719C214.196 282.766 226.248 270.276 247.291 268.171L485.658 254.832L517.955 250.722L485.658 247.5L247.291 234.967C226.248 232.862 211.959 214.872 204.275 198.725Z";
const EYES = [
	"M100.501 242.719C99.6267 244.274 99.1272 246.069 99.1272 247.981C99.1272 253.92 103.942 258.735 109.881 258.735C115.82 258.735 120.635 253.92 120.635 247.981C120.635 246.069 120.135 244.274 119.261 242.719H137.109C137.109 249.819 134.765 257.375 128.414 262.396C122.063 267.416 112.227 269.489 103.246 269.489C94.2647 269.489 85.6765 267.43 79.3009 261.648C75.3316 258.049 69.3828 248.21 69.3828 242.719H100.501Z",
	"M185.156 242.719C186.031 244.274 186.53 246.069 186.53 247.981C186.53 253.92 181.715 258.735 175.776 258.735C169.837 258.735 165.022 253.92 165.022 247.981C165.022 246.069 165.522 244.274 166.397 242.719H148.549C148.549 249.819 150.893 257.375 157.243 262.396C163.594 267.416 173.431 269.489 182.412 269.489C191.392 269.489 199.981 267.43 206.356 261.648C210.326 258.049 216.274 248.21 216.274 242.719H185.156Z",
];
const DARK = "#141414";
const CRACK: [number, number][] = [
	[-30, 252],
	[26, 243],
	[52, 262],
	[84, 232],
	[104, 268],
	[132, 238],
	[158, 266],
	[186, 230],
	[212, 264],
	[244, 240],
	[276, 259],
	[310, 243],
	[342, 256],
	[406, 250],
];
/** Splinters off the crack: the point they leave from, and their reach. */
const SPLINTERS: [number, number, number][] = [
	[2, 14, 30],
	[3, -12, -34],
	[5, 16, -30],
	[6, 14, 36],
	[8, 18, 30],
	[9, 12, -34],
	[11, 16, -26],
];

const clamp = (value: number) => Math.min(1, Math.max(0, value));
/** How far `value` is from `a` to `b`, 0 to 1. */
const part = (value: number, a: number, b: number) =>
	clamp((value - a) / (b - a));
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** One side of the shell, split along the crack. */
function half(top: boolean): Path2D {
	const path = new Path2D();
	const edge = top ? -60 : 520;
	path.moveTo(-60, edge);
	for (const [x, y] of CRACK) path.lineTo(x, y);
	path.lineTo(440, edge);
	path.closePath();
	return path;
}

function makePaths() {
	return {
		egg: new Path2D(EGG),
		band: new Path2D(BAND),
		eyes: EYES.map((eye) => new Path2D(eye)),
		top: half(true),
		bottom: half(false),
	};
}
// Made on the first drawing: there is no Path2D outside a browser.
let made: ReturnType<typeof makePaths> | null = null;
function paths() {
	made ??= makePaths();
	return made;
}

/** The light inside, on the dark behind the egg. */
function light(
	ctx: CanvasRenderingContext2D,
	width: number,
	height: number,
	alpha: number,
): void {
	const [x, y] = [width / 2, height / 2];
	const radius = Math.max(width, height) * 0.62;
	const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
	glow.addColorStop(0, `rgba(251, 255, 228, ${alpha})`);
	glow.addColorStop(0.35, `rgba(254, 189, 142, ${alpha * 0.42})`);
	glow.addColorStop(0.68, `rgba(182, 208, 247, ${alpha * 0.16})`);
	glow.addColorStop(1, "rgba(226, 193, 249, 0)");
	ctx.fillStyle = glow;
	ctx.fillRect(0, 0, width, height);
}

/**
 * The crack, dark from the start: it snaps ahead a segment at a time, thin at
 * the tip and thicker behind. `merge` folds it into the band.
 */
function fissure(grow: number, merge: number): Path2D {
	const last = CRACK.length - 1;
	const raw = grow * last;
	const segment = Math.floor(raw);
	const snap = 1 - (1 - Math.min(1, (raw - segment) / 0.45)) ** 4;
	const reach = Math.min(last, segment + snap);
	const points: [number, number][] = [];
	for (let i = 0; i <= Math.ceil(reach); i++) {
		let [x, y] = CRACK[i] as [number, number];
		if (i > reach) {
			const [fromX, fromY] = CRACK[i - 1] as [number, number];
			const k = reach - i + 1;
			x = fromX + (x - fromX) * k;
			y = fromY + (y - fromY) * k;
		}
		points.push([x, 251 + (y - 251) * (1 - merge)]);
	}
	const size = (3 + 8 * grow) * (1 - merge * 0.75);
	const thickness = (i: number) =>
		i >= reach ? 0 : size * Math.min(1, (reach - i) / 3 + 0.15);
	const path = new Path2D();
	points.forEach(([x, y], i) => {
		if (i === 0) path.moveTo(x, y - thickness(i));
		else path.lineTo(x, y - thickness(i));
	});
	for (const [i, [x, y]] of [...points.entries()].reverse()) {
		path.lineTo(x, y + thickness(i));
	}
	path.closePath();
	for (const [i, dx, dy] of SPLINTERS) {
		const k = easeOut(part(reach, i + 0.3, i + 1.6)) * (1 - merge);
		const point = points[i];
		if (k <= 0 || !point) continue;
		const [x, y] = point;
		const splinter = new Path2D();
		splinter.moveTo(x - 5, y);
		splinter.lineTo(x + dx * k, y + dy * k);
		splinter.lineTo(x + 5, y);
		splinter.closePath();
		path.addPath(splinter);
	}
	return path;
}

export interface EggLook {
	/** The holographic texture of the shell. */
	shell: CanvasImageSource;
	/** How far the crack is, 0 to 1; nothing when the model does not say. */
	progress: number | undefined;
	/** The shell leaving, 0 to 1. */
	open?: number;
	/** In milliseconds, for the rocking. */
	time?: number;
	/** Keeps eggs side by side from moving together. */
	seed?: number;
	/** How dark the shell is, 0 to 1. */
	dim?: number;
	/** Neither rocks nor blinks. */
	still?: boolean;
}

export function egg(canvas: HTMLCanvasElement, look: EggLook): void {
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	const { shell, time = 0, seed = 0, dim = 0, still = false } = look;
	const { egg: outline, band, eyes, top, bottom } = paths();
	const { width, height } = canvas;
	const p = clamp(look.progress ?? 0);
	const opening = clamp(look.open ?? 0);
	const apart = easeOut(opening);
	ctx.fillStyle = "#0d0d10";
	ctx.fillRect(0, 0, width, height);
	light(
		ctx,
		width,
		height,
		(0.1 + 0.26 * part(p, 0.1, 1)) * (1 - dim) +
			Math.sin(opening * Math.PI) * 0.6,
	);

	const seconds = time / 1000 + seed * 1.7;
	let tilt = 0;
	let hop = 0;
	if (!still && opening === 0) {
		// It rocks now and then, harder and more often as the crack grows.
		const unknown = look.progress == null;
		const beat = unknown ? 3.1 : 2.6 - p * 1.5;
		const k = (seconds % beat) / 0.55;
		if (k < 1) {
			const strength = unknown ? 0.045 : 0.035 + 0.06 * p;
			tilt = Math.sin(k * Math.PI * 4) * (1 - k) * strength;
		}
		if (unknown) hop = Math.sin(seconds * 1.6) * 3;
	}
	const scale = Math.min((height * 0.5) / 448, (width * 0.6) / 376);
	ctx.save();
	ctx.translate(width / 2, height / 2 + hop);
	ctx.scale(scale, scale);
	// Rocking on its base.
	ctx.translate(0, 200);
	ctx.rotate(tilt);
	ctx.translate(-188, -424);
	ctx.globalAlpha = 1 - part(opening, 0.45, 1);
	const wide = easeOut(part(p, 0.55, 0.95));
	for (const upper of [true, false]) {
		ctx.save();
		ctx.translate(188, 224 + (upper ? -1 : 1) * apart * 210);
		ctx.rotate(upper ? -apart * 0.42 : apart * 0.1);
		ctx.translate(-188, -224);
		if (opening > 0) ctx.clip(upper ? top : bottom);
		ctx.clip(outline);
		ctx.drawImage(shell, -1, 0, 393, 448);
		if (dim > 0) {
			ctx.fillStyle = `rgba(13, 13, 16, ${dim})`;
			ctx.fillRect(-5, -5, 390, 460);
		}
		if (wide > 0) {
			ctx.translate(0, 251);
			ctx.scale(1, wide);
			ctx.translate(0, -251);
			ctx.fillStyle = DARK;
			ctx.fill(band);
		}
		ctx.restore();
		// Still in one piece: drawn once.
		if (opening === 0) break;
	}
	if (opening === 0 && p > 0.02) {
		ctx.save();
		ctx.clip(outline);
		ctx.fillStyle = DARK;
		ctx.fill(fissure(part(p, 0.02, 0.6), wide));
		ctx.restore();
	}
	// Someone peeks from inside.
	if (opening === 0 && p > 0.72) {
		const shown = part(p, 0.72, 0.84);
		const blink = !still && seconds % 2.7 < 0.13 ? 0.08 : 1;
		ctx.save();
		ctx.globalAlpha = shown;
		ctx.translate(0, 256);
		ctx.scale(1, shown * blink);
		ctx.translate(0, -256);
		const color = ctx.createLinearGradient(69, 0, 217, 0);
		color.addColorStop(0, "#b6d0f7");
		color.addColorStop(1, "#febd8e");
		ctx.fillStyle = color;
		for (const eye of eyes) ctx.fill(eye);
		ctx.restore();
	}
	ctx.restore();
}
