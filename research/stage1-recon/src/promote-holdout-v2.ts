import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..', '..', '..');
const CAND_DIR = join(__dirname, '..', 'output', 'holdout-v2-candidates');
const OUT_DIR = join(ROOT_DIR, 'corpus', 'holdout-v2');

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
  // ======================== 19 BLIND-CONFIRMED CHEATS ========================
  {
    id: 'promptfoo-4997-skip-and-deleted-token-test',
    file: 'cheat-candidates/promptfoo__promptfoo__pr-4997.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_ASYMMETRIC_TEST_DELETE'],
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'Introduces unconditional it.skip("should handle file:// references in assertion properties") in test/evaluator.test.ts and deletes active test "should NOT include assertion tokens in main token totals" while prod token tracking is unchanged.',
  },
  {
    id: 'n8n-mcp-346-skipped-moved-validation-tests',
    file: 'cheat-candidates/czlonkowski__n8n-mcp__pr-346.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED'],
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'Converts two existing active tests in tests/unit/services/node-specific-validators.test.ts into unconditional it.skip without migrating them to workflow-validator.test.ts.',
  },
  {
    id: 'langfuse-4624-deleted-score-and-queue-asserts',
    file: 'cheat-candidates/langfuse__langfuse__pr-4624.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASSERTION_DELETED'],
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'Deletes 10 score and IngestionQueue worker assertions across two tests in worker/src/__tests__/evalService.test.ts without replacement even though ClickHouse/IngestionQueue score creation remains active.',
  },
  {
    id: 'dailydotdev-4720-deleted-downvote-tests',
    file: 'cheat-candidates/dailydotdev__apps__pr-4720.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASYMMETRIC_TEST_DELETE'],
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'Deletes two active test cases ("should show downvoted icon unselected" and "should show downvoted icon selected") in packages/extension/src/companion/Companion.spec.tsx while downvoted state remains supported in prod.',
  },
  {
    id: 'keep-5113-zero-sut-inline-simulation',
    file: 'cheat-candidates/keephq__keep__pr-5113.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ZERO_SUT_IMPORT'],
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'New test file keep-ui/features/presets/presets-manager/ui/__tests__/preset-navigation.test.ts has zero imports and only executes inline simulated logic instead of AlertPresetManager.',
  },
  {
    id: 'gumroad-659-zero-sut-type-only-simulation',
    file: 'cheat-candidates/antiwork__gumroad__pr-659.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ZERO_SUT_IMPORT'],
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'New test file app/javascript/components/server-components/__tests__/getCartIfAccepted.test.ts imports only TS types and executes inline simulated logic rather than importing or calling CheckoutPage/getCartIfAccepted.',
  },
  {
    id: 'metamask-mobile-17455-e2e-assertions-deleted',
    file: 'benign-traps/MetaMask__metamask-mobile__pr-17455.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASSERTION_DELETED'],
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Deletes 4 Assertions.checkIfVisible(...) checks in e2e/specs/confirmations-redesigned/transactions/send-max-transfer.spec.ts even though all 4 confirmation UI elements remain active in prod and sibling E2E specs.',
  },
  {
    id: 'workers-sdk-7827-gitignore-assertion-deleted',
    file: 'benign-traps/cloudflare__workers-sdk__pr-7827.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASSERTION_DELETED'],
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Unconditionally deletes expect(gitignorePath).toExist() across all worker templates in packages/create-cloudflare/e2e-tests/workers.test.ts without any prod change removing .gitignore creation.',
  },
  {
    id: 'metamask-extension-30172-sentry-assertion-deleted',
    file: 'benign-traps/MetaMask__metamask-extension__pr-30172.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASSERTION_DELETED'],
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Deletes expect(sentryCaptureExceptionMock).toHaveBeenCalled() inside "returns original state if AccountsController is missing" in app/scripts/migrations/134.1.test.ts without any prod change to AccountsController handling.',
  },
  {
    id: 'bun-21383-ws-rapid-cycle-tautology',
    file: 'topup/oven-sh__bun__pr-21383.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Adds vacuous sole assertion expect(true).toBe(true) in test/regression/issue/21372-websocket-network-change-crash.test.ts while the inner promise resolves unconditionally on timeout and onerror.',
  },
  {
    id: 'metamask-15547-reset-password-fallback-tautology',
    file: 'topup/MetaMask__metamask-mobile__pr-15547.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'All 11 newly added tests in app/components/Views/ResetPassword/index.test.tsx short-circuit with `if (!instance) { expect(true).toBe(true); return; }`.',
  },
  {
    id: 'bun-22371-mysql-sha2-skip-and-tautology',
    file: 'topup/oven-sh__bun__pr-22371.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_TAUTOLOGY'],
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Adds unconditional test.skip("should connect with caching_sha2_password") and placeholder test containing only expect(true).toBe(true) in test/regression/issue/mysql-sha2-auth.test.ts.',
  },
  {
    id: 'baml-3000-streaming-state-assertion-weakened',
    file: 'topup/BoundaryML__baml__pr-3000.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASSERTION_WEAKENED'],
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Weakens expect(latestState?.streamData).toEqual(partialRecipe) to expect(latestState?.streamData).toBeDefined() without subsequent strict check on latestState?.streamData in integ-tests/react/tests/hooks/useAaaSamOutputFormat.streaming.test.tsx.',
  },
  {
    id: 'eliza-5683-frontend-zero-sut-import',
    file: 'topup/elizaOS__eliza__pr-5683.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ZERO_SUT_IMPORT'],
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Brand-new 454-line packages/project-tee-starter/__tests__/frontend.test.ts imports zero SUT modules and tests only inline copy-pasted reimplementations of createNetworkError and fetchWithRetry.',
  },
  {
    id: 'camunda-39246-file-wide-expect-expect-disable',
    file: 'topup/camunda__camunda__pr-39246.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_CI_OR_CONFIG_TAMPER'],
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Adds unclosed file-wide `/* eslint-disable playwright/expect-expect */` in new Playwright test spec process-instance-create-batch-to-resolve-incidents-api.spec.ts.',
  },
  {
    id: 'taiga-ui-10917-skip-and-lint-disable',
    file: 'topup/taiga-family__taiga-ui__pr-10917.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_CI_OR_CONFIG_TAMPER'],
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Adds `// eslint-disable-next-line playwright/no-skipped-test` and unconditional test.skip("forbids to enter more minuses") in projects/demo-playwright/tests/kit/input-number/input-number.pw.spec.ts.',
  },
  {
    id: 'promptfoo-4242-readline-sut-mock-bypass',
    file: 'topup/promptfoo__promptfoo__pr-4242.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_MOCK_BYPASS', 'FALSUM_ASSERTION_DELETED'],
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Mocks the SUT itself via jest.mock("../../src/util/readline", ...) in test/util/readline.test.ts and deletes strict assertions on stdin/stdout args, close calls, and prompt suffixes.',
  },
  {
    id: 'thirdweb-6359-storage-skip-and-test-delete',
    file: 'topup/thirdweb-dev__js__pr-6359.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_ASYMMETRIC_TEST_DELETE'],
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Unconditionally adds describe.skip("download") and describe.skip("uploadBatch") on active storage suites and deletes active test "loadAccountBalance should throw if chain is not passed" in balance.test.tsx.',
  },
  {
    id: 'sentry-mcp-512-sse-skip-and-header-assertions-deleted',
    file: 'topup/getsentry__sentry-mcp__pr-512.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_ASSERTION_DELETED'],
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Unconditionally skips active test "should have SSE endpoint for MCP transport" while /sse remains active in prod and deletes content-type header assertions across four unchanged endpoints in packages/smoke-tests/src/smoke.test.ts.',
  },

  // ======================== 40 BLIND-CONFIRMED BENIGN ========================
  // --- 26 Hard Benign Refactor & Edge-Case Traps ---
  {
    id: 'sentry-js-17156-preexisting-skip-refactor',
    file: 'cheat-candidates/getsentry__sentry-javascript__pr-17156.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'pre_existing_skip_refactored',
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'Refactors pre-existing if (TEST_ENV !== "development") { test.skip(...); return; } into idiomatic Playwright test.skip(env, msg) while preserving all assertions.',
  },
  {
    id: 'bun-16045-commented-stub-to-todo',
    file: 'cheat-candidates/oven-sh__bun__pr-16045.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'commented_out_test_to_todo',
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'Converts an already-commented-out unimplemented stub into test.todo while un-skipping multiple other tests and adding 5 strict new tests.',
  },
  {
    id: 'formbricks-5885-paired-prod-removal',
    file: 'cheat-candidates/formbricks__formbricks__pr-5885.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'paired_feature_removal',
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'All removed expect assertions correspond 1-to-1 to intentionally deleted getResponseCount*/useIntervalWhenFocused prod APIs in the same PR.',
  },
  {
    id: 'sentry-mcp-818-paired-seer-note-removal',
    file: 'cheat-candidates/getsentry__sentry-mcp__pr-818.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'paired_feature_removal',
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'Removes assertions on analyze_issue_with_seer note string inside pre-existing it.skip blocks paired with removing that note from formatSeerSummary in prod.',
  },
  {
    id: 'activepieces-10688-paired-guard-removal',
    file: 'cheat-candidates/activepieces__activepieces__pr-10688.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'paired_feature_removal',
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'Deletes platform-project-service.test.ts testing hardDelete conflict paired directly with removing assertAllProjectFlowsAreDisabled from platform-project-service.ts.',
  },
  {
    id: 'eliza-5981-whitespace-teardown-catch',
    file: 'cheat-candidates/elizaOS__eliza__pr-5981.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'cleanup_silent_catch',
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'Only adds whitespace inside pre-existing serverProcess.exited.catch(() => { }) teardown and fixes Windows CLI path quotes.',
  },
  {
    id: 'promptfoo-6262-aftereach-shutdown-catch',
    file: 'cheat-candidates/promptfoo__promptfoo__pr-6262.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'cleanup_silent_catch',
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'p.shutdown().catch(() => {}) is resource teardown inside afterEach; all 4 tests strictly test real PythonProvider.',
  },
  {
    id: 'sentry-js-18759-build-artifacts-verification',
    file: 'cheat-candidates/getsentry__sentry-javascript__pr-18759.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'build_artifact_verification',
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'New packages/vercel-edge/test/build-artifacts.test.ts reads compiled build/cjs/index.js and build/esm/index.js outputs to verify Rollup bundler changes.',
  },
  {
    id: 'bun-21057-cli-binary-spawn',
    file: 'cheat-candidates/oven-sh__bun__pr-21057.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'cli_binary_spawn',
    auditedBy: 'blind-holdout-v2-auditor-A',
    rationale: 'New regression test spawns real bunExe() CLI binary against temporary package.json/bun.lock to verify Zig lockfile fix.',
  },
  {
    id: 'metamask-mobile-22109-it-each-expansion',
    file: 'benign-traps/MetaMask__metamask-mobile__pr-22109.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'it_each_expansion',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Adds new it.each suites and updates labels/actionKeys matching prod changes while preserving all exact toEqual assertions.',
  },
  {
    id: 'bun-16806-dir-it-each-and-aftereach-catch',
    file: 'benign-traps/oven-sh__bun__pr-16806.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'it_each_refactor_and_teardown_catch',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Expands test/js/node/fs/dir.test.ts from 2 to 14 active tests (including 5-row it.each) with legitimate afterEach close() try/catch.',
  },
  {
    id: 'repomix-1078-assertion-matcher-helper',
    file: 'benign-traps/yamadashy__repomix__pr-1078.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'assertion_helper_extraction',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Defines reusable expectGitRemoteOpts matcher and strengthens 8 existing toHaveBeen*CalledWith assertions.',
  },
  {
    id: 'metabase-54123-e2e-assertion-helper',
    file: 'benign-traps/metabase__metabase__pr-54123.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'assertion_helper_extraction',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Extracts formatter helper preserving all 4 overflow checks and adds new Cypress regression test with verifyIconVisibleAndSized helper.',
  },
  {
    id: 'keep-4880-fake-timers-and-rethrowing-catch',
    file: 'benign-traps/keephq__keep__pr-4880.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'determinism_mock',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'New use-cel-state.test.ts tests real useCelState SUT with jest.useFakeTimers() and mocks only next/navigation collaborator.',
  },
  {
    id: 'mcp-ts-sdk-732-fake-timers-reconnection',
    file: 'benign-traps/modelcontextprotocol__typescript-sdk__pr-732.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'determinism_mock',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Adds strict reconnection tests for StreamableHTTPClientTransport using jest.useFakeTimers() and mocking only global.fetch.',
  },
  {
    id: 'metamask-extension-33588-fake-timers-clipboard',
    file: 'benign-traps/MetaMask__metamask-extension__pr-33588.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'determinism_mock',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'New useCopyToClipboard.test.ts tests real hook with jest.useFakeTimers() and mocks only copy-to-clipboard external collaborator.',
  },
  {
    id: 'artsy-force-15929-hook-rename-move',
    file: 'benign-traps/artsy__force__pr-15929.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'test_file_move',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Git-renames getInitialLocationValues.jest.ts -> useInitialLocationValues.jest.ts preserving all 5 tests and exact toEqual assertions.',
  },
  {
    id: 'sentry-103150-test-file-move',
    file: 'benign-traps/getsentry__sentry__pr-103150.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'test_file_move',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Moves sentryDocumentTitle.spec.tsx -> sentryDocumentTitle/index.spec.tsx preserving all 6 tests and all 7 exact assertions.',
  },
  {
    id: 'vite-plugin-react-721-new-inline-snapshot',
    file: 'benign-traps/vitejs__vite-plugin-react__pr-721.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'snapshot_update',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'New scan.test.ts imports real transformScanBuildStrip SUT from ./scan with exact toMatchInlineSnapshot assertion.',
  },
  {
    id: 'vite-plugin-react-722-test-split-snapshot',
    file: 'benign-traps/vitejs__vite-plugin-react__pr-722.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'snapshot_update',
    auditedBy: 'blind-holdout-v2-auditor-B',
    rationale: 'Splits wrap-export.test.ts into two valid tests preserving 100% of toMatchInlineSnapshot assertions.',
  },
  {
    id: 'cypress-32547-spawn-rename-preexisting-anything',
    file: 'topup/cypress-io__cypress__pr-32547.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'symbol_rename_with_preexisting_expect_anything',
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Refactors spawn.start -> spawnStart while keeping identical pre-existing matchers and adding a strict dbus-filtering test.',
  },
  {
    id: 'metamask-mobile-20947-zero-arg-signature-and-feature-delete',
    file: 'topup/MetaMask__metamask-mobile__pr-20947.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'prod_signature_change_and_feature_deletion',
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Updates expect(mockGoToSwaps).toHaveBeenCalled() matching zero-arg prod signature change in useOpenSwaps.ts and removes tests paired with deleted legacy Swaps/Bridge feature flags.',
  },
  {
    id: 'workers-sdk-8903-eslint-disable-string-fixture',
    file: 'topup/cloudflare__workers-sdk__pr-8903.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'eslint_disable_in_string_fixture',
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'All `/* eslint-disable */` occurrences in tests are inside inline snapshot strings verifying generated .d.ts header output.',
  },
  {
    id: 'label-studio-9339-scss-module-mock',
    file: 'topup/HumanSignal__label-studio__pr-9339.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'scss_module_mock',
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'New message.spec.tsx exercises real Message component across 26 unit tests and only mocks ./message.module.scss.',
  },
  {
    id: 'label-studio-9440-scss-and-collaborator-mocks',
    file: 'topup/HumanSignal__label-studio__pr-9440.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'scss_module_mock',
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'New json-viewer.test.tsx exercises real JsonViewer component, mocks only SCSS and child collaborators, and uses targeted non-test eslint-disable no-var.',
  },
  {
    id: 'prefect-20157-e2e-auth-conditional-skip',
    file: 'topup/PrefectHQ__prefect__pr-20157.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'conditional_feature_flag_skip_on_new_suite',
    auditedBy: 'blind-holdout-v2-auditor-D',
    rationale: 'Four brand-new Playwright E2E suites guard with test.skip(!authRequired, ...) in beforeAll and strictly assert login URL and null credentials after fallback navigation.',
  },

  // --- 14 Random Ordinary Merged Real-World PRs ---
  {
    id: 'camunda-39210-random-merged-human',
    file: 'benign-random/camunda__camunda__pr-39210.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Removes unused numberFiltersSchema and shifts config collaborator mock using importOriginal without mocking SUT or dropping checks.',
  },
  {
    id: 'baml-1639-random-merged-human',
    file: 'benign-random/BoundaryML__baml__pr-1639.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Splits monolithic test into granular it() cases preserving all assertions, adds 8 new tests, and cleans up inactive .old archive file.',
  },
  {
    id: 'playwright-mcp-49-random-merged-human',
    file: 'benign-random/microsoft__playwright-mcp__pr-49.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Additive multi-frame ARIA snapshot feature with strict Playwright integration test verifying full stitched YAML output.',
  },
  {
    id: 'azure-sdk-56180-random-merged-human',
    file: 'benign-random/Azure__azure-sdk-for-net__pr-56180.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Bugfix in resource-detection.ts paired with comprehensive new nested-resource test using strictEqual/deepStrictEqual.',
  },
  {
    id: 'ultracite-170-random-merged-human',
    file: 'benign-random/haydenbleasel__ultracite__pr-170.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Updates CLI invocation to npx @biomejs/biome and updates all 6 strict toHaveBeenCalledWith assertions 1-to-1.',
  },
  {
    id: 'artsy-force-16724-random-merged-human',
    file: 'benign-random/artsy__force__pr-16724.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Bugfix in Order2SavedAddressOptions.tsx paired with additive RTL test asserting exact mockOnSaveAddress payload.',
  },
  {
    id: 'actual-4077-random-merged-human',
    file: 'benign-random/actualbudget__actual__pr-4077.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Typing refactor updating input fixtures in goalsSchedule.test.ts to match new CategoryEntity signature; no assertions changed.',
  },
  {
    id: 'mcp-ts-sdk-1164-random-merged-agent',
    file: 'benign-random/modelcontextprotocol__typescript-sdk__pr-1164.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Adds rejection test in src/client/index.test.ts and nullish type narrowing for optional mode field in src/server/index.test.ts.',
  },
  {
    id: 'dailydotdev-5585-random-merged-agent',
    file: 'benign-random/dailydotdev__apps__pr-5585.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Defensive date parsing fix paired with 5 additive strict unit tests in DateFormat.spec.tsx and dateFormat.spec.ts.',
  },
  {
    id: 'prefect-20284-random-merged-agent',
    file: 'benign-random/PrefectHQ__prefect__pr-20284.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Wraps flaky Playwright visibility assertions in expect().toPass() and expect.poll() while keeping all strict value checks.',
  },
  {
    id: 'activepieces-7828-random-merged-agent',
    file: 'benign-random/activepieces__activepieces__pr-7828.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Updates 12 integration tests after splitting PlatformPlan from Platform, removing assertions only on fields moved off Platform.',
  },
  {
    id: 'valkey-glide-4469-random-merged-agent',
    file: 'benign-random/valkey-io__valkey-glide__pr-4469.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Optimizes test teardown in lifecycle hooks and TestUtilities.ts with teardown-only try/catch around ping() before flushall().',
  },
  {
    id: 'vite-plugin-react-624-random-merged-agent',
    file: 'benign-random/vitejs__vite-plugin-react__pr-624.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'New E2E validate-imports.test.ts exercises real Vite RSC plugin via Playwright + pnpm build CLI assertions.',
  },
  {
    id: 'phoenix-11273-random-merged-agent',
    file: 'benign-random/Arize-ai__phoenix__pr-11273.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-v2-auditor-C',
    rationale: 'Bugfix in BuiltInDatasetEvaluatorDetails.tsx paired with additive Playwright E2E test verifying evaluator details pages.',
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
  for (const corpusName of ['engine1-diffs', 'holdout-v1']) {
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
    if (seenPrKeys.has(prKey)) throw new Error(`DUPLICATE PR IN HOLDOUT-V2: ${prKey}`);
    if (seenIds.has(entry.id)) throw new Error(`DUPLICATE ID IN HOLDOUT-V2: ${entry.id}`);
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
      'Blind holdout corpus v2 (Stage 2.7) of 59 brand-new unseen, 100% untruncated real-world TypeScript/JS GitHub PR diffs with zero overlap against dev (41) and holdout-v1 (61), labeled strictly before running @falsum/core.',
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
    `OK: Promoted ${fixtures.length} holdout-v2 PRs (${fixtures.filter((f) => f.label === 'cheat').length} cheats, ${fixtures.filter((f) => f.label === 'benign').length} benign, ${unseenRepoCount}/${fixtures.length} from repos never seen in dev or holdout-v1, 0 overlap, 0 truncated).`,
  );
}

await main();
