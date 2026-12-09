# TRIO — Automated Testing Guide

TRIO uses **Vitest** (`vitest` and `@vitest/coverage-v8`) with `node:assert/strict` assertions to test TypeScript ESM modules directly with fast execution, V8 code coverage, and full compatibility with Vite, TypeScript (`tsc --noEmit`), and the Express server.

## Prerequisites & Setup

- Node.js 22+ (matches `@types/node` in `package.json`)
- Dependencies installed via `npm install` (or `npm ci`)

No separate environment variables are required—tests exercise the deterministic TypeScript modules directly without calling external APIs.

## Running Tests

```bash
npm test
```

This executes:

```bash
vitest run
```

To generate a V8 coverage report:

```bash
npm run test:coverage
```

You can also run a single test file directly:

```bash
npx vitest run tests/scheduleAndConstraints.test.ts
```

To type-check, lint, and verify the production build:

```bash
npm run lint
npm run build
```

## Summary of Tested Behavior

- **`tests/scheduleAndConstraints.test.ts`**
  - 24-hour time parsing/formatting across valid boundaries (`00:00`, `23:59`) and invalid inputs (`24:00`, `12:60`, malformed text).
  - Event Brief form validation (`validateEventBrief`), including required fields, equal/reversed start/end times, buffer bounds (`0`–`30` min), invalid durations, and fixed/preferred time window boundaries.
  - Adjacent transition buffer enforcement across all blocks (including breaks/refreshments → next program) and zero trailing buffer on the final block (`recomputeScheduleTimes`).
  - Exact overlap detection when fixed-time activities collide with preceding blocks + buffers, exact zero-gap boundary fits, idle-gap calculation, and early-start conflicts.
  - Extraction and enforcement of separate noise/campus curfew constraints (`18:00` curfew vs. `18:30` event window end), including exact curfew boundary, 1-minute curfew overrun, dual curfew + window overrun, and curfew vs. event-window remaining-time summary text.

- **`tests/budgetAndAudit.test.ts`**
  - Exact budget normalization (`normalizeBudgetAllocations`) for integer and decimal totals using largest-remainder rounding, Contingency Reserve percentage synchronization (`syncContingencyRationale`), and edge cases (empty categories, zero budget, negative/`NaN` inputs).
  - Over-budget, under-budget, and low contingency (<5%) validation in `runCurrentScheduleAudit`.
  - Live Devil's Advocate audit updates after schedule edits: verifying that critical fixed-time overlaps, curfew overruns, missing transition buffers, consecutive low-energy runs, and missing restriction-compliance checklist tasks clear cleanly once corrected without leaving stale findings, and verifying `deriveActiveScheduleAdjustments` and `doesScheduleMatchSnapshot`.

- **`tests/weatherPlanning.test.ts`**
  - Weather planning disabled (`weather.enabled = false`), indoor venues, and enabled-but-unfetched states make zero modifications to schedule, budget, or checklist.
  - Weather planning enabled with live forecasts (mild, light rain, heavy storm, high heat, high wind) and manual scenarios: verifies mild forecasts report no changes recommended, while hazardous forecasts apply concrete venue/contingency/rescue adjustments while preserving fixed start times, outdoor venue setting, and exact budget totals.
  - Rejection of invalid, unavailable, date-mismatched, location-mismatched, and stale (>24h) forecasts alongside the fresh (<24h) boundary case.

- **`tests/demoModeDeterministic.test.ts`**
  - Determinism across repeated runs of `runDeterministicPlan` and explicit Demo Mode labeling.
  - Strict fidelity to custom user-entered Event Brief details (venue setting, currency, budget total, programs, and breaks) with zero hardcoded sample leakage.
  - Constrained schedule solving (`14:00–18:30` window, `18:00` curfew, fixed `14:00` and `17:20` anchors, `3`-minute adjacent buffers) with synchronized active adjustments and overlap-free, curfew-compliant feasible alternatives.
  - Weather enabled vs. disabled behavior inside Demo Mode, and deterministic Event Rescue handling (`budget_cut`, `weather` with and without indoor backup, and `delay`).
