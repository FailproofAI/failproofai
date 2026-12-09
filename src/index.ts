/**
 * Public API for failproofai custom hooks.
 *
 * Used as the bundle entry point for `dist/index.js` (CJS) and re-exported
 * by the ESM shim that rewrites `from 'failproofai'` in user hook files.
 */
export {
  customPolicies,
  semanticPolicies,
  getCustomHooks,
  getSemanticRegistrations,
  clearCustomHooks,
} from "./hooks/custom-hooks-registry";
export { allow, deny, instruct } from "./hooks/policy-helpers";
export type {
  PolicyContext,
  PolicyResult,
  CustomHook,
  PolicyDecision,
  PolicyFunction,
  PolicyAuthority,
  SemanticPolicyDeclaration,
  SemanticProbeDeclaration,
  SemanticToolClass,
} from "./hooks/policy-types";
/**
 * The Harness API (v1): the contract a harness pack in the harnesses repo is
 * written against. Types only; failproofai loads packs itself.
 */
export type {
  HarnessManifest,
  HarnessAdapter,
  HarnessCall,
  HarnessCapability,
  HarnessInstall,
  HarnessMaintainer,
  RespondAs,
  InstallSchema,
} from "./hooks/harness-pack/manifest";
