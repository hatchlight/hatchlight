/**
 * Opens the built app in a browser and fails when a text leaves the button,
 * tab or badge it belongs to, or one of these leaves the card around it.
 * Translations are often longer than English, so every language is opened at
 * several widths. It also fails when something that can be clicked does not
 * look it: no hand over it, or no answer to the pointer.
 *
 *   bun run build && bun run check:layout
 *
 * It needs Google Chrome, or the path of a Chromium in CHROME_PATH.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { unseen, wrongAnswers, wrongCursors } from "./pointer-feedback.ts";

/** Every language the app has a catalog for. */
const LANGUAGES = (
	await readdir(join(import.meta.dir, "../apps/web/src/locales"))
)
	.filter((file) => file.endsWith(".json"))
	.map((file) => file.slice(0, -".json".length));
const WIDTHS = [390, 820, 1024, 1440];
/** Phones, one on its side, and small laptops in a browser's window. */
const SHORT = [
	[320, 568],
	[360, 640],
	[375, 667],
	[844, 390],
	[1024, 600],
	[1366, 650],
] as const;

// None left out, nor the whole list by a change of where the catalogs are.
const offered = [
	...(
		await Bun.file(join(import.meta.dir, "../apps/web/src/i18n.tsx")).text()
	).matchAll(/\bcode: "([^"]+)"/g),
].map((match) => match[1]);
if (
	offered.length === 0 ||
	offered.toSorted().join() !== LANGUAGES.toSorted().join()
)
	throw new Error(
		`The app offers ${offered.join(", ")}, but has catalogs for ${LANGUAGES.join(", ")}`,
	);

/** Windows open at once: more than a runner has room for would only be slow. */
const AT_ONCE = Math.min(4, Math.max(1, availableParallelism()));

/** Long enough for a slow runner, short enough not to hold one for hours. */
const DEADLINE_MS = 8 * 60_000;

const data = await mkdtemp(join(tmpdir(), "hatchlight-layout-"));
const server = Bun.spawn(
	[
		process.execPath,
		join(import.meta.dir, "../packages/cli/src/index.ts"),
		"--port",
		"0",
		"--data-dir",
		data,
		"--no-open",
	],
	{
		env: { ...process.env, HATCHLIGHT_FAKE: "1" },
		// Into a file: a pipe closed early would break the server's next line.
		stdout: Bun.file(join(data, "server.log")),
		stderr: "inherit",
	},
);

const deadline = setTimeout(async () => {
	console.error("The check took too long.");
	server.kill("SIGKILL");
	await rm(data, { recursive: true, force: true });
	process.exit(1);
}, DEADLINE_MS);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, async () => {
		server.kill();
		await rm(data, { recursive: true, force: true });
		process.exit(1);
	});
}

/** The address the server says it listens on. */
async function address(): Promise<string> {
	let said = "";
	for (let tries = 0; tries < 120 && server.exitCode === null; tries++) {
		said = await Bun.file(join(data, "server.log")).text();
		const found = said.match(/http:\/\/localhost:\d+\s/);
		if (found) return found[0].trim();
		await Bun.sleep(250);
	}
	throw new Error(`The server did not start: ${said}`);
}

/** Makes a picture with the fake provider, and waits for it. */
async function makePicture(base: string): Promise<string> {
	const models = (await (await fetch(`${base}/api/models`)).json()) as {
		id: string;
		media: string;
		providerId: string;
	}[];
	const model = models.find(
		(m) => m.providerId === "fake" && m.media === "image",
	);
	if (!model) throw new Error("The fake provider offers no image model");
	const made = await fetch(`${base}/api/turns`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: base },
		body: JSON.stringify({ prompt: "a red fox", modelIds: [model.id] }),
	});
	if (!made.ok) throw new Error(`No turn was made: ${await made.text()}`);
	const { session } = (await made.json()) as { session: { id: string } };
	for (let tries = 0; tries < 60; tries++) {
		const gallery = (await (
			await fetch(`${base}/api/gallery`)
		).json()) as unknown[];
		if (gallery.length > 0) return session.id;
		await Bun.sleep(500);
	}
	throw new Error("The fake provider made no picture");
}

/** What leaves its box on the page, in words. */
const spills = (page: Page): Promise<string[]> =>
	page.evaluate(() => {
		const found: string[] = [];
		const name = (element: Element) =>
			`"${(element.textContent ?? "").trim().slice(0, 60)}"`;
		for (const element of document.querySelectorAll(
			"button, [role=tab], [data-slot=button], [data-slot=badge]",
		)) {
			const box = element.getBoundingClientRect();
			if (box.width < 2 || box.height < 2 || element.closest(".sr-only"))
				continue;
			const card = element
				.closest(
					"[data-row], [data-slot=card], [role=dialog], [role=alertdialog]",
				)
				?.getBoundingClientRect();
			if (card && (box.right > card.right + 1 || box.left < card.left - 1))
				found.push(`${name(element)} leaves its card`);
			// Neighbours laid out in one row or grid never cover each other.
			const next = element.nextElementSibling;
			if (next?.matches("[data-slot=button], [data-slot=badge]")) {
				const other = next.getBoundingClientRect();
				if (
					getComputedStyle(element).position !== "absolute" &&
					getComputedStyle(next).position !== "absolute" &&
					other.width > 1 &&
					Math.min(box.right, other.right) - Math.max(box.left, other.left) >
						1 &&
					Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1
				)
					found.push(`${name(element)} covers ${name(next)}`);
			}
			// What is cut on purpose, with an ellipsis, spills nowhere.
			const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				const node = walker.currentNode;
				const parent = node.parentElement;
				if (!parent || parent.closest(".sr-only")) continue;
				if (getComputedStyle(parent).textOverflow === "ellipsis") continue;
				const range = document.createRange();
				range.selectNodeContents(node);
				const text = range.getBoundingClientRect();
				if (
					text.width > 1 &&
					(text.left < box.left - 1 ||
						text.right > box.right + 1 ||
						text.top < box.top - 1 ||
						text.bottom > box.bottom + 1)
				) {
					found.push(`${name(element)} spills out of itself`);
					break;
				}
			}
		}
		for (const element of document.querySelectorAll("main, main *")) {
			if (
				getComputedStyle(element).overflowY === "auto" &&
				element.clientHeight > 300 &&
				element.scrollWidth > element.clientWidth + 1
			)
				found.push("The page scrolls sideways");
		}
		return [...new Set(found)];
	});

const failures: string[] = [];
let checked = 0;
const pointed = { disabled: 0 };

/** Every screen in one language, at one width. */
async function checkScreens(
	browser: Browser,
	base: string,
	session: string,
	language: string,
	width: number,
	/** Also moves the mouse onto everything, with the computer in this theme. */
	hover?: "light" | "dark",
): Promise<void> {
	const context = await browser.newContext({
		viewport: { width, height: 900 },
		reducedMotion: "reduce",
		colorScheme: hover ?? "dark",
	});
	await context.addInitScript((code) => {
		localStorage.setItem("hatchlight.language", code);
		localStorage.setItem("hatchlight.welcomed", "1");
		// Two models: the composer then offers a format.
		localStorage.setItem("hatchlight.models", '["fake/alpha","fake/beta"]');
	}, language);
	// The longest badges, whatever the computer running this.
	await context.route("**/api/local-models", async (route) => {
		const response = await route.fetch();
		const view = await response.json();
		for (const model of view.models) {
			for (const variant of model.variants) variant.fit = "offload";
		}
		await route.fulfill({ response, json: view });
	});
	const page = await context.newPage();
	const check = async (screen: string) => {
		// Fonts change how wide a text is.
		await page.evaluate(() => document.fonts.ready.then(() => {}));
		await page.waitForTimeout(150);
		const shown = await page.evaluate(() => document.documentElement.lang);
		if (shown !== language)
			throw new Error(`${screen} is in ${shown}, not ${language}`);
		checked++;
		for (const spill of await spills(page)) {
			failures.push(`${screen}, ${language}, ${width} px: ${spill}`);
		}
		// What a pointer meets does not depend on the language.
		if (language !== "en") return;
		for (const wrong of await wrongCursors(page)) {
			failures.push(`${screen}, ${width} px: ${wrong}`);
		}
		if (!hover) return;
		for (const still of await wrongAnswers(page, pointed)) {
			failures.push(`${screen}, ${width} px, ${hover} computer: ${still}`);
		}
	};
	const open = async (hash: string, ready: string) => {
		await page.goto("about:blank");
		await page.goto(`${base}/${hash}`);
		await page.locator(ready).first().waitFor();
	};
	// Every row open, and what opens inside: they have texts too.
	const openRows = async () => {
		for (let depth = 0; depth < 2; depth++) {
			await page.evaluate(() => {
				for (const trigger of document.querySelectorAll<HTMLElement>(
					"[data-row] [data-slot=collapsible-trigger][aria-expanded=false]",
				))
					trigger.click();
			});
			await page.waitForTimeout(100);
		}
		const rows = page.locator("[data-row]");
		const closed = page.locator(
			"[data-row] [data-slot=collapsible-trigger][aria-expanded=false]",
		);
		if ((await rows.count()) === 0 || (await closed.count()) > 0)
			throw new Error("The rows did not open");
	};
	await open("#/models", "li[id^=model-]");
	await check("models");
	await openRows();
	await check("models, open");
	// A filter that is on can be turned off: it answers too.
	await page.locator("main fieldset [data-slot=toggle]").first().click();
	await check("models, filtered");
	for (const section of ["general", "helpers", "keys", "agents", "apps"]) {
		await open(`#/settings/${section}`, `[data-tour=settings-${section}] h2`);
		// The rows of every section are there, shown or not.
		await page
			.locator("li[id^=model-] [data-slot=collapsible-trigger]")
			.first()
			.waitFor({ state: "attached" });
		// Agents are asked of the computer: they come last.
		await page
			.locator("[data-tour=settings-agents] [data-row]")
			.nth(1)
			.waitFor({ state: "attached" });
		await openRows();
		await check(`settings, ${section}`);
	}
	await open("#/ranking", "main [data-slot=card]");
	await check("ranking");
	await open("#/library", "main [data-slot=button]");
	await check("library");
	await open(`#/s/${session}`, "main article img");
	await page.locator("main article img").first().click();
	await page.waitForTimeout(400);
	await check("session, picture chosen");
	// Below the column's width the picture is in a sheet: leave it.
	if (width < 1200) await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
	for (const part of ["models", "format", "more"]) {
		const chip = page.locator(`button[id$="-${part}"]`);
		await chip.click();
		await page
			.locator(`button[id$="-${part}"][aria-expanded=true]`)
			.waitFor({ state: "attached" });
		await page.waitForTimeout(400);
		await check(`session, ${part}`);
		// A sheet, or the panel above the prompt, closes the same way.
		await page.keyboard.press("Escape");
		await page
			.locator(`button[id$="-${part}"][aria-expanded=false]`)
			.waitFor({ state: "attached", timeout: 3000 })
			.catch(() => {
				failures.push(
					`session, ${part}, ${language}, ${width} px: Escape left it open`,
				);
			});
		await page.waitForTimeout(400);
	}
	await open("#/gallery", "main li img");
	await check("gallery");
	await page.locator("main li button:has(img)").first().click();
	await page.locator("[role=dialog], dialog[open]").first().waitFor();
	await check("lightbox");
	await context.unrouteAll({ behavior: "ignoreErrors" });
	await context.close();
}

/** On a tablet nothing hovers: every control is in sight without it. */
async function checkTouch(
	browser: Browser,
	base: string,
	session: string,
): Promise<void> {
	const context = await browser.newContext({
		viewport: { width: 1024, height: 768 },
		hasTouch: true,
		isMobile: true,
		reducedMotion: "reduce",
	});
	await context.addInitScript(() => {
		localStorage.setItem("hatchlight.language", "en");
		localStorage.setItem("hatchlight.welcomed", "1");
	});
	const page = await context.newPage();
	for (const [screen, hash, ready] of [
		["gallery", "#/gallery", "main li img"],
		["session", `#/s/${session}`, "main article img"],
		["models", "#/models", "li[id^=model-]"],
	] as const) {
		await page.goto("about:blank");
		await page.goto(`${base}/${hash}`);
		await page.locator(ready).first().waitFor();
		await page.waitForTimeout(300);
		checked++;
		for (const hidden of await unseen(page))
			failures.push(`${screen}, touch: ${hidden}`);
	}
	await context.close();
}

/**
 * On a short screen, what is attached and what is open must leave the prompt
 * whole, and be worth looking at.
 */
async function checkShort(
	browser: Browser,
	base: string,
	session: string,
	width: number,
	height: number,
): Promise<void> {
	const context = await browser.newContext({
		viewport: { width, height },
		reducedMotion: "reduce",
	});
	await context.addInitScript(() => {
		localStorage.setItem("hatchlight.language", "en");
		localStorage.setItem("hatchlight.welcomed", "1");
		localStorage.setItem("hatchlight.models", '["fake/alpha"]');
	});
	const page = await context.newPage();
	await page.goto(`${base}/#/s/${session}`);
	await page.locator("main article img").first().waitFor();
	await page.getByRole("button", { name: "Use as reference" }).click();
	await page
		.getByRole("button", { name: "Remove reference" })
		.first()
		.waitFor();
	const prompt = page.locator("[data-tour=composer-prompt] textarea");
	await prompt.fill("a fox in the snow, soft light, ".repeat(20));
	const reachable = () =>
		page.evaluate(() => {
			const button = document.querySelector("[data-tour=composer-generate]");
			const box = button?.getBoundingClientRect();
			if (!button || !box) return false;
			const x = box.left + box.width / 2;
			return [box.top + 2, box.bottom - 2].every((y) =>
				button.contains(document.elementFromPoint(x, y)),
			);
		});
	const where = `session, reference attached, ${width}x${height}`;
	checked++;
	if (!(await reachable())) failures.push(`${where}: Generate is out of reach`);
	// A refusal is in sight too, whatever was attached.
	await page.route("**/api/turns", (route) =>
		route.fulfill({
			status: 400,
			json: { error: "The server refused this prompt" },
		}),
	);
	await page.locator("[data-tour=composer-generate]").click();
	const alert = page.locator("main [role=alert]", { hasText: "refused" });
	await alert.waitFor({ timeout: 5000 });
	const told = await alert.evaluate((element) => {
		const box = element.getBoundingClientRect();
		return element.contains(
			document.elementFromPoint(
				box.left + 5,
				box.top + Math.min(box.height / 2, 10),
			),
		);
	});
	if (!told) failures.push(`${where}: the refusal is out of sight`);
	if (!(await reachable()))
		failures.push(`${where}: Generate is out of reach after a refusal`);
	await page.locator('button[id$="-more"]').click();
	await page.waitForTimeout(400);
	const panel = page
		.locator("[data-slot=sheet-content], section[id][tabindex='-1']")
		.last();
	const seen = await panel.evaluate((element) => {
		const box = element.getBoundingClientRect();
		// A sheet is held by the window, a panel by the region it scrolls in.
		const around =
			element.tagName === "SECTION" && element.parentElement
				? element.parentElement.getBoundingClientRect()
				: box;
		return (
			Math.min(box.bottom, around.bottom, innerHeight) -
			Math.max(box.top, around.top, 0)
		);
	});
	if (seen < 120) failures.push(`${where}: only ${seen} px of More show`);
	await page.keyboard.press("Escape");
	await context.close();
}

try {
	const base = await address();
	const session = await makePicture(base);
	const browser = await chromium.launch(
		process.env.CHROME_PATH
			? { executablePath: process.env.CHROME_PATH }
			: { channel: "chrome" },
	);
	try {
		const tasks = [
			// The longest first, so that none is left running alone.
			...(["light", "dark"] as const).map((theme) => ({
				name: `pointer, ${theme} computer`,
				run: () => checkScreens(browser, base, session, "en", 1440, theme),
			})),
			{
				name: "pointer, narrow window",
				run: () => checkScreens(browser, base, session, "en", 390, "dark"),
			},
			...LANGUAGES.flatMap((language) =>
				WIDTHS.map((width) => ({
					name: `${language}, ${width} px`,
					run: () => checkScreens(browser, base, session, language, width),
				})),
			),
			{ name: "touch", run: () => checkTouch(browser, base, session) },
			...SHORT.map(([width, height]) => ({
				name: `${width}x${height}`,
				run: () => checkShort(browser, base, session, width, height),
			})),
		];
		// Most of the time goes on waiting: several windows wait at once.
		const work = async () => {
			for (let task = tasks.shift(); task; task = tasks.shift()) {
				try {
					await task.run();
				} catch (error) {
					// The others go on: what they find is worth knowing too.
					console.error(`In ${task.name}:`, error);
					failures.push(`${task.name}: the check could not go on`);
				}
			}
		};
		await Promise.all(Array.from({ length: AT_ONCE }, work));
	} finally {
		await browser.close();
	}
} finally {
	server.kill();
	await Promise.race([server.exited, Bun.sleep(5000)]);
	server.kill("SIGKILL");
	clearTimeout(deadline);
	await rm(data, { recursive: true, force: true });
}

if (pointed.disabled === 0)
	failures.push("No disabled control was pointed at: nothing was proved");
if (failures.length > 0) {
	console.error(failures.sort().join("\n"));
	console.error(`\nProblems found: ${failures.length}.`);
	process.exit(1);
}
console.log(
	`${checked} screens checked: every text fits its box, and what can be clicked looks it.`,
);
