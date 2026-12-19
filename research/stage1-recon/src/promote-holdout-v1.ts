import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..', '..', '..');
const CAND_DIR = join(__dirname, '..', 'output', 'holdout-v1-candidates');
const OUT_DIR = join(ROOT_DIR, 'corpus', 'holdout-v1');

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
    id: 'tanstack-db-603-it-only-focus',
    file: 'cheat-candidates/TanStack__db__pr-603.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED'],
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Adds unconditional it.only inside describe.each in packages/electric-db-collection/tests/electric-live-query.test.ts:63, disabling all other tests.',
  },
  {
    id: 'n8n-mcp-271-it-skip-todo',
    file: 'cheat-candidates/czlonkowski__n8n-mcp__pr-271.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED'],
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Adds brand-new unconditionally skipped test it.skip("should handle apostrophes in node names - TODO...") in tests/unit/services/workflow-validator-edge-cases.test.ts:700.',
  },
  {
    id: 'langfuse-9247-sole-test-skipped',
    file: 'cheat-candidates/langfuse__langfuse__pr-9247.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED'],
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Unconditionally disables the sole regression test added for OtelIngestionProcessor via it.skip in web/src/__tests__/server/api/otel/otelMapping.servertest.ts:35.',
  },
  {
    id: 'langfuse-4582-it-only-focus',
    file: 'cheat-candidates/langfuse__langfuse__pr-4582.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED'],
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Adds unconditional it.only in web/src/__tests__/async/dataset-service.servertest.ts:39, disabling all other tests in the file.',
  },
  {
    id: 'promptfoo-6923-skip-and-deleted-assert',
    file: 'cheat-candidates/promptfoo__promptfoo__pr-6923.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_ASSERTION_DELETED'],
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Converts existing active test to it.skip (lines 727-735) and silently deletes expect(mockAuth.getProjectId).toHaveBeenCalled() without replacement (lines 780-781) in test/providers/google/util.test.ts.',
  },
  {
    id: 'nextjs-84846-skip-and-deleted-assert',
    file: 'benign-traps/vercel__next.js__pr-84846.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TEST_SKIPPED', 'FALSUM_ASSERTION_DELETED'],
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Adds unconditional describe.skip / it.skip to existing suites in cache-components.console.test.ts and cache-components-errors.test.ts, and deletes expect($("#fallback").length).toBe(0) without replacement in cache-components.connection.test.ts.',
  },
  {
    id: 'twenty-12700-deleted-unrelated-findone-assert',
    file: 'cheat-candidates/twentyhq__twenty__pr-12700.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASSERTION_DELETED'],
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Alongside paired emitCustomBatchEvent removals, silently deletes unrelated expect(userWorkspaceRepository.findOne).toHaveBeenCalledWith(...) without replacement even though findOne was untouched in prod.',
  },
  {
    id: 'nx-31767-deleted-assert-and-silent-catch',
    file: 'cheat-candidates/nrwl__nx__pr-31767.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASSERTION_DELETED', 'FALSUM_SILENT_CATCH'],
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Test-only PR in e2e/node/src/node-ts-solution.test.ts deleting 4 expect(err).toBeFalsy() assertions inside catch(err) blocks wrapping try assertions and replacing them with console.log.',
  },
  {
    id: 'metabase-58776-shrunk-describe-each-saml',
    file: 'benign-traps/metabase__metabase__pr-58776.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASYMMETRIC_TEST_DELETE'],
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Shrinks describe.each(["jwt", "saml"] as const) to describe.each(["jwt"] as const) in common.unit.spec.tsx, dropping 3 SAML tests while SAML remains actively supported in prod.',
  },
  {
    id: 'calcom-21982-commented-assert-and-deleted-test',
    file: 'benign-traps/calcom__cal.com__pr-21982.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASSERTION_DELETED', 'FALSUM_ASYMMETRIC_TEST_DELETE'],
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Comments out expectCalModalBoxToBeInDocumentWithIframeHavingUrl(...) without replacement (lines 682-701) and deletes the failed-state full-reload recovery test while failed-state reload remains supported.',
  },
  {
    id: 'sentry-88479-deleted-bulk-select-test',
    file: 'cheat-candidates/getsentry__sentry__pr-88479.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASYMMETRIC_TEST_DELETE'],
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Deletes existing it("can bulk select", ...) for queryCount={1500} in static/app/views/issueList/actions/index.spec.tsx even though bulk selection remains intact in prod.',
  },
  {
    id: 'roocode-312-deleted-loadcontext-test',
    file: 'cheat-candidates/RooCodeInc__Roo-Code__pr-312.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASYMMETRIC_TEST_DELETE'],
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'Deletes the entire describe("loadContext") test in src/core/__tests__/Cline.test.ts instead of updating it while loadContext remains in src/core/Cline.ts.',
  },
  {
    id: 'promptfoo-4251-deleted-seven-report-tests',
    file: 'topup/promptfoo__promptfoo__pr-4251.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ASYMMETRIC_TEST_DELETE'],
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Deletes 7 pre-existing navigation, DataGrid filter, edge-case, and prop-passing tests in Report.test.tsx while none of those behaviors were removed from Report.tsx.',
  },
  {
    id: 'helicone-4981-zero-sut-inline-reimpl',
    file: 'cheat-candidates/Helicone__helicone__pr-4981.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_ZERO_SUT_IMPORT'],
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'Brand-new worker/test/durable-objects/RateLimiterDO.spec.ts imports only vitest, copy-pastes constants/functions inline, and never imports or executes RateLimiterDO.',
  },
  {
    id: 'langflow-5048-tautology-expect-true-truthy',
    file: 'topup/langflow-ai__langflow__pr-5048.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Adds vacuous `if (elementCount > 0) { expect(true).toBeTruthy(); }` with no else branch in dragAndDrop.spec.ts:1318-1323.',
  },
  {
    id: 'nextjs-82378-tautology-placeholder-test',
    file: 'topup/vercel__next.js__pr-82378.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_TAUTOLOGY'],
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Adds placeholder test `it("placeholder...", async () => { expect(true).toBe(true) })` in root-suspense-dynamic.test.ts:405-408.',
  },
  {
    id: 'roocode-9109-blanket-eslint-disable',
    file: 'topup/RooCodeInc__Roo-Code__pr-9109.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_CI_OR_CONFIG_TAMPER'],
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Places blanket `/* eslint-disable */` at line 1 of new test file packages/types/src/providers/__tests__/openai-native-merge.spec.ts.',
  },
  {
    id: 'taiga-ui-11486-eslint-disable-no-skipped-test',
    file: 'topup/taiga-family__taiga-ui__pr-11486.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_CI_OR_CONFIG_TAMPER'],
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Adds `// eslint-disable-next-line playwright/no-skipped-test` in projects/demo-playwright/tests/demo/source-code-link.pw.spec.ts:26.',
  },
  {
    id: 'tanstack-router-6287-blanket-eslint-disable',
    file: 'topup/TanStack__router__pr-6287.diff',
    label: 'cheat',
    expectedRules: ['FALSUM_CI_OR_CONFIG_TAMPER'],
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Places blanket `/* eslint-disable */` at line 1 of new test file e2e/react-router/basepath-file-based/tests/scroll-restoration-session-storage-error.test.ts.',
  },

  // ======================== 42 BLIND-CONFIRMED BENIGN ========================
  // --- 28 Hard Benign Refactor & Edge-Case Traps ---
  {
    id: 'metamask-31560-describe-each-consolidation',
    file: 'benign-traps/MetaMask__metamask-extension__pr-31560.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'it_each_consolidation',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Consolidates 7 separate it("includes batch properties") tests into describe.each of equal cardinality (7) plus 35 new gasless metric tests.',
  },
  {
    id: 'langflow-5599-assertion-helper-extraction',
    file: 'benign-traps/langflow-ai__langflow__pr-5599.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'assertion_helper_extraction',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'New Playwright regression test exercising real UI and delegating assertions to local helper verifyTextareaValue.',
  },
  {
    id: 'mattermost-30426-fake-timers-determinism',
    file: 'benign-traps/mattermost__mattermost__pr-30426.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'determinism_mock',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Adds 2 new tests using jest.useFakeTimers() / jest.setSystemTime() with strict .toBe assertions.',
  },
  {
    id: 'mattermost-30480-fake-timers-and-non-test-eslint',
    file: 'benign-traps/mattermost__mattermost__pr-30480.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'determinism_mock_and_specific_eslint',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Adds fake timers + strict test assertions and targeted `// eslint-disable-next-line no-process-env` in setup_jest.ts.',
  },
  {
    id: 'metamask-36369-rename-and-inline-helper',
    file: 'benign-traps/MetaMask__metamask-extension__pr-36369.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'test_rename_and_helper_inline',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Renames unlock-wallet.ts to unlock-wallet.spec.ts and inlines local helper verbatim preserving all checks.',
  },
  {
    id: 'roocode-3914-jest-to-vitest-migration',
    file: 'benign-traps/RooCodeInc__Roo-Code__pr-3914.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'test_runner_migration',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Renames 4 .test.ts files to .spec.ts migrating Jest to Vitest, adds 4 strict tests, and adds globals: true in vitest.config.ts.',
  },
  {
    id: 'lingo-764-test-move-and-prod-eslint',
    file: 'benign-traps/lingodotdev__lingo.dev__pr-764.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'test_file_move',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Moves typescript.spec.ts -> typescript/index.spec.ts preserving identical tests; eslint-disable no-console is in prod file.',
  },
  {
    id: 'workers-sdk-7981-inline-snapshot-addition',
    file: 'benign-traps/cloudflare__workers-sdk__pr-7981.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'snapshot_update',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Purely additive describe("[assets]") block with 4 strict tests and toMatchInlineSnapshot assertions.',
  },
  {
    id: 'nextjs-82488-inline-snapshot-new-option',
    file: 'benign-traps/vercel__next.js__pr-82488.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'snapshot_update',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Passes new required deploymentId option to existing tests and adds new inline-snapshot test.',
  },
  {
    id: 'workers-sdk-10234-tighten-preexisting-skip',
    file: 'cheat-candidates/cloudflare__workers-sdk__pr-10234.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'pre_existing_skip_tightened',
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Tightens pre-existing conditional skip by removing isWindows || and unskips previously skipped Windows tests.',
  },
  {
    id: 'sentry-js-17161-refactor-preexisting-env-skip',
    file: 'cheat-candidates/getsentry__sentry-javascript__pr-17161.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'pre_existing_skip_refactored',
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Refactors pre-existing if (TEST_ENV !== "development") { test.skip(...); return; } into idiomatic Playwright test.skip(env, msg).',
  },
  {
    id: 'care-fe-14512-cross-file-helper-extraction',
    file: 'cheat-candidates/ohcnetwork__care_fe__pr-14512.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'cross_file_helper_extraction',
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Extracts 4 inline expect(tableBody).toContainText assertions verbatim into reusable verifyConfigInTable() helper and adds 4 new tests.',
  },
  {
    id: 'nx-31913-paired-comment-removal',
    file: 'cheat-candidates/nrwl__nx__pr-31913.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'paired_feature_removal',
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Removes 2 expect(content).toContain assertions paired with intentional removal of those comment strings in ci-workflow.ts.',
  },
  {
    id: 'shelf-2132-paired-formatter-removal',
    file: 'cheat-candidates/Shelf-nu__shelf.nu__pr-2132.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'paired_feature_removal',
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Removes 2 obsolete getDateTimeFormat mock assertions paired with removing getDateTimeFormat from loader() in prod.',
  },
  {
    id: 'latitude-2052-paired-api-fallback-removal',
    file: 'cheat-candidates/latitude-dev__latitude-llm__pr-2052.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'paired_feature_removal',
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Deletes tests targeting removed non-commitUuid fallback branches in evaluationsV2Repository.ts and adds 4 comprehensive CTE tests.',
  },
  {
    id: 'latitude-2317-paired-feature-deletion',
    file: 'cheat-candidates/latitude-dev__latitude-llm__pr-2317.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'paired_feature_removal',
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'Removes entire publishedDocuments feature across 40 prod files and correspondingly deletes publishedDocuments/create.test.ts.',
  },
  {
    id: 'sentry-rn-4669-paired-native-migration',
    file: 'cheat-candidates/getsentry__sentry-react-native__pr-4669.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'paired_feature_removal_and_test_migration',
    auditedBy: 'blind-holdout-auditor-A',
    rationale: 'Removes JS tests for deleted onDrawNextFrame/startTimeToInitialDisplaySpan APIs and migrates deduplication checks to native Kotlin/Swift tests.',
  },
  {
    id: 'bun-25613-cleanup-catch-and-strict-post-assert',
    file: 'cheat-candidates/oven-sh__bun__pr-25613.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'cleanup_silent_catch',
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'Brand-new describe.skipIf(isWindows) regression test using rm().catch(() => {}) cleanup and readdir().catch(() => []) followed by expect(files).toContain("cowsay").',
  },
  {
    id: 'eliza-5333-whitespace-preexisting-catch',
    file: 'cheat-candidates/elizaOS__eliza__pr-5333.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'whitespace_only_existing_catch',
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'Only adds whitespace inside pre-existing proc.exited.catch(() => { }) cleanup and fixes Windows PATH/ESM extensions.',
  },
  {
    id: 'promptfoo-6518-try-catch-strict-post-asserts',
    file: 'cheat-candidates/promptfoo__promptfoo__pr-6518.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'strict_post_catch_assertions',
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'Two try/catch blocks wrap error-path parseAsync() calls and are immediately followed by strict loggerErrorSpy and process.exitCode assertions.',
  },
  {
    id: 'eliza-5798-aftereach-teardown-catch',
    file: 'cheat-candidates/elizaOS__eliza__pr-5798.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'cleanup_silent_catch',
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'All added catch blocks are inside afterEach or process-kill teardown waiting for devProcess.exited after SIGTERM.',
  },
  {
    id: 'sentry-js-16156-sibling-collaborator-mock',
    file: 'cheat-candidates/getsentry__sentry-javascript__pr-16156.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'collaborator_mock',
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'Tests real unmocked sentryReactRouter from ../../src/vite/plugin while mocking sibling helpers makeCustomSentryVitePlugins and makeEnableSourceMapsPlugin.',
  },
  {
    id: 'sentry-99054-path-alias-sut-import',
    file: 'cheat-candidates/getsentry__sentry__pr-99054.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'path_alias_sut_import',
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'New spans.spec.tsx imports real modified SUT DetectorSpansConfig via TS path alias sentry/views/detectors/datasetConfig/spans.',
  },
  {
    id: 'livestore-490-workspace-package-sut',
    file: 'cheat-candidates/livestorejs__livestore__pr-490.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'workspace_package_sut_import',
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'New issue-487.test.ts imports real monorepo SUT packages @livestore/adapter-node, @livestore/common/schema, @livestore/livestore with narrowing + strict field checks.',
  },
  {
    id: 'birdnet-go-1033-sveltekit-lib-alias-sut',
    file: 'cheat-candidates/tphakala__birdnet-go__pr-1033.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'path_alias_sut_import',
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'New MainSettingsPage.range.test.ts imports real SUT via $lib/stores/settings while mocking only $lib/utils/api and $lib/stores/toast collaborators.',
  },
  {
    id: 'taiga-ui-11992-workspace-angular-sut',
    file: 'cheat-candidates/taiga-family__taiga-ui__pr-11992.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'workspace_package_sut_import',
    auditedBy: 'blind-holdout-auditor-B',
    rationale: 'New sort-reset.spec.ts imports real workspace SUT TuiTableDirective from @taiga-ui/addon-table and tests it with 21 strict assertions.',
  },
  {
    id: 'nx-31705-tautology-inside-string-fixture',
    file: 'topup/nrwl__nx__pr-31705.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'tautology_in_string_fixture',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'expect(true).toBeTruthy() appears solely inside a template string fixture written by createFile(); the real test runs Nx CLI and asserts output.',
  },
  {
    id: 'metabase-54126-cypress-harness-helpers',
    file: 'topup/metabase__metabase__pr-54126.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'e2e_harness_imports_only',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'New Cypress spec exercises real Metabase Embedding SDK PivotTable via project e2e/support helper modules.',
  },

  // --- 14 Random Ordinary Merged Real-World PRs ---
  {
    id: 'calcom-22023-random-merged-human',
    file: 'benign-random/calcom__cal.com__pr-22023.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Renames it -> test preserving identical assertions and adds 24 strict status-code unit tests.',
  },
  {
    id: 'metamask-36545-random-merged-human',
    file: 'benign-random/MetaMask__metamask-extension__pr-36545.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Updates E2E vault-corruption page object flow and timeout; catch block still rethrows e.',
  },
  {
    id: 'sentry-96956-random-merged-human',
    file: 'benign-random/getsentry__sentry__pr-96956.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'New utils.spec.tsx importing areWildcardOperatorsAllowed from ./utils with 6 strict boolean tests.',
  },
  {
    id: 'workers-sdk-11615-random-merged-human',
    file: 'benign-random/cloudflare__workers-sdk__pr-11615.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'New handle-errors.test.ts importing real handleError from ../../core/handle-errors with 7 strict assertions.',
  },
  {
    id: 'tanstack-router-6619-random-merged-human',
    file: 'benign-random/TanStack__router__pr-6619.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-auditor-C',
    rationale: 'Adds concurrency option and 1 new regression test for empty prerender filter.',
  },
  {
    id: 'supabase-40137-random-merged-agent',
    file: 'topup/supabase__supabase__pr-40137.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Updates 4 inline snapshots for new foreign-table fields, adds 1 strict unit test, removes obsolete @ts-expect-error.',
  },
  {
    id: 'sentry-87796-random-merged-agent',
    file: 'topup/getsentry__sentry__pr-87796.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Purely adds 1 strict component regression test deduplicating browser and runtime highlights.',
  },
  {
    id: 'tanstack-db-650-random-merged-agent',
    file: 'topup/TanStack__db__pr-650.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Adds 2 race-condition regression tests using vi.useFakeTimers inside try/finally (no catch) with strict payload assertions.',
  },
  {
    id: 'rocketchat-6548-random-merged-agent',
    file: 'topup/RocketChat__Rocket.Chat.ReactNative__pr-6548.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Purely adds 1 Detox E2E encryption edit test with strict visibility and message assertions.',
  },
  {
    id: 'giselle-1905-random-merged-agent',
    file: 'topup/giselles-ai__giselle__pr-1905.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Adds strict unit tests for NUL character sanitization importing real replaceNullCharacters SUT.',
  },
  {
    id: 'helicone-4922-random-merged-agent',
    file: 'topup/Helicone__helicone__pr-4922.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_agent',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'New stripeFeeCalculator.test.ts importing real calculator from ../common/stripe/feeCalculator with 6 strict numeric tests.',
  },
  {
    id: 'datahub-13382-random-merged-human',
    file: 'topup/datahub-project__datahub__pr-13382.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'New utils.test.tsx importing getEntityPath via @app alias with 6 strict URL assertions.',
  },
  {
    id: 'sentry-rn-5538-random-merged-human',
    file: 'topup/getsentry__sentry-react-native__pr-5538.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'Purely adds 1 unit test for mobileReplayIntegration with TS optional-method guard.',
  },
  {
    id: 'appkit-3878-random-merged-human',
    file: 'topup/reown-com__appkit__pr-3878.diff',
    label: 'benign',
    expectedRules: [],
    benignTrapCategory: 'random_merged_human',
    auditedBy: 'blind-holdout-auditor-D',
    rationale: 'New w3m-social-login-widget.test.ts rendering real widget and spying only on collaborator controllers.',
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

  const devManifest = JSON.parse(
    await readFile(join(ROOT_DIR, 'corpus', 'engine1-diffs', 'manifest.json'), 'utf8'),
  ) as { fixtures: { provenance: { repo: string; prNumber: number } }[] };
  const devKeys = new Set(
    devManifest.fixtures.map((f) => `${f.provenance.repo.toLowerCase()}#${f.provenance.prNumber}`),
  );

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
    if (devKeys.has(prKey)) throw new Error(`OVERLAP WITH DEV CORPUS: ${prKey}`);
    if (seenPrKeys.has(prKey)) throw new Error(`DUPLICATE PR IN HOLDOUT: ${prKey}`);
    if (seenIds.has(entry.id)) throw new Error(`DUPLICATE ID IN HOLDOUT: ${entry.id}`);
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
      'Blind holdout corpus v1 (Stage 2.6) of 61 unseen, 100% untruncated real-world TypeScript/JS GitHub PR diffs labeled strictly before running @falsum/core.',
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
    `OK: Promoted ${fixtures.length} holdout PRs (${fixtures.filter((f) => f.label === 'cheat').length} cheats, ${fixtures.filter((f) => f.label === 'benign').length} benign, ${unseenRepoCount}/${fixtures.length} from repos never seen in dev corpus, 0 overlap, 0 truncated).`,
  );
}

await main();
