import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "./ui/collapsible";

/**
 * One line of a list that opens to show the rest. What cannot wait for a
 * click, such as a download under way, goes in `always`.
 */
export function Row({
	title,
	aside,
	always,
	alwaysAt = "start",
	defaultOpen = false,
	keepMounted = false,
	tour,
	heading: Heading = "h3",
	className,
	children,
}: {
	title: ReactNode;
	/** Said at the end of the line, or under the title when it is narrow. */
	aside?: ReactNode;
	always?: ReactNode;
	/** Where that goes once open: near the buttons that bring it about. */
	alwaysAt?: "start" | "end";
	defaultOpen?: boolean;
	/** Keeps what is inside while closed, such as a form half filled in. */
	keepMounted?: boolean;
	tour?: string;
	heading?: "h2" | "h3" | "h4";
	className?: string;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(defaultOpen);
	// What opens it may come later, such as a link followed to it.
	const [asked, setAsked] = useState(defaultOpen);
	if (asked !== defaultOpen) {
		setAsked(defaultOpen);
		if (defaultOpen) setOpen(true);
	}
	const pinned = always && (
		<div className="flex flex-col gap-2 pr-2 pb-3 pl-8.5 empty:hidden">
			{always}
		</div>
	);
	return (
		<Collapsible
			open={open}
			onOpenChange={setOpen}
			data-row=""
			data-tour={tour}
			className={cn("min-w-0 border-b border-line", className)}
		>
			<Heading className="flex">
				<CollapsibleTrigger className="group flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-2.5 text-left outline-none hover:bg-panel-2 focus-visible:ring-3 focus-visible:ring-ring/50">
					<ChevronRightIcon
						aria-hidden="true"
						className="size-4 shrink-0 text-dim transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none"
					/>
					<span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 gap-y-0.5">
						<span className="min-w-0 flex-1 basis-48 text-sm wrap-break-word">
							{title}
						</span>
						{aside && (
							<span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 text-[13px] text-dim">
								{aside}
							</span>
						)}
					</span>
				</CollapsibleTrigger>
			</Heading>
			{alwaysAt === "start" && pinned}
			<CollapsibleContent keepMounted={keepMounted}>
				<div className="flex min-w-0 flex-col gap-4 pt-1 pr-2 pb-5 pl-2 sm:pl-8.5">
					{children}
				</div>
			</CollapsibleContent>
			{alwaysAt === "end" && pinned}
		</Collapsible>
	);
}

/** One thing to set: what it is, with its control at the end of the line. */
export function Setting({
	label,
	htmlFor,
	hint,
	children,
}: {
	label: ReactNode;
	/** The control this names, when it is not a button of its own name. */
	htmlFor?: string;
	hint?: ReactNode;
	children?: ReactNode;
}) {
	const Name = htmlFor ? "label" : "span";
	return (
		<div
			data-slot="setting"
			className="flex min-h-14 min-w-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-line px-2 py-2.5"
		>
			<div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
				<Name htmlFor={htmlFor} className="text-sm wrap-break-word">
					{label}
				</Name>
				{hint && (
					<div className="text-[13px] leading-relaxed text-dim">{hint}</div>
				)}
			</div>
			{children}
		</div>
	);
}
