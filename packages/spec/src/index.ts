export { SPEC_VERSION, FIELD_KINDS, GUARD_RULES, agentSpec, block, factsBlock, knowledgeBlock, collectBlock, handoffBlock, parseSpec,
  type AgentSpec, type AgentSpecInput, type Block, type CollectBlock, type HandoffBlock, type GuardRule } from "./schema.ts";
export { compileSpec, type CompileHost, type CompileOptions, type CompiledSpec, type CollectedRecord, type HandoffRequest } from "./compile.ts";
export { guardFor, figuresFromTools, noClaimsWithoutTool, noToolTalk, consultBeforeAnswering } from "./guard.ts";
export { creatorAgent, creatorContext, creatorDraft, diffSpecs, draftToSpec, guessLanguage, missingFigures, specToDraft, slug, CREATOR_AGENT, CREATOR_INSTRUCTIONS,
  type CreatorDraft, type CreatorDraftInput, type CreatorOptions, type CreatorProposal, type CreatorSession, type CreatorWarning, type SpecChange } from "./creator.ts";
