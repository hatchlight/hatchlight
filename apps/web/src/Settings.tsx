import { byHand, commandLine, policyArgs } from "@hatchlight/core/agents";
import {
	type ApiTokenView,
	type Settings as Choices,
	chooseLocalModel,
	type ImproveWith,
	type LocalModelsView,
	type LocalModelTask,
	type ProviderStatus,
	TOKEN_EXPIRY_DAYS,
	type TokenExpiryDays,
	type TokenScope,
	type TranslateWith,
} from "@hatchlight/core/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { Row, Setting } from "@/components/row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { AccountSettings, UsersSettings, useAccount, useCan } from "./Accounts";
import { type PolicyChange, policyChoice, snippets } from "./agents";
import {
	type AgentPolicy,
	type AgentStatus,
	ApiError,
	api,
	useServerMode,
} from "./api";
import { useTour } from "./GuidedTour";
import { type I18n, useI18n } from "./i18n";
import { ModelRow, PageHeader } from "./Models";
import { href, type SettingsSection } from "./route";
import { ConfirmButton } from "./Training";
import { scopeText, TokenFacts, TokenState } from "./tokens";

/** A panel inside a section: one provider, one model, one agent. */
const PANEL = "rounded-xl border border-line bg-bg/60 p-4";

/** One part of the settings, with what it is for and what can be set. */
function Section({
	id,
	current,
	title,
	intro,
	children,
}: {
	id: SettingsSection;
	current: SettingsSection;
	title: string;
	intro?: string;
	children: ReactNode;
}) {
	return (
		// Kept while another is shown: a token or a link made in it is seen once.
		<section
			hidden={id !== current}
			aria-label={title}
			data-tour={`settings-${id}`}
			className={id === current ? "flex min-w-0 flex-col gap-4" : undefined}
		>
			<div className="flex flex-col gap-1 px-2">
				<h2 className="font-display text-xl font-bold tracking-tight">
					{title}
				</h2>
				{intro && (
					<p className="max-w-2xl text-sm leading-relaxed text-dim">{intro}</p>
				)}
			</div>
			{children}
		</section>
	);
}

/** A group within a section. */
function Group({
	tour,
	title,
	intro,
	children,
}: {
	tour?: string;
	title: string;
	intro?: string;
	children: ReactNode;
}) {
	return (
		<div data-tour={tour} className="flex min-w-0 flex-col pt-2">
			<div className="flex flex-col gap-1 px-2 pb-1">
				<h3 className="text-sm font-medium text-soft">{title}</h3>
				{intro && (
					<p className="max-w-2xl text-[13px] leading-relaxed text-dim">
						{intro}
					</p>
				)}
			</div>
			{children}
		</div>
	);
}

/**
 * Whose keys a row shows and sets: a personal install's, a person's own
 * on a server, or the server's.
 */
type KeyScope = "install" | "personal" | "server";

function ProviderRow({
	provider,
	editable,
	scope = "install",
}: {
	provider: ProviderStatus;
	/** Only a server's owners set its keys. */
	editable: boolean;
	scope?: KeyScope;
}) {
	const can = useCan();
	const { t, explain } = useI18n();
	const client = useQueryClient();
	const [key, setKey] = useState("");
	const done = () => {
		setKey("");
		void client.invalidateQueries({ queryKey: ["assistant-brain"] });
		return client.invalidateQueries({ queryKey: ["providers"] });
	};
	const save = useMutation({
		mutationFn: () =>
			scope === "personal"
				? api.setOwnKey(provider.id, key)
				: api.setKey(provider.id, key),
		onSuccess: done,
	});
	const remove = useMutation({
		mutationFn: () =>
			scope === "personal"
				? api.deleteOwnKey(provider.id)
				: api.deleteKey(provider.id),
		onSuccess: done,
	});
	const hasKey =
		scope === "personal"
			? (provider.keys?.personal ?? false)
			: scope === "server"
				? (provider.keys?.server ?? false)
				: provider.hasKey;
	const error = save.error ?? remove.error;

	// The server's keys are no use to someone who may not spend.
	const state = (
		<span
			className={
				hasKey && (scope !== "server" || can.paid)
					? "text-[13px] text-good"
					: "text-[13px] text-dim"
			}
		>
			{scope === "server" && !can.paid
				? t("settings.notForYou")
				: hasKey
					? t("settings.keyConfigured")
					: provider.requiresKey
						? t("settings.noKey")
						: t("settings.noKeyNeeded")}
		</span>
	);
	if (!provider.requiresKey || !editable) {
		return (
			<li>
				<Setting label={provider.name}>{state}</Setting>
			</li>
		);
	}
	return (
		<li>
			<Row
				keepMounted
				alwaysAt="end"
				title={provider.name}
				aside={state}
				always={
					error && (
						<p className="text-sm text-danger" role="alert">
							{explain(error)}
						</p>
					)
				}
			>
				<form
					className="flex flex-wrap gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						save.mutate();
					}}
				>
					<Input
						type="password"
						value={key}
						onChange={(event) => setKey(event.target.value)}
						placeholder={
							hasKey ? t("settings.replaceKey") : t("settings.pasteKey")
						}
						aria-label={t("settings.keyLabel", { provider: provider.name })}
						autoComplete="off"
						className="h-10 min-w-40 flex-1 font-mono"
					/>
					<Button type="submit" disabled={!key.trim() || save.isPending}>
						{t("settings.save")}
					</Button>
					{hasKey && (
						<Button
							variant="outline"
							onClick={() => remove.mutate()}
							disabled={remove.isPending}
							className="text-dim hover:text-danger"
						>
							{t("settings.remove")}
						</Button>
					)}
				</form>
			</Row>
		</li>
	);
}

/** One choice among a few, some of which may need something first. */
function Choice<T extends string>({
	label,
	value,
	options,
	disabled,
	ready,
	onChoose,
}: {
	label: string;
	value: T;
	options: { value: T; label: string; usable: boolean }[];
	disabled: boolean;
	/** Whether what each option needs is known yet. */
	ready: boolean;
	onChoose(value: T): void;
}) {
	const { t } = useI18n();
	const id = useId();
	const can = useCan();
	const missing = (option: { value: T; usable: boolean }) =>
		option.usable
			? null
			: option.value !== "local"
				? t("settings.translateNoKey")
				: can.admin
					? t("settings.translateLocalMissing")
					: t("settings.translateLocalAskAdmin");
	const items = options.map((option) => ({
		value: option.value,
		label: option.label,
	}));
	const chosen = options.find((option) => option.value === value);
	// The chosen one may need something too: it is said without opening.
	const needs = chosen && ready ? missing(chosen) : null;
	return (
		<Setting
			label={label}
			htmlFor={id}
			hint={
				needs && (
					<span id={`${id}-needs`} className="text-warn">
						{needs.replace(/^·\s*/, "")}
					</span>
				)
			}
		>
			<Select
				items={items}
				value={value}
				// Not disabled while saving: that would drop the keyboard's place.
				readOnly={disabled}
				onValueChange={(next: T | null) => {
					const option = options.find((o) => o.value === next);
					if (option) onChoose(option.value);
				}}
			>
				<SelectTrigger
					id={id}
					aria-describedby={needs ? `${id}-needs` : undefined}
					className="min-w-0 max-w-full flex-1 basis-64 text-left whitespace-normal data-[size=default]:h-auto data-[size=default]:min-h-10 *:data-[slot=select-value]:line-clamp-none"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{options.map((option) => (
						<SelectItem
							key={option.value}
							value={option.value}
							disabled={!option.usable}
							className="*:first:shrink *:first:whitespace-normal"
						>
							{option.label} {missing(option)}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</Setting>
	);
}

/**
 * The small language model that puts prompts into English for the models
 * that read only English: installed here, like any local model.
 */
function Translation() {
	const { t, explain } = useI18n();
	const view = useQuery({
		queryKey: ["local-models"],
		queryFn: api.localModels,
	});
	const writers =
		view.data?.models.filter((m) => m.tasks.includes("prompt-translation")) ??
		[];
	const client = useQueryClient();
	const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
	const providers = useQuery({
		queryKey: ["providers"],
		queryFn: api.providers,
	});
	const choose = useMutation({
		mutationFn: (change: Partial<Choices>) => api.saveSettings(change),
		onSuccess: (saved) => {
			client.setQueryData(["settings"], saved);
			void client.invalidateQueries({ queryKey: ["assistant-brain"] });
		},
	});
	const failed = view.error ?? settings.error ?? providers.error;
	if (writers.length === 0) {
		return failed ? (
			<p className="px-2 text-sm text-danger" role="alert">
				{explain(failed)}
			</p>
		) : null;
	}
	const chosen = settings.data?.translateWith ?? "local";
	const hasKey = (provider: string) =>
		providers.data?.some((p) => p.id === provider && p.hasKey) ?? false;
	const local = {
		value: "local",
		label: t("settings.translateLocal"),
		usable: writers.some((m) => m.ready),
	} as const;
	const clouds = (["openai", "google", "openrouter"] as const).map((value) => ({
		value,
		label: t("settings.translateCloud", {
			provider: providers.data?.find((p) => p.id === value)?.name ?? value,
		}),
		usable: hasKey(value),
	}));
	const options: { value: TranslateWith; label: string; usable: boolean }[] = [
		local,
		...clouds,
		{ value: "off", label: t("settings.translateOff"), usable: true },
	];
	const improveChosen = settings.data?.improveWith ?? "auto";
	const improveOptions: {
		value: ImproveWith;
		label: string;
		usable: boolean;
	}[] = [
		{ value: "auto", label: t("settings.improveAuto"), usable: true },
		local,
		...clouds,
	];
	const assistantChosen = settings.data?.assistantWith ?? "auto";
	const assistantOptions: typeof improveOptions = [
		{ value: "auto", label: t("settings.assistantAuto"), usable: true },
		...clouds,
		{ ...local, label: t("settings.assistantLocal", { name: local.label }) },
	];
	return (
		<>
			<Group
				tour="settings-choices"
				title={t("settings.translation")}
				intro={t("settings.translationIntro")}
			>
				<Choice
					label={t("settings.translateWith")}
					value={chosen}
					options={options}
					disabled={choose.isPending}
					ready={providers.data != null && settings.data != null}
					onChoose={(value) => choose.mutate({ translateWith: value })}
				/>
				<Choice
					label={t("settings.improveWith")}
					value={improveChosen}
					options={improveOptions}
					disabled={choose.isPending}
					ready={providers.data != null && settings.data != null}
					onChoose={(value) => choose.mutate({ improveWith: value })}
				/>
				<Choice
					label={t("settings.assistantWith")}
					value={assistantChosen}
					options={assistantOptions}
					disabled={choose.isPending}
					ready={providers.data != null && settings.data != null}
					onChoose={(value) => choose.mutate({ assistantWith: value })}
				/>
			</Group>
			{failed && (
				<p className="px-2 text-sm text-danger" role="alert">
					{explain(failed)}
				</p>
			)}
			{choose.error && (
				<p className="px-2 text-sm text-danger" role="alert">
					{explain(choose.error)}
				</p>
			)}
			{view.data && (
				<LanguageModels
					view={view.data}
					choices={settings.data}
					disabled={choose.isPending}
					onChoose={(change) => choose.mutate(change)}
				/>
			)}
		</>
	);
}

/** A job a language model on this computer does, and who can do it. */
interface Job {
	field: "writerModel" | "eyesModel";
	task: LocalModelTask;
	title: string;
	intro: string;
	use: string;
}

/**
 * The language models this computer can run, as rows like the Models
 * screen's: installed here, and chosen for the job each does.
 */
function LanguageModels({
	view,
	choices,
	disabled,
	onChoose,
}: {
	view: LocalModelsView;
	choices: Choices | undefined;
	disabled: boolean;
	onChoose(change: Partial<Choices>): void;
}) {
	const { t } = useI18n();
	const can = useCan();
	const jobs: Job[] = [
		{
			field: "writerModel",
			task: "prompt-translation",
			title: t("settings.languageWriter"),
			intro: t("settings.languageWriterIntro"),
			use: t("settings.useForWriting"),
		},
		{
			field: "eyesModel",
			task: "picture-description",
			title: t("settings.languageEyes"),
			intro: t("settings.eyesIntro"),
			use: t("settings.useForSeeing"),
		},
	];
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-1 px-2 pt-4">
				<h3 className="font-medium">{t("settings.languageModels")}</h3>
				<p className="max-w-2xl text-sm leading-relaxed text-dim">
					{t("settings.languageModelsIntro")}
				</p>
			</div>
			{jobs.map((job) => {
				const candidates = view.models.filter((m) =>
					m.tasks.includes(job.task),
				);
				if (candidates.length === 0) return null;
				const chosen = choices?.[job.field] ?? null;
				const inUse = chooseLocalModel(
					candidates.map((m) => m.id),
					chosen,
					(id) => candidates.some((m) => m.id === id && m.ready),
				);
				return (
					<Group key={job.field} title={job.title} intro={job.intro}>
						<div className="flex min-h-10 flex-wrap items-center gap-3 px-2 text-[13px]">
							{chosen == null ? (
								<span className="text-dim">
									{t("settings.languageAutomatic")}
								</span>
							) : (
								<Button
									variant="outline"
									disabled={disabled}
									onClick={() => onChoose({ [job.field]: null })}
								>
									{t("settings.languageBackToAutomatic")}
								</Button>
							)}
						</div>
						<ul className="flex flex-col">
							{candidates.map((model) => (
								<ModelRow
									key={model.id}
									model={model}
									engine={view.engines.find((engine) =>
										model.variants.some(
											(v) =>
												v.id === model.variant && v.engine === engine.engine,
										),
									)}
									freeBytes={view.disk.freeBytes}
									recommended={false}
									focused={false}
									badges={
										model.id === inUse ? (
											<Badge className="min-h-6 bg-gold/15 px-2.5 text-gold">
												<CheckIcon aria-hidden="true" />
												{t("settings.inUse")}
											</Badge>
										) : model.id === chosen ? (
											<Badge variant="outline" className="min-h-6 px-2.5">
												{can.admin
													? t("settings.chosenNotReady")
													: t("settings.chosenAskAdmin")}
											</Badge>
										) : null
									}
									actions={
										model.ready &&
										model.id !== inUse && (
											<Button
												variant="outline"
												disabled={disabled}
												onClick={() => onChoose({ [job.field]: model.id })}
											>
												{job.use}
											</Button>
										)
									}
								/>
							))}
						</ul>
					</Group>
				);
			})}
		</div>
	);
}

/** A command to copy, with its button. */
function CopyLine({ text }: { text: string }) {
	const { t } = useI18n();
	const [copied, setCopied] = useState(false);
	return (
		<div className="mt-3 flex items-start gap-2">
			<code className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 py-2.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
				{text}
			</code>
			<Button
				variant="outline"
				disabled={!text}
				onClick={() =>
					void navigator.clipboard?.writeText(text).then(() => {
						setCopied(true);
						setTimeout(() => setCopied(false), 2000);
					})
				}
			>
				{copied ? t("settings.agentsCopied") : t("settings.agentsCopy")}
			</Button>
		</div>
	);
}

/** An agent's limits, as chosen in its own panel. */
function usePolicy(saved: AgentPolicy | null) {
	const [change, setChange] = useState<PolicyChange>({
		allowPaid: null,
		limit: null,
		unlimited: null,
	});
	return {
		...policyChoice(saved, change),
		set: (next: Partial<PolicyChange>) =>
			setChange((before) => ({ ...before, ...next })),
	};
}

/** The fields of an agent's limits: paid models or not, and how much. */
function PolicyFields({ choice }: { choice: ReturnType<typeof usePolicy> }) {
	const { t, number } = useI18n();
	const id = useId();
	const { paid, noLimit, limitText, limitUsd, policy, set } = choice;
	return (
		<div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-3">
			<Label className="min-h-10 gap-3 font-normal">
				<Switch
					checked={paid}
					onCheckedChange={(allowPaid) => set({ allowPaid })}
				/>
				{t("settings.agentsPaid")}
			</Label>
			{paid && (
				<>
					<div className="flex items-center gap-3">
						<Label htmlFor={`${id}-limit`} className="font-normal text-dim">
							{t("settings.agentsLimit")}
						</Label>
						<Input
							id={`${id}-limit`}
							type="number"
							min={0}
							step={1}
							value={limitText}
							disabled={noLimit}
							onChange={(event) => set({ limit: event.target.value })}
							aria-invalid={!policy}
							className="h-10 w-24 font-mono"
						/>
						{!noLimit && policy && (
							<span className="font-mono text-xs text-dim">
								{number(limitUsd, { style: "currency", currency: "USD" })}
							</span>
						)}
					</div>
					<Label className="min-h-10 gap-3 font-normal text-dim">
						<Checkbox
							checked={noLimit}
							onCheckedChange={(unlimited) => set({ unlimited })}
						/>
						{t("settings.agentsNoLimit")}
					</Label>
				</>
			)}
		</div>
	);
}

/** The question before replacing an entry that is not this app's. */
function useReplaceQuestion(foreignId: string | null) {
	// The entry the person is asked about, before it is replaced.
	const [asked, setAsked] = useState<string | null>(null);
	const [returning, setReturning] = useState(false);
	const done = useCallback(() => setAsked(null), []);
	return {
		/** The entry asked about, while it is still the one there. */
		asking: asked !== null && asked === foreignId ? asked : null,
		returning,
		ask: () => setAsked(foreignId),
		cancel: () => {
			setReturning(true);
			setAsked(null);
		},
		done,
	};
}

/** Says an entry is not this app's, or asks before it is replaced. */
function ForeignText({
	name,
	foreign,
	asking,
}: {
	name: string;
	foreign: boolean;
	asking: boolean;
}) {
	const { t } = useI18n();
	if (asking) {
		return (
			<p className="text-sm" role="alert">
				{t("settings.agentsForeignReplace", { name })}
			</p>
		);
	}
	return foreign ? (
		<p className="text-sm text-dim">{t("settings.agentsForeign", { name })}</p>
	) : null;
}

/** An agent's buttons: to connect it, replacing only after asking, or remove it. */
function AgentButtons({
	foreign,
	question,
	label,
	policy,
	onConnect,
	onDisconnect,
	pending,
}: {
	foreign: boolean;
	question: ReturnType<typeof useReplaceQuestion>;
	/** What connecting it is called now. */
	label: string;
	policy: AgentPolicy | null;
	/** Absent when there is nothing to connect. */
	onConnect?: (choice: AgentPolicy & { replace?: string }) => void;
	/** Absent when there is nothing of ours to remove. */
	onDisconnect?: () => void;
	pending: boolean;
}) {
	const { t } = useI18n();
	const { asking, returning, ask, cancel } = question;
	return (
		<div className="mt-3 flex flex-wrap gap-2">
			{onConnect && (
				<Button
					variant="aurora"
					// Taking the question back returns to where it was asked.
					autoFocus={!asking && returning}
					disabled={pending || !policy}
					onClick={() => {
						if (!policy) return;
						if (asking) onConnect({ ...policy, replace: asking });
						else if (foreign) ask();
						else onConnect(policy);
					}}
				>
					{asking ? t("settings.agentsReplace") : label}
				</Button>
			)}
			{asking && (
				<Button
					variant="outline"
					// The safe answer, where the keyboard goes on.
					autoFocus
					onClick={cancel}
				>
					{t("common.cancel")}
				</Button>
			)}
			{onDisconnect && (
				<Button
					variant="outline"
					onClick={onDisconnect}
					disabled={pending}
					className="text-dim hover:text-danger"
				>
					{t("settings.agentsDisconnect")}
				</Button>
			)}
		</div>
	);
}

/** An agent: whether it is connected, and how to connect or remove it. */
function AgentPanel({
	agent,
	wsl,
}: {
	agent: AgentStatus;
	/** Claude Code's command from Linux in WSL, without the policy. */
	wsl: string[] | null;
}) {
	const choice = usePolicy(agent.policy);
	const { policy } = choice;
	const { t, explain, number } = useI18n();
	const client = useQueryClient();
	const { name } = agent;
	const question = useReplaceQuestion(agent.foreignId);
	const asking = question.asking !== null;
	const [restart, setRestart] = useState(false);
	const refresh = () => client.invalidateQueries({ queryKey: ["agents"] });
	const connect = useMutation({
		mutationFn: (choice: AgentPolicy & { replace?: string }) =>
			api.connectAgent(agent.id, choice),
		onSuccess: () => {
			question.done();
			setRestart(true);
		},
		onSettled: refresh,
	});
	const disconnect = useMutation({
		mutationFn: () => api.disconnectAgent(agent.id),
		onSuccess: () => setRestart(true),
		onSettled: refresh,
	});
	const same =
		agent.connected === true &&
		agent.current &&
		agent.policy?.allowPaid === policy?.allowPaid &&
		(agent.policy?.spendLimitUsd ?? null) === (policy?.spendLimitUsd ?? null);
	const projectFile = {
		"claude-code": ".mcp.json",
		cursor: ".cursor/mcp.json",
		codex: ".codex/config.toml",
		vscode: null,
	}[agent.id];
	const byProgram = agent.id === "claude-code" || agent.id === "codex";
	const error = connect.error ?? disconnect.error;
	const pending = connect.isPending || disconnect.isPending;
	const limit = agent.policy?.spendLimitUsd;
	const text = policy ? byHand(agent, policy) : "";

	const buttons = (agent.canConnect || agent.canDisconnect) && (
		<AgentButtons
			foreign={agent.foreign}
			question={question}
			label={
				agent.connected
					? t("settings.agentsUpdate")
					: t("settings.agentsConnectTo", { name })
			}
			policy={policy}
			onConnect={
				agent.canConnect && !same
					? (choice) => connect.mutate(choice)
					: undefined
			}
			onDisconnect={agent.canDisconnect ? () => disconnect.mutate() : undefined}
			pending={pending}
		/>
	);

	return (
		<Row
			keepMounted
			alwaysAt="end"
			title={name}
			aside={
				<span className={agent.connected ? "text-good" : undefined}>
					{!agent.available
						? t("settings.agentsNotInstalled")
						: agent.connected === null
							? t("settings.agentsUnknown")
							: agent.connected
								? t("settings.agentsConnected")
								: t("settings.agentsNotConnected")}
				</span>
			}
			always={
				<>
					<ForeignText name={name} foreign={agent.foreign} asking={asking} />
					{/* The question is answered where it is asked. */}
					{asking && buttons}
					{agent.problemCode && (
						<p className="text-sm text-danger">
							{agent.problemCode === "unreadable"
								? t("settings.agentsUnreadableNamed", { name })
								: agent.problemCode === "disabled"
									? t("settings.agentsDisabled", { name })
									: t("settings.agentsOtherScope", {
											name,
											path: agent.problemPath ?? "",
										})}
						</p>
					)}
					{agent.connected && !agent.policy && (
						<p className="text-sm text-danger">
							{t("settings.agentsPolicyUnknown")}
						</p>
					)}
					{agent.policy?.allowPaid && (
						<p className="text-sm text-dim">
							{limit == null
								? t("settings.agentsMaySpendAny")
								: t("settings.agentsMaySpend", {
										amount: number(limit, {
											style: "currency",
											currency: "USD",
										}),
									})}
						</p>
					)}
					{restart && (
						<p className="text-sm text-dim" role="status">
							{t("settings.agentsRestartNamed", { name })}
						</p>
					)}
					{error && (
						<p className="text-sm text-danger" role="alert">
							{explain(error)}
						</p>
					)}
				</>
			}
		>
			<div className="flex min-w-0 flex-col *:first:mt-0">
				{(agent.available || agent.id === "claude-code") && (
					<PolicyFields choice={choice} />
				)}
				{!asking && buttons}
				{byProgram && agent.present && !same && (
					<p className="mt-3 text-sm text-dim">
						{t("settings.agentsChangeByHand", { name })}
					</p>
				)}
				{agent.removeCommand &&
					agent.present &&
					!(same && agent.canDisconnect) && (
						<CopyLine text={commandLine(agent.removeCommand, agent.shell)} />
					)}
				{agent.id === "codex" && agent.present && agent.config && (
					<p className="mt-3 text-sm break-words text-dim">
						{t("settings.agentsRemoveCodex", { path: agent.config })}
					</p>
				)}
				{agent.id === "vscode" && agent.available && (
					<p className="mt-3 text-sm text-dim">
						{t("settings.agentsUnchecked", { name })}
					</p>
				)}
				{!same && (agent.available || agent.id === "claude-code") && (
					<>
						<p className="mt-3 text-sm break-words text-dim">
							{agent.command
								? t("settings.agentsCode")
								: agent.id === "vscode"
									? t("settings.agentsPasteVscode")
									: t("settings.agentsPaste", {
											path:
												agent.config ??
												(agent.id === "codex"
													? "~/.codex/config.toml"
													: "~/.cursor/mcp.json"),
										})}
						</p>
						<CopyLine text={text} />
					</>
				)}
				{agent.id === "claude-code" && wsl && policy && (
					<>
						<p className="mt-3 text-sm text-dim">
							{t("settings.agentsCodeWsl")}
						</p>
						<CopyLine
							text={commandLine([...wsl, ...policyArgs(policy)], "posix")}
						/>
					</>
				)}
				{projectFile && agent.available && (
					<p className="mt-3 text-sm text-dim">
						{t("settings.agentsProjectFiles", { file: projectFile })}
					</p>
				)}
				{agent.id === "vscode" && agent.available && (
					<p className="mt-3 text-sm text-dim">
						{t("settings.agentsRemoveVscode")}
					</p>
				)}
			</div>
		</Row>
	);
}

/**
 * Lets AI agents, Claude first, make pictures and videos here with the
 * person's models: on this computer's alone unless they allow paid ones.
 */
function Agents() {
	const { t, explain } = useI18n();
	const client = useQueryClient();
	const status = useQuery({ queryKey: ["agents"], queryFn: api.agents });
	const [restart, setRestart] = useState(false);
	const desktop = status.data?.claudeDesktop;
	const question = useReplaceQuestion(
		// Not asked where connecting would be refused whatever is answered.
		desktop?.oldElsewhere ? null : (desktop?.foreignId ?? null),
	);
	const asking = question.asking !== null;
	const choice = usePolicy(desktop?.policy ?? null);
	const { policy } = choice;
	const refresh = () => client.invalidateQueries({ queryKey: ["agents"] });
	const connect = useMutation({
		mutationFn: api.connectClaudeDesktop,
		onSuccess: () => {
			question.done();
			setRestart(true);
		},
		onSettled: refresh,
	});
	const disconnect = useMutation({
		mutationFn: api.disconnectClaudeDesktop,
		onSuccess: () => setRestart(true),
		onSettled: refresh,
	});
	// Up to date: the same limits, and this installation as it is now.
	const same =
		desktop?.current === true &&
		desktop.policy?.allowPaid === policy?.allowPaid &&
		(desktop.policy?.spendLimitUsd ?? null) === (policy?.spendLimitUsd ?? null);
	const error = connect.error ?? disconnect.error;
	// Already said of the settings themselves.
	const refusedAsOld =
		error instanceof ApiError && error.code === "agentOldElsewhere";
	// The question and that refusal end with what they were about: neither
	// comes back when the old entry is taken out.
	const { done } = question;
	const { reset } = connect;
	const oldElsewhere = desktop?.oldElsewhere === true;
	useEffect(() => {
		if (!oldElsewhere) return;
		done();
		if (refusedAsOld) reset();
	}, [oldElsewhere, refusedAsOld, done, reset]);
	const buttons = desktop?.available && !desktop.problem && (
		<AgentButtons
			foreign={desktop.foreign}
			question={question}
			label={
				desktop.connected
					? t("settings.agentsUpdate")
					: t("settings.agentsConnect")
			}
			policy={policy}
			onConnect={
				!desktop.oldElsewhere && (!desktop.connected || !same)
					? (choice) => connect.mutate(choice)
					: undefined
			}
			onDisconnect={desktop.connected ? () => disconnect.mutate() : undefined}
			pending={connect.isPending || disconnect.isPending}
		/>
	);

	return (
		<>
			<div>
				<Row
					keepMounted
					alwaysAt="end"
					title="Claude Desktop"
					aside={
						<span className={desktop?.connected ? "text-good" : undefined}>
							{!desktop?.available
								? t("settings.agentsNotInstalled")
								: desktop.connected
									? t("settings.agentsConnected")
									: t("settings.agentsNotConnected")}
						</span>
					}
					always={
						<>
							<ForeignText
								name="Claude Desktop"
								foreign={desktop?.foreign === true}
								asking={asking}
							/>
							{/* The question is answered where it is asked. */}
							{asking && buttons}
							{desktop?.oldElsewhere && (
								<p className="text-sm">
									{t("errors.agentOldElsewhere", { agent: "Claude Desktop" })}
								</p>
							)}
							{desktop?.problem && (
								<p className="text-sm text-danger">
									{t("settings.agentsUnreadable")}
								</p>
							)}
							{restart && (
								<p className="text-sm text-dim" role="status">
									{t("settings.agentsRestart")}
								</p>
							)}
							{error && !(desktop?.oldElsewhere && refusedAsOld) && (
								<p className="text-sm text-danger" role="alert">
									{explain(error)}
								</p>
							)}
						</>
					}
				>
					<div className="flex min-w-0 flex-col *:first:mt-0">
						{desktop?.available &&
							!desktop.problem &&
							!desktop.oldElsewhere && <PolicyFields choice={choice} />}
						{!asking && buttons}
					</div>
				</Row>
				{status.data?.agents.map((agent) => (
					<AgentPanel
						key={agent.id}
						agent={agent}
						wsl={status.data.claudeCodeWsl}
					/>
				))}
			</div>
			{status.error && (
				<p className="px-2 text-sm text-danger">{explain(status.error)}</p>
			)}
		</>
	);
}

/**
 * Settings > Other apps: where apps that speak OpenAI's or
 * AUTOMATIC1111's image API find Hatchlight, and whether they may spend.
 */
function OtherApps() {
	const { t, explain } = useI18n();
	const id = useId();
	const server = useServerMode();
	const client = useQueryClient();
	const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
	const models = useQuery({ queryKey: ["models"], queryFn: api.models });
	const choose = useMutation({
		mutationFn: (change: Partial<Choices>) => api.saveSettings(change),
		onSuccess: (saved) => client.setQueryData(["settings"], saved),
	});
	const origin = window.location.origin;
	const error = choose.error ?? settings.error;
	const chosen = settings.data?.otherAppsModel ?? null;
	const chosenName = chosen
		? (models.data?.find((m) => m.id === chosen)?.name ?? chosen)
		: null;
	return (
		<>
			<div>
				<Row title={t("settings.otherAppsOpenAi")}>
					<CopyLine text={`${origin}/v1`} />
					<p className="text-sm text-dim">{t("settings.otherAppsOpenWebUi")}</p>
				</Row>
				<Row title={t("settings.otherAppsA1111")}>
					<CopyLine text={origin} />
					<p className="text-sm text-dim">
						{t("settings.otherAppsSillyTavern")}
					</p>
				</Row>
				<Setting
					label={
						chosenName
							? t("settings.otherAppsModel", { name: chosenName })
							: t("settings.otherAppsModelAuto")
					}
				>
					{chosen && (
						<Button
							variant="outline"
							disabled={choose.isPending}
							onClick={() => choose.mutate({ otherAppsModel: null })}
						>
							{t("settings.otherAppsModelReset")}
						</Button>
					)}
				</Setting>
				<Setting
					htmlFor={`${id}-paid`}
					label={
						server
							? t("settings.otherAppsPaidServer")
							: t("settings.otherAppsPaid")
					}
				>
					<Switch
						id={`${id}-paid`}
						checked={settings.data?.otherAppsPaid ?? false}
						disabled={!settings.data || choose.isPending}
						onCheckedChange={(checked) =>
							choose.mutate({ otherAppsPaid: checked })
						}
					/>
				</Setting>
				<Setting
					htmlFor={`${id}-sampling`}
					label={t("settings.otherAppsSampling")}
				>
					<Switch
						id={`${id}-sampling`}
						checked={settings.data?.otherAppsSampling ?? false}
						disabled={!settings.data || choose.isPending}
						onCheckedChange={(checked) =>
							choose.mutate({ otherAppsSampling: checked })
						}
					/>
				</Setting>
			</div>
			<p className="px-2 text-sm text-dim">
				{server
					? t("settings.otherAppsKeyServer")
					: t("settings.otherAppsKeyLocal")}
			</p>
			{!server && (
				<p className="px-2 text-sm text-dim">{t("settings.otherAppsDocker")}</p>
			)}
			{error && (
				<p className="px-2 text-sm text-danger" role="alert">
					{explain(error)}
				</p>
			)}
		</>
	);
}

/** How comparisons are shown: with the models' names, or blind until a pick. */
function Comparisons() {
	const { t, explain } = useI18n();
	const id = useId();
	const client = useQueryClient();
	const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
	const save = useMutation({
		mutationFn: (blindPicks: boolean) => api.saveSettings({ blindPicks }),
		onSuccess: (saved) => client.setQueryData(["settings"], saved),
	});
	return (
		<Group
			title={t("settings.comparisons")}
			intro={t("settings.comparisonsIntro")}
		>
			<Setting
				label={t("settings.blindPicks")}
				htmlFor={id}
				hint={
					save.error && (
						<p className="text-danger" role="alert">
							{explain(save.error)}
						</p>
					)
				}
			>
				<Switch
					id={id}
					checked={settings.data?.blindPicks ?? false}
					disabled={!settings.data || save.isPending}
					onCheckedChange={(checked) => save.mutate(checked)}
				/>
			</Setting>
		</Group>
	);
}

/** Keys of paid services: this computer's, or one's own and the server's. */
function Keys() {
	const { t, explain } = useI18n();
	const server = useServerMode();
	const can = useCan();
	const providers = useQuery({
		queryKey: ["providers"],
		queryFn: api.providers,
	});
	const paid = providers.data?.filter((provider) => provider.requiresKey);
	return (
		<>
			{providers.error && (
				<p className="px-2 text-sm text-danger">{explain(providers.error)}</p>
			)}
			{!server ? (
				<ul>
					{providers.data?.map((provider) => (
						<ProviderRow key={provider.id} provider={provider} editable />
					))}
				</ul>
			) : (
				<>
					{can.paid && (
						<Group
							title={t("settings.yourKeys")}
							intro={t("settings.yourKeysIntro")}
						>
							<ul>
								{paid?.map((provider) => (
									<ProviderRow
										key={provider.id}
										provider={provider}
										editable
										scope="personal"
									/>
								))}
							</ul>
						</Group>
					)}
					<Group
						title={t("settings.serverKeys")}
						intro={
							can.owner
								? t("settings.serverKeysIntro")
								: t("settings.providersServer")
						}
					>
						<ul>
							{paid?.map((provider) => (
								<ProviderRow
									key={provider.id}
									provider={provider}
									editable={can.owner}
									scope="server"
								/>
							))}
						</ul>
					</Group>
				</>
			)}
		</>
	);
}

export function Settings({ section }: { section?: SettingsSection }) {
	const { t, language, setLanguage, languages } = useI18n();
	const id = useId();
	// Agents are set up on the machine that runs Hatchlight.
	const server = useServerMode();
	const account = useAccount();
	const tour = useTour();
	const page = useRef<HTMLDivElement>(null);
	const sections: { id: SettingsSection; text: string }[] = [
		{ id: "general", text: t("settings.section.general") },
		...(account ? [{ id: "account" as const, text: t("account.title") }] : []),
		...(account && account.role !== "member"
			? [{ id: "people" as const, text: t("users.title") }]
			: []),
		{ id: "helpers", text: t("settings.section.helpers") },
		{ id: "keys", text: t("settings.section.keys") },
		{ id: "agents", text: t("settings.section.agents") },
		{ id: "apps", text: t("settings.section.apps") },
	];
	// A section this person does not have opens the first one.
	const current = sections.find((one) => one.id === section)?.id ?? "general";
	// Each section starts at its top, with its name in sight on a phone.
	useEffect(() => {
		if (page.current) page.current.scrollTop = 0;
		document
			.getElementById(`settings-to-${current}`)
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [current]);
	return (
		<div ref={page} className="min-h-0 flex-1 overflow-y-auto">
			<div className="mx-auto flex w-full max-w-[1000px] flex-col gap-5 px-4 py-6 sm:px-8 sm:py-8">
				<PageHeader
					title={t("settings.title")}
					intro={t("settings.intro")}
					quiet
				/>
				<div className="grid min-w-0 gap-x-8 gap-y-5 md:grid-cols-[176px_minmax(0,1fr)]">
					<nav
						aria-label={t("settings.sections")}
						className="flex min-w-0 gap-0.5 overflow-x-auto md:sticky md:top-4 md:flex-col md:self-start md:overflow-visible"
					>
						{sections.map((one) => (
							<a
								key={one.id}
								id={`settings-to-${one.id}`}
								href={href.settingsSection(one.id)}
								aria-current={one.id === current ? "page" : undefined}
								className="flex min-h-10 shrink-0 items-center rounded-lg px-3 py-1.5 text-sm text-dim outline-none hover:text-ink focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-[current=page]:bg-panel-2 aria-[current=page]:text-ink"
							>
								{one.text}
							</a>
						))}
					</nav>
					<div className="min-w-0">
						<Section
							id="general"
							current={current}
							title={t("settings.section.general")}
						>
							<div>
								<Setting
									label={t("settings.language")}
									htmlFor={`${id}-language`}
								>
									<Select
										items={languages.map((option) => ({
											value: option.code,
											label: option.name,
										}))}
										value={language}
										onValueChange={(next: string | null) => {
											if (next) setLanguage(next);
										}}
									>
										<SelectTrigger
											id={`${id}-language`}
											className="min-w-56 data-[size=default]:h-10"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{languages.map((option) => (
												<SelectItem
													key={option.code}
													value={option.code}
													lang={option.code}
												>
													{option.name}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</Setting>
								<Setting
									label={t("tour.settingsTitle")}
									hint={t("tour.settingsIntro")}
								>
									<Button
										variant="outline"
										onClick={() => {
											tour.reset();
											tour.start("basics");
										}}
									>
										{t("tour.restart")}
									</Button>
								</Setting>
								<Comparisons />
							</div>
						</Section>
						{account && (
							<Section
								id="account"
								current={current}
								title={t("account.title")}
								intro={t("account.signedInAs", { name: account.username })}
							>
								<AccountSettings />
							</Section>
						)}
						{account && account.role !== "member" && (
							<Section
								id="people"
								current={current}
								title={t("users.title")}
								intro={t("users.intro")}
							>
								<UsersSettings />
							</Section>
						)}
						<Section
							id="helpers"
							current={current}
							title={t("settings.section.helpers")}
						>
							<Translation />
						</Section>
						<Section
							id="keys"
							current={current}
							title={t("settings.providers")}
							intro={server ? undefined : t("settings.providersIntro")}
						>
							<Keys />
						</Section>
						<Section
							id="agents"
							current={current}
							title={t("settings.agents")}
							intro={server ? t("tokens.intro") : t("settings.agentsIntro")}
						>
							{server ? <AgentTokens /> : <Agents />}
						</Section>
						<Section
							id="apps"
							current={current}
							title={t("settings.otherApps")}
							intro={t("settings.otherAppsIntro")}
						>
							<OtherApps />
						</Section>
					</div>
				</div>
			</div>
		</div>
	);
}

/** A token just made: shown once, with what agents take. */
function NewToken({
	made,
	onDone,
}: {
	made: ApiTokenView & { token: string };
	onDone(): void;
}) {
	const { t } = useI18n();
	const lines = snippets(
		window.location.origin,
		made.token,
		made.scopes.includes("paid"),
	);
	return (
		<div className={PANEL} role="status">
			<h3 className="font-medium">{t("tokens.made", { name: made.name })}</h3>
			<p className="mt-1 text-sm text-warn">{t("tokens.once")}</p>
			<CopyLine text={made.token} />
			<h4 className="mt-5 text-sm font-medium">Claude Code</h4>
			<p className="mt-1 text-sm text-dim">{t("tokens.claudeCode")}</p>
			<CopyLine text={lines.claudeCode} />
			<p className="mt-2 text-sm text-dim">{t("tokens.claudeCodeHistory")}</p>
			<CopyLine text={lines.claudeCodeHidden} />
			<p className="mt-2 text-sm text-dim">{t("tokens.claudeCodeConfig")}</p>
			<h4 className="mt-5 text-sm font-medium">Claude Desktop</h4>
			<p className="mt-1 text-sm text-dim">{t("tokens.claudeDesktop")}</p>
			<CopyLine text={lines.claudeDesktop} />
			<h4 className="mt-5 text-sm font-medium">{t("tokens.stdioTitle")}</h4>
			<p className="mt-1 text-sm text-dim">{t("tokens.stdio")}</p>
			<CopyLine text={lines.stdio} />
			<Button variant="outline" onClick={onDone} className="mt-5">
				{t("tokens.done")}
			</Button>
		</div>
	);
}

const expiryText = (t: I18n["t"], days: TokenExpiryDays) =>
	days === null ? t("tokens.never") : t("tokens.days", { days });

/**
 * Settings > AI agents, on a server: tokens that let an agent use
 * Hatchlight as this person, within what each token allows.
 */
export function AgentTokens() {
	const { t, explain } = useI18n();
	const can = useCan();
	const id = useId();
	const client = useQueryClient();
	const tokens = useQuery({ queryKey: ["tokens"], queryFn: api.tokens });
	const [name, setName] = useState("");
	const [scopes, setScopes] = useState<TokenScope[]>(["read", "generate"]);
	const [limit, setLimit] = useState("");
	const [days, setDays] = useState<TokenExpiryDays>(90);
	// The person shows it is them: a stolen session alone mints nothing.
	const [password, setPassword] = useState("");
	const [code, setCode] = useState("");
	const twoStep = useAccount()?.totp === true;
	const [made, setMade] = useState<(ApiTokenView & { token: string }) | null>(
		null,
	);
	const offered: TokenScope[] = [
		"read",
		"generate",
		...(can.paid ? (["paid"] as const) : []),
		...(can.train ? (["train"] as const) : []),
	];
	const limitUsd = limit.trim() === "" ? null : Number(limit);
	const validLimit =
		limitUsd === null || (Number.isFinite(limitUsd) && limitUsd >= 0);
	const refresh = () => client.invalidateQueries({ queryKey: ["tokens"] });
	const create = useMutation({
		mutationFn: () =>
			api.createToken({
				password,
				code: twoStep ? code.trim() : undefined,
				name: name.trim(),
				scopes,
				spendLimitUsd: scopes.includes("paid") ? limitUsd : null,
				expiresInDays: days,
			}),
		onSuccess: (token) => {
			setMade(token);
			setName("");
			setPassword("");
			setCode("");
			return refresh();
		},
	});
	const revoke = useMutation({
		mutationFn: api.revokeToken,
		onSuccess: refresh,
	});
	const error = revoke.error ?? tokens.error;
	const expiryItems = TOKEN_EXPIRY_DAYS.map((value) => ({
		value: String(value),
		label: expiryText(t, value),
	}));

	return (
		<>
			{/* Outside its row: it is shown once, and must not be closed over. */}
			{made && <NewToken made={made} onDone={() => setMade(null)} />}
			<div>
				{!made && (
					<Row
						keepMounted
						alwaysAt="end"
						title={t("tokens.new")}
						always={
							create.error && (
								<p className="text-sm text-danger" role="alert">
									{explain(create.error)}
								</p>
							)
						}
					>
						<form
							className="flex flex-col gap-4"
							onSubmit={(event) => {
								event.preventDefault();
								create.mutate();
							}}
						>
							<div className="flex flex-col gap-2">
								<Label htmlFor={`${id}-name`} className="font-normal text-dim">
									{t("tokens.name")}
								</Label>
								<Input
									id={`${id}-name`}
									value={name}
									maxLength={64}
									placeholder={t("tokens.namePlaceholder")}
									onChange={(event) => setName(event.target.value)}
									className="h-10 max-w-sm"
								/>
							</div>
							<fieldset className="flex flex-col gap-1">
								<legend className="mb-1 text-sm text-dim">
									{t("tokens.scopes")}
								</legend>
								{offered.map((scope) => (
									<Label key={scope} className="min-h-9 gap-3 font-normal">
										<Checkbox
											checked={scopes.includes(scope)}
											onCheckedChange={(checked) =>
												setScopes((current) =>
													checked
														? [...current, scope]
														: current.filter((s) => s !== scope),
												)
											}
										/>
										{scopeText(t, scope)}
									</Label>
								))}
							</fieldset>
							<div className="flex flex-wrap items-end gap-4">
								{scopes.includes("paid") && (
									<div className="flex flex-col gap-2">
										<Label
											htmlFor={`${id}-limit`}
											className="font-normal text-dim"
										>
											{t("tokens.limit")}
										</Label>
										<Input
											id={`${id}-limit`}
											type="number"
											min={0}
											step="any"
											value={limit}
											placeholder={t("tokens.noLimit")}
											onChange={(event) => setLimit(event.target.value)}
											aria-invalid={!validLimit}
											className="h-10 w-32 font-mono"
										/>
									</div>
								)}
								<div className="flex flex-col gap-2">
									<Label
										htmlFor={`${id}-expiry`}
										className="font-normal text-dim"
									>
										{t("tokens.expiry")}
									</Label>
									<Select
										items={expiryItems}
										value={String(days)}
										onValueChange={(value: string | null) => {
											if (value !== null) {
												setDays(
													value === "null"
														? null
														: (Number(value) as TokenExpiryDays),
												);
											}
										}}
									>
										<SelectTrigger
											id={`${id}-expiry`}
											className="min-w-40 data-[size=default]:h-10"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{expiryItems.map((item) => (
												<SelectItem key={item.value} value={item.value}>
													{item.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
							</div>
							<div className="flex flex-wrap items-end gap-4">
								<div className="flex flex-col gap-2">
									<Label
										htmlFor={`${id}-password`}
										className="font-normal text-dim"
									>
										{t("tokens.password")}
									</Label>
									<Input
										id={`${id}-password`}
										type="password"
										autoComplete="current-password"
										value={password}
										onChange={(event) => setPassword(event.target.value)}
										className="h-10 w-64"
									/>
								</div>
								{twoStep && (
									<div className="flex flex-col gap-2">
										<Label
											htmlFor={`${id}-code`}
											className="font-normal text-dim"
										>
											{t("signin.code")}
										</Label>
										<Input
											id={`${id}-code`}
											inputMode="numeric"
											autoComplete="one-time-code"
											placeholder="123456"
											value={code}
											onChange={(event) => setCode(event.target.value)}
											className="h-10 w-36 font-mono tracking-widest"
										/>
									</div>
								)}
							</div>
							<Button
								type="submit"
								variant="aurora"
								disabled={
									!name.trim() ||
									!password ||
									(twoStep && !code.trim()) ||
									scopes.length === 0 ||
									!validLimit ||
									create.isPending
								}
								className="self-start"
							>
								{t("tokens.create")}
							</Button>
						</form>
					</Row>
				)}
			</div>
			{(tokens.data?.length ?? 0) > 0 && (
				<Group title={t("tokens.yours")}>
					<ul>
						{tokens.data?.map((token) => (
							<li key={token.id}>
								<Row title={token.name} aside={<TokenState token={token} />}>
									<TokenFacts token={token} />
									<div>
										<ConfirmButton
											label={t("tokens.revoke")}
											question={t("tokens.revokeQuestion", {
												name: token.name,
											})}
											confirm={t("tokens.revoke")}
											disabled={revoke.isPending}
											onConfirm={() => revoke.mutate(token.id)}
										/>
									</div>
								</Row>
							</li>
						))}
					</ul>
				</Group>
			)}
			{error && (
				<p className="px-2 text-sm text-danger" role="alert">
					{explain(error)}
				</p>
			)}
		</>
	);
}
