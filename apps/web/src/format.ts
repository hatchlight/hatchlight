import type { I18n } from "./i18n";

type Formatter = Pick<I18n, "t" | "number">;

export function duration(i18n: Formatter, ms: number): string {
	// Round first, then pick the unit, so 59.95 s reads "1m 0s", not "60.0s".
	const tenths = Math.round(Math.max(0, ms) / 100);
	if (tenths < 600) {
		return i18n.t("format.seconds", {
			seconds: i18n.number(tenths / 10, {
				minimumFractionDigits: 1,
				maximumFractionDigits: 1,
			}),
		});
	}
	const seconds = Math.round(Math.max(0, ms) / 1000);
	return i18n.t("format.minutesSeconds", {
		minutes: Math.floor(seconds / 60),
		seconds: seconds % 60,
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
	// Round to whole minutes first so 60 minutes carries over to the hour.
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return i18n.t("format.remaining.minutes", { minutes });
	return i18n.t("format.remaining.hours", {
		hours: Math.floor(minutes / 60),
		minutes: minutes % 60,
	});
}
