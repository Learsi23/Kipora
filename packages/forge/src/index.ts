export { FIELD_KINDS, SET_BY, DELETE_RULES, fieldInput, relationInput, entityInput, forgeInput,
  type FieldKind, type FieldInput, type RelationInput, type EntityInput, type ForgeInput, type ForgeForm } from "./schema.ts";
export { resolveProject, RESERVED_ENTITIES, RESERVED_FIELDS, RESERVED_MODULES,
  type Access, type ForgeIssue, type ForgeProject, type ResolveResult, type ResolvedEntity, type ResolvedEnum,
  type ResolvedField, type ResolvedIndex, type ResolvedRelation, type Severity } from "./resolve.ts";
export { CSHARP_KEYWORDS, fold, isIdentifier, kebab, pascal, plural, snake } from "./names.ts";
export { copyBase, planGeneration, applyGeneration, fillRegion, fingerprint, MANIFEST,
  type Change, type ChangeAction, type GenerationPlan, type Manifest } from "./generate.ts";
export type { Pack, GeneratedFile, RegionFill, BaseEdit } from "./pack.ts";
export { PACKS } from "./packs/index.ts";
export { checkForge, runForge, runCommand, type ForgeCheck, type ForgeRunOptions, type ForgeRunResult, type ForgeChange, type Runner, type CommandResult } from "./run.ts";
export { assistantForm, diffForge, formToInput, inputToForm, proposeSchema, forgeAssistant, forgeContext, FORGE_ASSISTANT, FORGE_INSTRUCTIONS, type AssistantForm, type AssistantFormInput, type ForgeDiff, type ForgeProposal, type ForgeSession, type ForgeAssistantOptions } from "./assistant.ts";
export { examForge, type ExamResult, type EntityExam } from "./exam.ts";
export { apiAgent, apiOperations, openApiTools, API_AGENT_INSTRUCTIONS, type ApiAgentOptions, type ApiOperation, type OpenApiToolsOptions } from "./openapi.ts";
export { bundledBase, baseInfo, TEMPLATE_INFO, type BaseInfo } from "./bundled.ts";
