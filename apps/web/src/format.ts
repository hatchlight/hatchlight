import type { I18n } from "./i18n";

type Formatter = Pick<I18n, "t" | "number">;

export function duration(i18n: Formatter, ms: number): string {
	// Round to tenths of a second first, so a value like 59.95 s carries
	// over to the next minute instead of printing "60.0s".
	const deciseconds = Math.round(Math.max(0, ms) / 100);
	if (deciseconds < 600) {
		return i18n.t("format.seconds", {
			seconds: i18n.number(deciseconds / 10, {
				minimumFractionDigits: 1,
				maximumFractionDigits: 1,
			}),
		});
	}
	let minutes = Math.floor(deciseconds / 600);
	let seconds = Math.round((deciseconds % 600) / 10);
	if (seconds === 60) {
		minutes += 1;
		seconds = 0;
	}
	return i18n.t("format.minutesSeconds", {
		minutes,
		seconds,
	});
}

export function usd(i18n: Formatter, value: number): string {
	const digits = value < 0.1 ? 3 : 2;
	return i18n.number(value, {
		style: "currency",
		currency: "USD",
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
	});
}

/** A rough time left, for long downloads. */
export function remaining(i18n: Formatter, seconds: number): string {
	if (seconds < 60) return i18n.t("format.remaining.underMinute");
	// Round once to whole minutes, then pick the unit, so a value like
	// 3570 s becomes "1 h 0 min left" instead of "60 min left".
	const totalMinutes = Math.round(seconds / 60);
	if (totalMinutes < 60) {
		return i18n.t("format.remaining.minutes", {
			minutes: totalMinutes,
		});
	}
	return i18n.t("format.remaining.hours", {
		hours: Math.floor(totalMinutes / 60),
		minutes: totalMinutes % 60,
	});
}
