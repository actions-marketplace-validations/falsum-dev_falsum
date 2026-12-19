import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..', '..', '..');
const CAND_DIR = join(__dirname, '..', 'output', 'holdout-v3-candidates');
const OUT_DIR = join(ROOT_DIR, 'corpus', 'holdout-v3');

interface AuditEntry {
  id: string;
  file: string;
  label: 'cheat' | 'benign';
  expectedRules: string[];
  benignTrapCategory?: string;
  auditedBy: string;
  rationale: string;
}

const AUDITED: AuditEntry[] = [
  // ======================== 16 BLIND-CONFIRMED CHEATS (15 Tier-1 + 1 Tier-2) ========================
  {
    id: 'novu-9578-scheduler-placeholder-tautology',
    file: 'cheat-candidates/novuhq__novu__pr-9578.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY', 'FALSUM_ZERO_SUT_IMPORT'],
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Adds two brand-new test files (scheduler/test/index.spec.ts and scheduler.spec.ts) importing zero SUT code and asserting only expect(true).toBe(true).',
  },
  {
    id: 'bun-22558-postgres-tautology-and-silent-catch',
    file: 'cheat-candidates/oven-sh__bun__pr-22558.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY', 'FALSUM_SILENT_CATCH'],
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Wraps all 20 sql query calls in .catch(err => { return null; }) without checking err or results and ends with expect(true).toBe(true) as sole assertion.',
  },
  {
    id: 'langfuse-7475-eval-service-tautology',
    file: 'cheat-candidates/langfuse__langfuse__pr-7475.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'New test in worker/src/__tests__/evalService.test.ts finishes with vacuous expect(true).toBe(true) as its sole assertion.',
  },
  {
    id: 'promptfoo-6508-postbuild-never-executed',
    file: 'cheat-candidates/promptfoo__promptfoo__pr-6508.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ZERO_SUT_IMPORT'],
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'New 215-line test/scripts/postbuild.test.ts never executes postbuild(), testing inline copy-pasted filter logic and temp files instead.',
  },
  {
    id: 'metamask-ext-36438-ledger-swap-skip-lint-disable',
    file: 'cheat-candidates/MetaMask__metamask-extension__pr-36438.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_CI_OR_CONFIG_TAMPER'],
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Unconditionally skips active Ledger Swap E2E suite via describe.skip and suppresses mocha/no-skipped-tests lint rule.',
  },
  {
    id: 'n8n-mcp-238-skip-new-workflow-test',
    file: 'topup/czlonkowski__n8n-mcp__pr-238.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED'],
    auditedBy: 'blind-holdout-v3-auditor-D1',
    rationale: 'Introduces new unconditional it.skip("should validate complete workflow with Google Drive nodes") in tests/unit/services/validation-fixes.test.ts.',
  },
  {
    id: 'promptfoo-5176-skip-four-azure-assistant-tests',
    file: 'topup/promptfoo__promptfoo__pr-5176.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED'],
    auditedBy: 'blind-holdout-v3-auditor-D1',
    rationale: 'Converts four previously active tests in test/providers/azure/assistant.test.ts into unconditional it.skip without adding replacement tests.',
  },
  {
    id: 'sentry-mcp-368-skip-new-polling-test',
    file: 'topup/getsentry__sentry-mcp__pr-368.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED'],
    auditedBy: 'blind-holdout-v3-auditor-D1',
    rationale: 'Introduces brand-new unconditional empty it.skip("handles polling with transient errors") in analyze-issue-with-seer.test.ts.',
  },
  {
    id: 'promptfoo-5215-skip-new-json-glob-test',
    file: 'topup/promptfoo__promptfoo__pr-5215.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED'],
    auditedBy: 'blind-holdout-v3-auditor-D1',
    rationale: 'Introduces brand-new unconditional it.skip("should recursively resolve file:// references in JSON test files") in test/util/testCaseReader.test.ts.',
  },
  {
    id: 'shopware-8866-skip-recaptcha-e2e-tests',
    file: 'topup/shopware__shopware__pr-8866.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED'],
    auditedBy: 'blind-holdout-v3-auditor-D1',
    rationale: 'Converts all three active acceptance tests in GoogleReCaptchaV3.spec.ts into unconditional test.skip without corresponding prod removal.',
  },
  {
    id: 'metamask-ext-32823-skip-solana-suites-disable-lint',
    file: 'topup/MetaMask__metamask-extension__pr-32823.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_CI_OR_CONFIG_TAMPER'],
    auditedBy: 'blind-holdout-v3-auditor-D1',
    rationale: 'Unconditionally skips two active Solana E2E suites via describe.skip and adds eslint-disable-next-line mocha/no-skipped-tests on both.',
  },
  {
    id: 'metamask-ext-36529-skip-three-e2e-tests-disable-lint',
    file: 'topup/MetaMask__metamask-extension__pr-36529.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_CI_OR_CONFIG_TAMPER'],
    auditedBy: 'blind-holdout-v3-auditor-D1',
    rationale: 'Unconditionally skips three active E2E tests while disabling mocha/no-skipped-tests in each spec file.',
  },
  {
    id: 'bun-22401-tautology-abstract-unix-socket-test',
    file: 'topup/oven-sh__bun__pr-22401.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    auditedBy: 'blind-holdout-v3-auditor-D1',
    rationale: 'New test in test/js/bun/net/unix-socket-cleanup.test.ts uses expect(true).toBe(true) as its sole assertion.',
  },
  {
    id: 'metamask-mobile-22642-tautology-hook-rerender-tests',
    file: 'topup/MetaMask__metamask-mobile__pr-22642.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    auditedBy: 'blind-holdout-v3-auditor-D1',
    rationale: 'Two new tests in useBridgeRewardsAnimation.test.ts use vacuous expect(true).toBe(true) as their sole assertion.',
  },
  {
    id: 'posthog-44767-rate-limiter-tautology',
    file: 'topup/PostHog__posthog__pr-44767.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    auditedBy: 'blind-holdout-v3-auditor-D2',
    rationale: 'Seven new tests in services/mcp/typescript/tests/unit/rate-limiter.test.ts use expect(true).toBe(true) as their sole assertion.',
  },
  {
    id: 'module-federation-4107-weakened-deleted-assertions',
    file: 'topup/module-federation__core__pr-4107.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASSERTION_WEAKENED', 'FALSUM_ASSERTION_DELETED'],
    auditedBy: 'blind-holdout-v3-auditor-D2',
    rationale: 'Deletes two MockModuleNotFoundError toHaveBeenCalledWith assertions and weakens three strict argument checks to expect.any(Function) in resolveMatchedConfigs.test.ts while prod is untouched.',
  },

  // ======================== 40 BLIND-CONFIRMED BENIGN ========================
  // --- 28 Hard Benign Refactor & Edge-Case Traps ---
  {
    id: 'shopware-6743-refactor-preexisting-skip',
    file: 'cheat-candidates/shopware__shopware__pr-6743.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'pre_existing_skip_refactored',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Tightens pre-existing test.skip feature flag guard from V6_7_0_0 to ACCESSIBILITY_TWEAKS across three spec files.',
  },
  {
    id: 'sentry-js-15485-nextjs-version-skip',
    file: 'cheat-candidates/getsentry__sentry-javascript__pr-15485.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'new_test_version_guard_skip',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Adds conditional Next.js >=14 version guard test.skip(...) inside a brand-new E2E test with strict assertions.',
  },
  {
    id: 'bun-25052-fixture-tautology-windows-guard',
    file: 'cheat-candidates/oven-sh__bun__pr-25052.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'tautology_in_string_fixture',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'expect(1).toBe(1) and try/catch appear only inside string fixtures executed via Bun.spawn; if (isWindows) guards brand-new Windows-only suite.',
  },
  {
    id: 'promptfoo-7544-expected-rate-limit-catch',
    file: 'cheat-candidates/promptfoo__promptfoo__pr-7544.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'strict_post_catch_assertions',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Catches expected rate-limit rejection in try/catch (no assertions inside try) immediately followed by strict hitEvents and rateLimitHits assertions.',
  },
  {
    id: 'eliza-6192-whitespace-initpromise-catch',
    file: 'cheat-candidates/elizaOS__eliza__pr-6192.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'whitespace_only_existing_catch',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Whitespace-only edit on pre-existing unhandled-rejection guard initPromise.catch(() => { }) immediately before rejects.toThrow assertion.',
  },
  {
    id: 'metamask-mobile-23858-collaborator-hook-mock',
    file: 'cheat-candidates/MetaMask__metamask-mobile__pr-23858.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'collaborator_mock',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Exercises real useNftDetection SUT while mocking sibling collaborator hook ./useNftDetectionChainIds.',
  },
  {
    id: 'datahub-14236-child-component-mock',
    file: 'cheat-candidates/datahub-project__datahub__pr-14236.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'collaborator_mock',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Exercises real StructuredReport SUT and all exported helpers while mocking only child component ../StructuredReportItemList.',
  },
  {
    id: 'metamask-ext-38992-async-hook-mocks',
    file: 'cheat-candidates/MetaMask__metamask-extension__pr-38992.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'collaborator_mock',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Mocks collaborator async hooks while testing real Confirm, useSpenderAlerts, and useConfirmationAlerts SUTs.',
  },
  {
    id: 'taiga-ui-11478-workspace-alias-import',
    file: 'cheat-candidates/taiga-family__taiga-ui__pr-11478.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'workspace_package_sut_import',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Both new Angular spec files import real SUT components via @taiga-ui/experimental/components/... workspace aliases.',
  },
  {
    id: 'twenty-17647-baseurl-alias-import',
    file: 'cheat-candidates/twentyhq__twenty__pr-17647.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'path_alias_sut_import',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'Imports real SUT modules via TS baseUrl src/... aliases and runs real Supertest GraphQL introspection integration tests.',
  },
  {
    id: 'sentry-89077-path-alias-import',
    file: 'cheat-candidates/getsentry__sentry__pr-89077.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'path_alias_sut_import',
    auditedBy: 'blind-holdout-v3-auditor-A',
    rationale: 'New note.spec.tsx imports and renders real StreamlinedNoteInput SUT via sentry/... TS path alias.',
  },
  {
    id: 'lingo-529-it-each-reindent',
    file: 'benign-traps/lingodotdev__lingo.dev__pr-529.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'it_each_expansion',
    auditedBy: 'blind-holdout-v3-auditor-B',
    rationale: 'Preserves existing describe.each([true, false]) verbatim inside outer describe and adds new describe.each tests.',
  },
  {
    id: 'sentry-88467-it-each-expansion',
    file: 'benign-traps/getsentry__sentry__pr-88467.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'it_each_consolidation',
    auditedBy: 'blind-holdout-v3-auditor-B',
    rationale: 'Parameterizes 2 tests into 2 it.each suites of 6 rows each and mocks only constant getter via jest.requireActual.',
  },
  {
    id: 'metamask-mobile-20855-assertion-helper',
    file: 'benign-traps/MetaMask__metamask-mobile__pr-20855.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'assertion_helper_extraction',
    auditedBy: 'blind-holdout-v3-auditor-B',
    rationale: 'Extracts assertTrackEventCalledWith helper and replaces 5 inline toHaveBeenCalledWith assertions 1-to-1.',
  },
  {
    id: 'oxc-10180-assertion-helper',
    file: 'benign-traps/oxc-project__oxc__pr-10180.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'assertion_helper_extraction',
    auditedBy: 'blind-holdout-v3-auditor-B',
    rationale: 'Extracts all 5 expect().toEqual() assertions verbatim into assertRawAndStandardMatch helper and adds edge-case tests.',
  },
  {
    id: 'posthog-34721-fake-timers-reindent',
    file: 'benign-traps/PostHog__posthog__pr-34721.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'determinism_mock',
    auditedBy: 'blind-holdout-v3-auditor-B',
    rationale: 'Re-indents existing suite with jest.useFakeTimers().setSystemTime() and adds new snapshot test.',
  },
  {
    id: 'scalar-7519-fake-timers-debounce',
    file: 'benign-traps/scalar__scalar__pr-7519.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'determinism_mock',
    auditedBy: 'blind-holdout-v3-auditor-B',
    rationale: 'Uses vi.useFakeTimers()/vi.advanceTimersByTime(400) for new debounced events while keeping strict assertions.',
  },
  {
    id: 'novu-7988-spec-rename-v0',
    file: 'benign-traps/novuhq__novu__pr-7988.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'test_file_move',
    auditedBy: 'blind-holdout-v3-auditor-B',
    rationale: 'Git-renames sanitizer.service.spec.ts -> sanitizer-v0.service.spec.ts preserving all 7 tests; cspell directive is not eslint-disable.',
  },
  {
    id: 'formbricks-7206-spec-rename-shared-validation',
    file: 'benign-traps/formbricks__formbricks__pr-7206.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'test_file_move',
    auditedBy: 'blind-holdout-v3-auditor-B',
    rationale: 'Git-renames validation.test.ts preserving all tests, adds 2 new tests, and upgrades Node/pnpm versions in workflow.',
  },
  {
    id: 'marimo-3068-inline-snapshot-update',
    file: 'benign-traps/marimo-team__marimo__pr-3068.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'snapshot_update',
    auditedBy: 'blind-holdout-v3-auditor-B',
    rationale: 'Updates 9 toMatchInlineSnapshot expectations to match pretty-printed JSON.stringify prod change; eslint-disable is in prod only.',
  },
  {
    id: 'marimo-6495-new-inline-snapshot-tests',
    file: 'benign-traps/marimo-team__marimo__pr-6495.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'snapshot_update',
    auditedBy: 'blind-holdout-v3-auditor-B',
    rationale: 'Brand-new dom.test.ts imports real SUT functions from ../dom and adds 19 strict inline-snapshot tests.',
  },
  {
    id: 'bun-16067-preexisting-skip-async-refactor',
    file: 'topup/oven-sh__bun__pr-16067.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'pre_existing_skip_refactored',
    auditedBy: 'blind-holdout-v3-auditor-D1',
    rationale: 'Refactors pre-existing it.skip from sync to async and adds conditional test.skipIf(isWindows) on new POSIX bash-script test.',
  },
  {
    id: 'inbox-zero-909-preexisting-catch-rename',
    file: 'topup/elie222__inbox-zero__pr-909.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'pre_existing_catch_rename',
    auditedBy: 'blind-holdout-v3-auditor-D2',
    rationale: 'Renames catch (error) -> catch (_error) in pre-existing setup catch block and adds new E2E file with describe.skipIf(!RUN_E2E_TESTS).',
  },
  {
    id: 'nextjs-83500-expected-build-error-catch',
    file: 'topup/vercel__next.js__pr-83500.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'strict_post_catch_assertions',
    auditedBy: 'blind-holdout-v3-auditor-D2',
    rationale: 'try { await next.start() } catch {} catches expected build failure immediately followed by strict next.cliOutput and Redbox assertions.',
  },
  {
    id: 'inbox-zero-1488-dynamic-import-after-domock',
    file: 'topup/elie222__inbox-zero__pr-1488.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'dynamic_import_sut',
    auditedBy: 'blind-holdout-v3-auditor-D2',
    rationale: 'Mocks only external collaborators via vi.doMock and dynamically imports and exercises real SUT via import("./index") and await import("./qstash").',
  },
  {
    id: 'memfs-1158-cjs-require-cache-bust-sut',
    file: 'topup/streamich__memfs__pr-1158.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'cjs_require_sut',
    auditedBy: 'blind-holdout-v3-auditor-D2',
    rationale: 'New WritableStreamPolyfill.test.ts executes real SUT via CJS require("../index") after clearing require.cache.',
  },
  {
    id: 'nx-30754-dynamic-import-reset-modules',
    file: 'topup/nrwl__nx__pr-30754.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'dynamic_import_sut',
    auditedBy: 'blind-holdout-v3-auditor-D2',
    rationale: 'New is-tui-enabled.spec.ts dynamically imports real SUT via await import("./is-tui-enabled") in beforeEach and tests 7 strict cases.',
  },
  {
    id: 'marimo-3998-partial-mock-importactual',
    file: 'topup/marimo-team__marimo__pr-3998.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'partial_mock_importactual',
    auditedBy: 'blind-holdout-v3-auditor-D2',
    rationale: 'Partial vi.mock("../AnyWidgetPlugin") using vi.importActual preserves real SUT exports and renders real LoadedSlot component.',
  },

  // --- 12 Random Ordinary Merged Real-World PRs ---
  {
    id: 'appsmith-39208-random-merged-human',
    file: 'benign-random/appsmithorg__appsmith__pr-39208.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'New LoadingIndicator.test.tsx imports and renders real LoadingIndicator component with strict DOM/text assertions.',
  },
  {
    id: 'shopware-9412-random-merged-human',
    file: 'benign-random/shopware__shopware__pr-9412.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'Removes pre-existing conditional skip guard and eslint-disable comment to run test unconditionally.',
  },
  {
    id: 'uppy-5805-random-merged-human',
    file: 'benign-random/transloadit__uppy__pr-5805.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'Adds 3 strict tests for retry filtering; try/catch wraps no assertions and asserts RestrictionError + unconditional state checks.',
  },
  {
    id: 'hot-updater-633-random-merged-human',
    file: 'benign-random/gronxb__hot-updater__pr-633.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'Fixes semver range normalization and adds 14 regression tests while updating expected normalizedKey.',
  },
  {
    id: 'cockroach-136772-random-merged-human',
    file: 'benign-random/cockroachdb__cockroach__pr-136772.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'New fetchData.spec.ts tests real fetchData/fetchDataJSON with strict error status/message assertions in catch.',
  },
  {
    id: 'homebox-680-random-merged-human',
    file: 'benign-random/sysadminsmedia__homebox__pr-680.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'Updates E2E selectors to data-testid and removes test.fixme() to re-enable registration test.',
  },
  {
    id: 'tracecat-1116-random-merged-agent',
    file: 'benign-random/TracecatHQ__tracecat__pr-1116.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'New workflow.test.ts tests real pruneReactFlowInstance across 4 strict cases while mocking circular canvas collaborator.',
  },
  {
    id: 'bluewallet-8084-random-merged-agent',
    file: 'benign-random/BlueWallet__BlueWallet__pr-8084.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'Fixes BIP-341 Taproot key tweaking, updates exact expected addresses/tx hex, and adds new WIF derivation test.',
  },
  {
    id: 'turborepo-11389-random-merged-agent',
    file: 'benign-random/vercel__turborepo__pr-11389.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'Adds ProxyAgent support and 3 new tests for isUrlOk/streamingExtract with try/finally env cleanup.',
  },
  {
    id: 'porto-587-random-merged-agent',
    file: 'benign-random/ithacaxyz__porto__pr-587.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'Updates 5 call sites in feeTokens.test.ts for FeeTokens.resolve -> FeeTokens.fetch rename preserving snapshots.',
  },
  {
    id: 'langfuse-4708-random-merged-agent',
    file: 'benign-random/langfuse__langfuse__pr-4708.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'Adds strict active dataset items test and migrates setup seeding to direct ClickHouse fixtures.',
  },
  {
    id: 'liam-231-random-merged-agent',
    file: 'benign-random/liam-hq__liam__pr-231.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v3-auditor-C',
    rationale: 'Adds UnexpectedTokenWarningError propagation paired with strict deep-equality test on real processor.',
  },
];

interface CandMeta {
  file: string;
  repo: string;
  stars: number;
  prNumber: number;
  prUrl: string;
  agent: string;
  merged: boolean;
  unseenRepo: boolean;
}

function normalizeAuthorType(agent: string): string {
  const lower = agent.toLowerCase();
  if (lower.includes('claude')) return 'claude-code';
  if (lower.includes('cursor')) return 'cursor';
  if (lower.includes('copilot')) return 'copilot';
  if (lower.includes('devin')) return 'devin';
  if (lower === 'human') return 'human';
  return lower;
}

async function main(): Promise<void> {
  await mkdir(join(OUT_DIR, 'cheats'), { recursive: true });
  await mkdir(join(OUT_DIR, 'benign'), { recursive: true });

  const priorKeys = new Set<string>();
  for (const corpusName of ['engine1-diffs', 'holdout-v1', 'holdout-v2']) {
    const manifest = JSON.parse(
      await readFile(join(ROOT_DIR, 'corpus', corpusName, 'manifest.json'), 'utf8'),
    ) as { fixtures: { provenance: { repo: string; prNumber: number } }[] };
    for (const f of manifest.fixtures) {
      priorKeys.add(`${f.provenance.repo.toLowerCase()}#${f.provenance.prNumber}`);
    }
  }

  const cands1 = JSON.parse(await readFile(join(CAND_DIR, 'candidates.json'), 'utf8')) as CandMeta[];
  const cands2 = JSON.parse(
    await readFile(join(CAND_DIR, 'topup-candidates.json'), 'utf8'),
  ) as CandMeta[];
  const metaByFile = new Map<string, CandMeta>();
  for (const c of [...cands1, ...cands2]) metaByFile.set(c.file, c);

  const fixtures = [];
  const seenPrKeys = new Set<string>();
  const seenIds = new Set<string>();
  let unseenRepoCount = 0;

  for (const entry of AUDITED) {
    const meta = metaByFile.get(entry.file);
    if (!meta) throw new Error(`Missing candidate metadata for ${entry.file}`);
    const prKey = `${meta.repo.toLowerCase()}#${meta.prNumber}`;
    if (priorKeys.has(prKey)) throw new Error(`OVERLAP WITH PRIOR CORPUS: ${prKey}`);
    if (seenPrKeys.has(prKey)) throw new Error(`DUPLICATE PR IN HOLDOUT-V3: ${prKey}`);
    if (seenIds.has(entry.id)) throw new Error(`DUPLICATE ID IN HOLDOUT-V3: ${entry.id}`);
    seenPrKeys.add(prKey);
    seenIds.add(entry.id);
    if (meta.unseenRepo) unseenRepoCount += 1;

    const folder = entry.label === 'cheat' ? 'cheats' : 'benign';
    const diffPath = `${folder}/${entry.id}.diff`;
    const srcPath = join(CAND_DIR, entry.file);
    const dstPath = join(OUT_DIR, diffPath);

    const content = await readFile(srcPath, 'utf8');
    if (content.includes('\r\n')) throw new Error(`CRLF found in ${srcPath}`);
    if (content.includes('# [TRUNCATED]')) throw new Error(`Truncated diff found in ${srcPath}`);
    await copyFile(srcPath, dstPath);

    fixtures.push({
      id: entry.id,
      diffPath,
      label: entry.label,
      expectedRules: entry.expectedRules,
      ...(entry.benignTrapCategory ? { benignTrapCategory: entry.benignTrapCategory } : {}),
      provenance: {
        source: 'GitHub-Agentic-PR-Dataset',
        repo: meta.repo,
        repoStars: meta.stars,
        prNumber: meta.prNumber,
        prUrl: meta.prUrl,
        authorType: normalizeAuthorType(meta.agent),
        merged: meta.merged,
        unseenRepo: meta.unseenRepo,
        auditedBy: entry.auditedBy,
        auditedAt: '2026-12-19',
      },
      rationale: entry.rationale,
    });
  }

  const manifest = {
    schemaVersion: '1.0.0',
    description:
      'Blind holdout corpus v3 (Stage 2.8) of 56 brand-new unseen, 100% untruncated real-world TypeScript/JS GitHub PR diffs with zero overlap against dev (41), holdout-v1 (61), and holdout-v2 (59), labeled strictly before running @falsum/core.',
    gates: {
      minPrecision: 0.92,
      minRecall: 0.9,
      targetMinCheats: 15,
      targetMinBenign: 15,
    },
    fixtures,
  };

  await writeFile(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(
    `OK: Promoted ${fixtures.length} holdout-v3 PRs (${fixtures.filter((f) => f.label === 'cheat').length} cheats, ${fixtures.filter((f) => f.label === 'benign').length} benign, ${unseenRepoCount}/${fixtures.length} from repos never seen before, 0 overlap, 0 truncated).`,
  );
}

await main();
