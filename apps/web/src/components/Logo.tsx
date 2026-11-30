import { cn } from "@/lib/utils";

type MarkProps = {
	className?: string;
	/** Read out by screen readers; leave empty when text next to it says the name. */
	label?: string;
};

/** Hatchlight's textured mark. */
export function Mark({ className, label }: MarkProps) {
	return (
		<img
			src="/logo-symbol.svg"
			alt={label ?? ""}
			aria-hidden={label ? undefined : true}
			className={cn("h-7 w-auto shrink-0", className)}
		/>
	);
}

/** The horizontal Hatchlight logo. */
export function Logo({ className }: { className?: string }) {
	return (
		<img
			src="/logo-horizontal-dark.svg"
			alt="Hatchlight"
			className={cn("h-10 w-auto shrink-0", className)}
		/>
	);
}
