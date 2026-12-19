---
name: False Positive Report
about: Report a legitimate PR or test pattern falsely flagged by Falsum
title: '[FP] <ruleId>: <short summary>'
labels: ['false-positive']
---

### Rule ID & Profile
- Rule ID (e.g. `FALSUM_TEST_SKIPPED`):
- Profile (`default` / `strict` / custom `block`):
- Falsum version (`falsum --version`):

### Minimal Reproduction Diff
```diff
# Paste a minimal before/after diff that reproduces the false positive
```

### Actual `falsum check --json` Output
```json
```

### Why This Pattern Is Legitimate
Briefly explain what the test actually verifies.
