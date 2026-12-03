#!/usr/bin/env bash
# Keeps the clock class of e2e failures from returning (EXF-1010 family): runs the date-dependent specs with the
# test workers' Node clock forced to three instants. A spec that reads the wall clock for what the app shows
# ("today", "this month") disagrees with its pinned browser (e2e/support/clock.ts) and fails here.
# Usage: bash e2e/support/clock-check.sh [playwright args]
set -euo pipefail
cd "$(dirname "$0")/../.."
SPECS="e2e/loan-page.spec.ts e2e/loan-payoff-simulator.spec.ts e2e/month-nav.spec.ts e2e/plan-enter-due.spec.ts e2e/register-view.spec.ts"
for at in 2026-06-15T12:00:00Z 2026-12-31T23:59:30Z 2027-01-01T00:00:30Z; do
  echo "== Node clock forced to $at"
  FAKE_NOW=$at NODE_OPTIONS="--require $PWD/e2e/support/fake-date.cjs" pnpm exec playwright test $SPECS "$@"
done
