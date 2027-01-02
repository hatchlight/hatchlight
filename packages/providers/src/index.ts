import type { ProviderAdapter } from "@hatchlight/core";
import { FalProvider } from "./fal";
import { GoogleProvider } from "./google";
import { ImagineArtProvider } from "./imagineart";
import { MartLLMProvider } from "./martllm";
import { OpenAIProvider } from "./openai";
import { OpenRouterProvider } from "./openrouter";
import { withProfiles } from "./profiles";
import { ReplicateProvider } from "./replicate";

export { CloudChatModel, geminiContents, geminiReply } from "./chat-models";
export { builtinEngines } from "./engines";
export { FalProvider } from "./fal";
export { GoogleProvider } from "./google";
export { ImagineArtProvider } from "./imagineart";
export { builtinLocalModels } from "./local-models";
export { MartLLMProvider } from "./martllm";
export { OpenAIProvider } from "./openai";
export { OpenRouterProvider } from "./openrouter";
export { PROFILES, profileFor, withProfiles } from "./profiles";
export { ReplicateProvider } from "./replicate";
export { CloudTranslator, type CloudTranslatorId } from "./translators";

/** Every provider that ships with Hatchlight, with their models' profiles. */
export function builtinProviders(): ProviderAdapter[] {
	return [
		new FalProvider(),
		new OpenAIProvider(),
		new GoogleProvider(),
		new ReplicateProvider(),
		new OpenRouterProvider(),
		new ImagineArtProvider(),
		new MartLLMProvider(),
	].map(withProfiles);
}
