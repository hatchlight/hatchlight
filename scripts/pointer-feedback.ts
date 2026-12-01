/**
 * What a page owes someone using a mouse: the hand over whatever can be
 * clicked, the arrow or the "not allowed" sign over whatever cannot be now,
 * and an answer when the pointer arrives. Used by check-layout.ts.
 */
import type { Page } from "playwright-core";

/** Everything that acts when clicked. Fields for text are not among it. */
const CLICKABLE = [
	"a[href]",
	"button",
	"summary",
	"select",
	"input:is([type=checkbox], [type=radio], [type=file], [type=submit])",
	"[role=button]",
	"[role=tab]",
	"[role=switch]",
	"[role=checkbox]",
	"[role=radio]",
	"[role=option]",
	"[role^=menuitem]",
	"[data-slot=slider-control]",
	"label:has([data-slot=checkbox], [data-slot=switch], [data-slot=radio-group-item])",
	"[data-slot=setting]:has([role=switch]) label[for]",
].join(", ");

/** Cursors that say what a click or a drag does there. */
const TELLING =
	/^(pointer|zoom-in|zoom-out|move|grab|grabbing|none|.+-resize)$/;

/** The clickable things in sight whose cursor says the wrong thing, in words. */
export const wrongCursors = (page: Page): Promise<string[]> =>
	page.evaluate(
		([clickable, telling]) => {
			const found = new Set<string>();
			for (const element of document.querySelectorAll(clickable)) {
				const box = element.getBoundingClientRect();
				if (box.width < 4 || box.height < 4) continue;
				if (element.closest(".sr-only, [aria-hidden=true], [inert]")) continue;
				const style = getComputedStyle(element);
				const off =
					element.matches(":disabled, [aria-disabled=true], [data-disabled]") ||
					element.matches("label:has([data-disabled])") ||
					element.matches(
						"[data-slot=setting]:has([role=switch][data-disabled]) label",
					) ||
					style.pointerEvents === "none";
				const name = `${element.tagName.toLowerCase()} "${(
					element.getAttribute("aria-label") ??
					element.textContent ??
					""
				)
					.trim()
					.slice(0, 50)}"`;
				if (off && style.cursor === "pointer" && style.pointerEvents !== "none")
					found.add(`${name} is disabled, and has the hand`);
				else if (!off && !new RegExp(telling).test(style.cursor))
					found.add(`${name} can be clicked, and has cursor ${style.cursor}`);
			}
			return [...found];
		},
		[CLICKABLE, TELLING.source] as const,
	);

/**
 * Moves the mouse onto each clickable thing. What can be used must look
 * different with the pointer over it, unless it is already chosen; what cannot
 * must look the same.
 */
export async function wrongAnswers(
	page: Page,
	/** How many disabled things were pointed at: none means nothing was proved. */
	count: { disabled: number },
): Promise<string[]> {
	const found = new Set<string>();
	/** How it looks: itself, what it holds, and the card or switch it acts on. */
	const look = (element: Element) => {
		const root =
			element.closest("label")?.closest("[data-slot=setting]") ??
			(getComputedStyle(element).position === "absolute"
				? element.closest(".glow-card")
				: null) ??
			element;
		return [root, ...root.querySelectorAll("*")]
			.flatMap((one) =>
				[undefined, "::before", "::after"].map((part) => {
					const s = getComputedStyle(one, part);
					return [
						s.color,
						s.backgroundColor,
						s.borderTopColor,
						s.boxShadow,
						s.opacity,
						s.transform,
						s.translate,
						s.scale,
						s.rotate,
						s.outline,
						s.backgroundImage,
						s.borderRightColor,
						s.borderBottomColor,
						s.borderLeftColor,
						s.fill,
						s.stroke,
						s.filter,
						s.textDecorationLine,
						s.textDecorationColor,
					].join();
				}),
			)
			.join(";");
	};
	type Found = Awaited<ReturnType<typeof page.$$>>[number];
	const judge = async (element: Found): Promise<string[]> => {
		// A rerender may take one away while others are looked at.
		const kind = await element.evaluate((one) => {
			if (!one.isConnected) return "gone";
			// Chosen among others, or open: it may stay as it is.
			if (
				one.matches(
					"[aria-current]:not([aria-current=false]), [data-active], [aria-selected=true], [aria-expanded=true], [data-slot=toggle-group-item][aria-pressed=true], .skip",
				) ||
				one.closest(".sr-only, [aria-hidden=true], [inert]")
			)
				return "skip";
			// The label of something disabled is disabled with it.
			const off =
				one.matches(
					":disabled, [aria-disabled=true], [data-disabled], label:has([data-disabled])",
				) ||
				one.matches(
					"[data-slot=setting]:has([role=switch][data-disabled]) label",
				);
			return off ? "off" : "on";
		});
		if (kind === "gone" || kind === "skip") return [];
		const found: string[] = [];
		await element.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => {});
		await page.mouse.move(0, 0);
		// Only once it is still: what fades after the last one is no answer.
		const settle = async () => {
			let last = await element.evaluate(look);
			let same = 0;
			for (let tries = 0; same < 3 && tries < 30; tries++) {
				await page.waitForTimeout(40);
				const now = await element.evaluate(look);
				same = now === last ? same + 1 : 0;
				last = now;
			}
			return same < 3 ? null : last;
		};
		const before = await settle();
		const at = await element.evaluate((one) => {
			// A text broken over lines has an empty middle: use its first line.
			const box = one.getClientRects()[0];
			if (!box || box.width < 4) return null;
			for (const part of [0.5, 0.15, 0.85]) {
				const x = box.left + box.width * part;
				const y = box.top + box.height / 2;
				// What lets the pointer through is pointed at all the same.
				if (
					getComputedStyle(one).pointerEvents === "none" ||
					one.contains(document.elementFromPoint(x, y))
				)
					return { x, y };
			}
			return null;
		});
		const name = await element.evaluate(
			(one) =>
				`${one.tagName.toLowerCase()}[${one.getAttribute("data-slot") ?? ""}] "${(
					one.getAttribute("aria-label") ??
					one.textContent ??
					""
				)
					.trim()
					.slice(0, 50)}"`,
		);
		if (before === null) {
			found.push(`${name} never stays still: its answer cannot be told`);
			return found;
		}
		if (!at) {
			found.push(`${name} cannot be pointed at: something covers it`);
			return found;
		}
		await page.mouse.move(at.x, at.y);
		if (kind === "off") count.disabled++;
		// The cursor of what is really under the pointer, which may be a child.
		const cursor = await page.evaluate(({ x, y }) => {
			const under = document.elementFromPoint(x, y);
			return under ? getComputedStyle(under).cursor : "auto";
		}, at);
		if (kind === "off" && !/^(default|not-allowed)$/.test(cursor))
			found.push(`${name} is disabled, and shows cursor ${cursor}`);
		if (kind === "on" && !TELLING.test(cursor))
			found.push(`${name} can be clicked, and shows cursor ${cursor}`);
		let answered = false;
		const tries = kind === "on" ? 15 : 8;
		for (let one = 0; one < tries && !answered; one++) {
			await page.waitForTimeout(40);
			answered = (await element.evaluate(look)) !== before;
		}
		if (!(await element.evaluate((one) => one.isConnected))) {
			return found;
		}
		if (answered === (kind === "on")) return found;
		found.push(
			kind === "on"
				? `${name} does not answer the pointer`
				: `${name} is disabled, and answers the pointer`,
		);
		return found;
	};
	for (const element of await page
		.locator(`:is(${CLICKABLE}):visible`)
		.elementHandles()) {
		if ((await judge(element)).length === 0) continue;
		// A rerender, a toast or a spinner may have been in the way: what is
		// really wrong is still wrong a moment later.
		await page.waitForTimeout(400);
		for (const wrong of await judge(element)) found.add(wrong);
	}
	await page.mouse.move(0, 0);
	return [...found];
}

/** What is there but cannot be seen, on a screen without a pointer. */
export const unseen = (page: Page): Promise<string[]> =>
	page.evaluate((clickable) => {
		const found = new Set<string>();
		for (const element of document.querySelectorAll(clickable)) {
			const box = element.getBoundingClientRect();
			if (box.width < 4 || box.height < 4) continue;
			if (element.closest(".sr-only, [aria-hidden=true], [inert], .skip"))
				continue;
			let opacity = 1;
			for (let one: Element | null = element; one; one = one.parentElement)
				opacity *= Number(getComputedStyle(one).opacity);
			if (opacity < 0.1 || getComputedStyle(element).visibility === "hidden")
				found.add(
					`"${element.getAttribute("aria-label") ?? element.textContent}" shows only on hover`,
				);
		}
		return [...found];
	}, CLICKABLE);
