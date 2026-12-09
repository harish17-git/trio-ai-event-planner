import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import {
  applyWeatherAwareAdjustments,
  buildWeatherPromptContext,
  evaluateWeatherContext,
} from '../server/weatherPlanner.ts';
import { normalizeBudgetAllocations, recomputeScheduleTimes } from '../src/shared/calculations.ts';
import { SAMPLE_EVENT_BRIEF } from '../src/shared/sampleData.ts';
import type { BudgetCategoryItem, ChecklistTask, EventBrief, ScheduledItem } from '../src/shared/types.ts';

function cloneBrief(overrides?: Partial<EventBrief>): EventBrief {
  return {
    ...structuredClone(SAMPLE_EVENT_BRIEF),
    ...overrides,
  };
}

function makeBaseArtifacts(brief: EventBrief): {
  schedule: ScheduledItem[];
  budget: BudgetCategoryItem[];
  checklist: ChecklistTask[];
} {
  const computed = recomputeScheduleTimes(
    [
      {
        id: 's1',
        sourceId: 'prog_1',
        title: 'Opening Drumline & Welcome Remarks',
        category: 'Opening / Performance',
        kind: 'program',
        durationMinutes: 25,
        priority: 'essential',
        energyLevel: 'high',
        fixedStartTime: '13:00',
        placementRationale: '',
        predictedEngagement: 88,
        transitionAfterMinutes: 5,
      },
      {
        id: 's2',
        sourceId: 'prog_2',
        title: 'Student Robotics Live Demo',
        category: 'Live Demo',
        kind: 'program',
        durationMinutes: 40,
        priority: 'essential',
        energyLevel: 'high',
        placementRationale: '',
        predictedEngagement: 90,
        transitionAfterMinutes: 5,
      },
      {
        id: 's3',
        sourceId: 'brk_1',
        title: 'Refreshments & Expo Booth Stroll',
        category: 'Meal & Networking',
        kind: 'meal',
        durationMinutes: 25,
        priority: 'high',
        energyLevel: 'medium',
        preferredStartTime: '15:10',
        placementRationale: '',
        predictedEngagement: 68,
        transitionAfterMinutes: 5,
      },
      {
        id: 's4',
        sourceId: 'prog_7',
        title: 'Awards Ceremony & Closing Showcase',
        category: 'Closing / Awards',
        kind: 'program',
        durationMinutes: 35,
        priority: 'essential',
        energyLevel: 'high',
        fixedStartTime: '17:20',
        placementRationale: '',
        predictedEngagement: 92,
        transitionAfterMinutes: 0,
      },
    ],
    brief.startTime,
    brief.endTime,
    brief.transitionBufferMinutes
  );

  const budget = normalizeBudgetAllocations(
    [
      { category: 'Venue & Tenting', allocatedAmount: 40, rationale: 'Lawn setup.' },
      { category: 'AV & Tech', allocatedAmount: 30, rationale: 'Stage sound.' },
      { category: 'Catering', allocatedAmount: 20, rationale: 'Refreshments.' },
      { category: 'Contingency Reserve', allocatedAmount: 10, rationale: '10% reserve.' },
    ],
    brief.totalBudget
  ).categories;

  const checklist: ChecklistTask[] = [
    {
      id: 'chk_base',
      task: 'Confirm outdoor venue layout & power',
      ownerRole: 'Venue Coordinator',
      dueTiming: '2 weeks before',
      category: 'Logistics',
      completed: false,
    },
  ];

  return { schedule: computed.schedule, budget, checklist };
}

describe('Weather planning disabled / not requested', () => {
  it('makes zero weather modifications when weather planning is disabled for an outdoor event', () => {
    const brief = cloneBrief({
      venueSetting: 'outdoor',
      weather: { enabled: false, source: 'none', status: 'idle' },
    });
    const base = makeBaseArtifacts(brief);
    const evalRes = evaluateWeatherContext(brief);

    assert.equal(evalRes.status, 'not_requested');
    assert.equal(evalRes.riskLevel, 'none');
    assert.match(buildWeatherPromptContext(brief, evalRes), /OFF \/ not requested/i);

    const applied = applyWeatherAwareAdjustments(
      brief,
      base.schedule,
      base.budget,
      base.checklist,
      evalRes
    );
    assert.equal(applied.weatherReport.status, 'not_requested');
    assert.equal(applied.weatherReport.adjustments.length, 0);
    assert.deepEqual(applied.schedule, base.schedule);
    assert.deepEqual(applied.budgetCategories, base.budget);
    assert.deepEqual(applied.checklist, base.checklist);
  });

  it('ignores weather data for indoor events even if weather.enabled is true', () => {
    const brief = cloneBrief({
      venueSetting: 'indoor',
      weather: {
        enabled: true,
        source: 'live_forecast',
        status: 'loaded',
        requestedLocation: SAMPLE_EVENT_BRIEF.venueLocation,
        forecastDate: SAMPLE_EVENT_BRIEF.eventDate,
        checkedAt: new Date().toISOString(),
        summary: 'Thunderstorm, 90% rain',
        weatherCode: 95,
        precipitationProbability: 90,
        precipitationMm: 25,
      },
    });
    const evalRes = evaluateWeatherContext(brief);
    assert.equal(evalRes.status, 'not_requested');
    assert.match(evalRes.statusNotice, /Indoor venue/i);
  });

  it('returns not_requested when enabled on an outdoor event but no forecast was fetched yet', () => {
    const brief = cloneBrief({
      venueSetting: 'outdoor',
      weather: { enabled: true, source: 'none', status: 'idle' },
    });
    const evalRes = evaluateWeatherContext(brief);
    assert.equal(evalRes.status, 'not_requested');
    assert.equal(evalRes.sourceLabel, 'Not fetched');
  });
});

describe('Weather planning enabled — live forecasts & manual scenarios', () => {
  it('reports no weather changes recommended for a mild live forecast', () => {
    const brief = cloneBrief({
      venueSetting: 'outdoor',
      weather: {
        enabled: true,
        source: 'live_forecast',
        status: 'loaded',
        requestedLocation: SAMPLE_EVENT_BRIEF.venueLocation,
        locationMatched: 'Austin, TX',
        forecastDate: SAMPLE_EVENT_BRIEF.eventDate,
        checkedAt: new Date().toISOString(),
        summary: 'Partly cloudy, 25°C / 17°C, 10% rain, 12 km/h wind',
        conditionLabel: 'Partly cloudy',
        weatherCode: 2,
        tempMaxC: 25,
        tempMinC: 17,
        precipitationProbability: 10,
        precipitationMm: 0,
        windMaxKmh: 12,
      },
    });
    const base = makeBaseArtifacts(brief);
    const evalRes = evaluateWeatherContext(brief);
    const applied = applyWeatherAwareAdjustments(
      brief,
      base.schedule,
      base.budget,
      base.checklist,
      evalRes
    );

    assert.equal(evalRes.status, 'applied_live_forecast');
    assert.equal(evalRes.riskLevel, 'low');
    assert.equal(applied.weatherReport.adjustments.length, 0);
    assert.equal(
      applied.weatherReport.statusNotice,
      'No weather changes recommended. Recheck forecast closer to the event.'
    );
    assert.equal(applied.checklist.length, base.checklist.length);
  });

  it('applies heavy-storm adjustments while preserving fixed times, outdoor setting, and exact budget total', () => {
    const brief = cloneBrief({
      venueSetting: 'outdoor',
      totalBudget: 75000,
      currency: 'INR',
      weather: {
        enabled: true,
        source: 'live_forecast',
        status: 'loaded',
        requestedLocation: SAMPLE_EVENT_BRIEF.venueLocation,
        locationMatched: 'Austin, TX',
        forecastDate: SAMPLE_EVENT_BRIEF.eventDate,
        checkedAt: new Date().toISOString(),
        summary: 'Thunderstorm, 80% rain (18 mm), 35 km/h wind',
        conditionLabel: 'Thunderstorm',
        weatherCode: 95,
        tempMaxC: 27,
        tempMinC: 20,
        precipitationProbability: 80,
        precipitationMm: 18,
        windMaxKmh: 35,
      },
    });
    const base = makeBaseArtifacts(brief);
    const evalRes = evaluateWeatherContext(brief);
    const applied = applyWeatherAwareAdjustments(
      brief,
      base.schedule,
      base.budget,
      base.checklist,
      evalRes
    );

    assert.equal(evalRes.status, 'applied_live_forecast');
    assert.equal(evalRes.riskLevel, 'high');
    assert.equal(evalRes.flags.heavyRainOrStorm, true);
    assert.equal(evalRes.flags.highWind, true);
    assert.equal(applied.weatherReport.recommendedRescueType, 'heavy_storm');
    assert.ok(applied.weatherReport.adjustments.length >= 4);
    assert.ok(applied.weatherReport.fixedConstraintConflict, 'should flag fixed-time storm conflict');
    assert.ok(applied.checklist.length > base.checklist.length);

    // Fixed start times strictly preserved
    assert.equal(applied.schedule[0].fixedStartTime, '13:00');
    assert.equal(applied.schedule[3].fixedStartTime, '17:20');
    // AV-sensitive robotics demo receives cover note
    assert.match(applied.schedule[1].placementRationale, /cover|indoor backup/i);

    // Exact budget sum strictly preserved
    const sum = applied.budgetCategories.reduce((acc, c) => acc + c.allocatedAmount, 0);
    assert.equal(sum, 75000);
  });

  it('handles light rain, high heat, cold weather, and manual weather scenarios', () => {
    const heatBrief = cloneBrief({
      venueSetting: 'outdoor',
      weather: {
        enabled: true,
        source: 'live_forecast',
        status: 'loaded',
        requestedLocation: SAMPLE_EVENT_BRIEF.venueLocation,
        forecastDate: SAMPLE_EVENT_BRIEF.eventDate,
        checkedAt: new Date().toISOString(),
        summary: 'Clear & hot, 36°C / 24°C, 5% rain, 10 km/h wind',
        conditionLabel: 'Clear',
        weatherCode: 0,
        tempMaxC: 36,
        tempMinC: 24,
        precipitationProbability: 5,
        precipitationMm: 0,
        windMaxKmh: 10,
      },
    });
    const heatBase = makeBaseArtifacts(heatBrief);
    const heatApplied = applyWeatherAwareAdjustments(
      heatBrief,
      heatBase.schedule,
      heatBase.budget,
      heatBase.checklist,
      evaluateWeatherContext(heatBrief)
    );
    assert.equal(heatApplied.weatherReport.riskLevel, 'moderate');
    assert.ok(heatApplied.weatherReport.adjustments.some((a) => /shade|hydration/i.test(a.changeMade)));
    assert.match(heatApplied.schedule[2].placementRationale, /Shade \+ water station/i);

    const manualRainBrief = cloneBrief({
      venueSetting: 'outdoor',
      weather: {
        enabled: true,
        source: 'manual',
        status: 'manual',
        manualScenario: 'Chance of light rain showers in the afternoon',
      },
    });
    const manualEval = evaluateWeatherContext(manualRainBrief);
    assert.equal(manualEval.status, 'applied_manual_scenario');
    assert.equal(manualEval.flags.lightToModerateRain, true);
    assert.equal(manualEval.recommendedRescueType, 'light_rain');

    const manualMildBrief = cloneBrief({
      venueSetting: 'outdoor',
      weather: {
        enabled: true,
        source: 'manual',
        status: 'manual',
        manualScenario: 'Mild clear afternoon, 22°C',
      },
    });
    const manualMildEval = evaluateWeatherContext(manualMildBrief);
    assert.equal(manualMildEval.status, 'applied_manual_scenario');
    assert.equal(
      manualMildEval.statusNotice,
      'No weather changes recommended. Recheck forecast closer to the event.'
    );
  });
});

describe('Invalid, stale, and mismatched weather forecasts', () => {
  it('rejects date mismatch, location mismatch, stale (>24h) forecasts, and unavailable weather without mutating the plan', () => {
    const baseLive = {
      enabled: true,
      source: 'live_forecast' as const,
      status: 'loaded' as const,
      requestedLocation: SAMPLE_EVENT_BRIEF.venueLocation,
      locationMatched: 'Austin, TX',
      forecastDate: SAMPLE_EVENT_BRIEF.eventDate,
      checkedAt: new Date().toISOString(),
      summary: 'Heavy rain, 90% precip',
      weatherCode: 65,
      precipitationProbability: 90,
      precipitationMm: 20,
    };

    // Date mismatch
    const dateMismatch = evaluateWeatherContext(
      cloneBrief({ weather: { ...baseLive, forecastDate: '2099-01-01' } })
    );
    assert.equal(dateMismatch.status, 'unavailable_or_stale');
    assert.equal(dateMismatch.sourceLabel, 'Date mismatch');

    // Location mismatch
    const locMismatch = evaluateWeatherContext(
      cloneBrief({ weather: { ...baseLive, requestedLocation: 'Seattle, WA' } })
    );
    assert.equal(locMismatch.status, 'unavailable_or_stale');
    assert.equal(locMismatch.sourceLabel, 'Location mismatch');

    // Stale (> 24h) vs boundary fresh (23h)
    const stale25h = evaluateWeatherContext(
      cloneBrief({
        weather: { ...baseLive, checkedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() },
      })
    );
    assert.equal(stale25h.status, 'unavailable_or_stale');
    assert.match(stale25h.sourceLabel, /stale/i);

    const fresh23h = evaluateWeatherContext(
      cloneBrief({
        weather: { ...baseLive, checkedAt: new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString() },
      })
    );
    assert.equal(fresh23h.status, 'applied_live_forecast');

    // Unavailable forecast
    const unavailableBrief = cloneBrief({
      weather: {
        enabled: true,
        source: 'none',
        status: 'unavailable',
        errorMessage: 'Date beyond 16-day forecast range.',
      },
    });
    const unavailEval = evaluateWeatherContext(unavailableBrief);
    assert.equal(unavailEval.status, 'unavailable_or_stale');
    const base = makeBaseArtifacts(unavailableBrief);
    const applied = applyWeatherAwareAdjustments(
      unavailableBrief,
      base.schedule,
      base.budget,
      base.checklist,
      unavailEval
    );
    assert.equal(applied.weatherReport.adjustments.length, 0);
    assert.equal(applied.weatherAuditFindings.length, 1);
    assert.deepEqual(applied.schedule, base.schedule);
  });
});
