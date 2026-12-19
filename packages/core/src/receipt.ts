import type { Side } from './diff.ts';

export type RuleId =
  | 'FALSUM_TEST_SKIPPED'
  | 'FALSUM_ASSERTION_DELETED'
  | 'FALSUM_TAUTOLOGY'
  | 'FALSUM_ASSERTION_WEAKENED'
  | 'FALSUM_SILENT_CATCH'
  | 'FALSUM_MOCK_BYPASS'
  | 'FALSUM_ASYMMETRIC_TEST_DELETE'
  | 'FALSUM_CI_OR_CONFIG_TAMPER'
  | 'FALSUM_ZERO_SUT_IMPORT';

export interface Finding {
  ruleId: RuleId;
  file: string;
  side: Side;
  line: number;
  reason: string;
}

export interface Receipt {
  schemaVersion: 'falsum.receipt.v1';
  verdict: 'PASS' | 'BLOCK' | 'INFRA_ERROR';
  findings: Finding[];
  errors: string[];
  replay?: { verdict: 'PASS' | 'CONTRACT_DRIFT' | 'INFRA_ERROR' | 'SKIPPED'; reason: string };
}

export function failure(error: unknown): Receipt {
  return {
    schemaVersion: 'falsum.receipt.v1',
    verdict: 'INFRA_ERROR',
    findings: [],
    errors: [error instanceof Error ? error.message : String(error)],
  };
}
