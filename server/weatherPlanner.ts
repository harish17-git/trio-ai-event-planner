import type {
  AuditFinding,
  BudgetCategoryItem,
  ChecklistTask,
  EventBrief,
  ScheduledItem,
  WeatherAdjustment,
  WeatherPlanReport,
} from '../src/shared/types.ts';
import { extractCurfewConstraint } from '../src/shared/calculations.ts';
import { formatCurrency } from '../src/shared/calculations.ts';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function isWeatherSensitiveItem(item: Pick<ScheduledItem, 'title' | 'category' | 'kind'>): boolean {
  if (item.kind !== 'program') return false;
  return /demo|band|music|film|screen|pitch|perform|robot|audio|stage|keynote|award|show|expo|tech/i.test(
    `${item.title} ${item.category}`
  );
}

export interface WeatherEvaluation {
  status: WeatherPlanReport['status'];
  sourceLabel: string;
  forecastLocation?: string;
  forecastDate?: string;
  forecastSummary?: string;
  riskLevel: WeatherPlanReport['riskLevel'];
  statusNotice: string;
  flags: {
    heavyRainOrStorm: boolean;
    lightToModerateRain: boolean;
    highHeat: boolean;
    highWind: boolean;
    coldWeather: boolean;
  };
  triggerDescriptions: {
    rain?: string;
    heat?: string;
    wind?: string;
    cold?: string;
  };
  recommendedRescueType?: 'light_rain' | 'heavy_storm' | 'extreme_heat_wind';
}

const MAX_FORECAST_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Evaluates EventBrief.weather strictly from the actual returned weather data or manual scenario.
 * Never invents weather values. Detects disabled, unavailable, stale (>24h), or date/location-mismatched forecasts.
 */
export function evaluateWeatherContext(brief: EventBrief): WeatherEvaluation {
  const weather = brief.weather;

  // 1. Optional & off: indoor venue or organizer did not enable weather planning
  if (brief.venueSetting !== 'outdoor' || !weather || !weather.enabled) {
    return {
      status: 'not_requested',
      sourceLabel: 'Not requested',
      riskLevel: 'none',
      statusNotice:
        brief.venueSetting === 'indoor'
          ? 'Indoor venue — no weather adjustments applied.'
          : 'Not requested — standard outdoor plan.',
      flags: {
        heavyRainOrStorm: false,
        lightToModerateRain: false,
        highHeat: false,
        highWind: false,
        coldWeather: false,
      },
      triggerDescriptions: {},
    };
  }

  // 2. Enabled, but organizer hasn't fetched or selected anything yet
  if (weather.source === 'none' && weather.status === 'idle') {
    return {
      status: 'not_requested',
      sourceLabel: 'Not fetched',
      riskLevel: 'none',
      statusNotice: 'No forecast fetched — standard outdoor plan.',
      flags: {
        heavyRainOrStorm: false,
        lightToModerateRain: false,
        highHeat: false,
        highWind: false,
        coldWeather: false,
      },
      triggerDescriptions: {},
    };
  }

  // 3. Explicit manual scenario selected by organizer
  if (weather.source === 'manual' && weather.manualScenario?.trim()) {
    const scenario = weather.manualScenario.trim();
    const heavyRainOrStorm = /high rain|heavy rain|storm|thunder|downpour/i.test(scenario);
    const lightToModerateRain =
      !heavyRainOrStorm && /light rain|moderate rain|chance of.*rain|drizzle|shower/i.test(scenario);
    const highHeat = /hot|heat|sunny.*shade|extreme heat/i.test(scenario);
    const highWind = /breezy|wind|gust/i.test(scenario);
    const coldWeather = /cold|chilly|freez/i.test(scenario);

    const hasAnyRisk =
      heavyRainOrStorm || lightToModerateRain || highHeat || highWind || coldWeather;
    const riskLevel: WeatherPlanReport['riskLevel'] = heavyRainOrStorm
      ? 'high'
      : lightToModerateRain || highHeat || highWind
        ? 'moderate'
        : coldWeather
          ? 'low'
          : 'low';

    const recommendedRescueType: WeatherEvaluation['recommendedRescueType'] = heavyRainOrStorm
      ? 'heavy_storm'
      : lightToModerateRain
        ? 'light_rain'
        : highHeat || highWind
          ? 'extreme_heat_wind'
          : undefined;

    return {
      status: 'applied_manual_scenario',
      sourceLabel: 'Manual scenario (not live)',
      forecastLocation: brief.venueLocation,
      forecastDate: brief.eventDate,
      forecastSummary: scenario,
      riskLevel,
      statusNotice: hasAnyRisk
        ? `Applied manual scenario for ${brief.eventDate}.`
        : 'No weather changes recommended. Recheck forecast closer to the event.',
      flags: {
        heavyRainOrStorm,
        lightToModerateRain,
        highHeat,
        highWind,
        coldWeather,
      },
      triggerDescriptions: {
        rain:
          heavyRainOrStorm || lightToModerateRain
            ? `Manual: ${scenario}`
            : undefined,
        heat: highHeat ? `Manual: ${scenario}` : undefined,
        wind: highWind ? `Manual: ${scenario}` : undefined,
        cold: coldWeather ? `Manual: ${scenario}` : undefined,
      },
      recommendedRescueType,
    };
  }

  // 4. Live forecast failed / unavailable
  if (weather.status === 'unavailable' || weather.source === 'none') {
    const reason =
      weather.errorMessage?.trim() || 'Forecast unavailable.';
    return {
      status: 'unavailable_or_stale',
      sourceLabel: 'Forecast unavailable',
      riskLevel: 'none',
      statusNotice: `${reason} Plan is not weather-aware.`,
      flags: {
        heavyRainOrStorm: false,
        lightToModerateRain: false,
        highHeat: false,
        highWind: false,
        coldWeather: false,
      },
      triggerDescriptions: {},
    };
  }

  // 5. Live forecast present — validate date match, location match, and freshness!
  if (weather.source === 'live_forecast') {
    if (!weather.summary?.trim()) {
      return {
        status: 'unavailable_or_stale',
        sourceLabel: 'Forecast incomplete',
        riskLevel: 'none',
        statusNotice: 'Forecast data incomplete — plan is not weather-aware.',
        flags: {
          heavyRainOrStorm: false,
          lightToModerateRain: false,
          highHeat: false,
          highWind: false,
          coldWeather: false,
        },
        triggerDescriptions: {},
      };
    }

    if (weather.forecastDate && weather.forecastDate !== brief.eventDate) {
      return {
        status: 'unavailable_or_stale',
        sourceLabel: 'Date mismatch',
        forecastLocation: weather.locationMatched,
        forecastDate: weather.forecastDate,
        forecastSummary: weather.summary,
        riskLevel: 'none',
        statusNotice: `Forecast is for ${weather.forecastDate}, not ${brief.eventDate}. Refresh on Event Brief.`,
        flags: {
          heavyRainOrStorm: false,
          lightToModerateRain: false,
          highHeat: false,
          highWind: false,
          coldWeather: false,
        },
        triggerDescriptions: {},
      };
    }

    if (
      weather.requestedLocation &&
      weather.requestedLocation.trim().toLowerCase() !== brief.venueLocation.trim().toLowerCase()
    ) {
      return {
        status: 'unavailable_or_stale',
        sourceLabel: 'Location mismatch',
        forecastLocation: weather.locationMatched,
        forecastDate: weather.forecastDate ?? brief.eventDate,
        forecastSummary: weather.summary,
        riskLevel: 'none',
        statusNotice: `Forecast is for "${weather.requestedLocation}", not "${brief.venueLocation}". Refresh on Event Brief.`,
        flags: {
          heavyRainOrStorm: false,
          lightToModerateRain: false,
          highHeat: false,
          highWind: false,
          coldWeather: false,
        },
        triggerDescriptions: {},
      };
    }

    if (weather.checkedAt) {
      const checkedMs = Date.parse(weather.checkedAt);
      if (!Number.isNaN(checkedMs) && Date.now() - checkedMs > MAX_FORECAST_AGE_MS) {
        return {
          status: 'unavailable_or_stale',
          sourceLabel: 'Forecast stale (>24h)',
          forecastLocation: weather.locationMatched,
          forecastDate: weather.forecastDate ?? brief.eventDate,
          forecastSummary: weather.summary,
          riskLevel: 'none',
          statusNotice: 'Forecast is over 24h old. Refresh on Event Brief.',
          flags: {
            heavyRainOrStorm: false,
            lightToModerateRain: false,
            highHeat: false,
            highWind: false,
            coldWeather: false,
          },
          triggerDescriptions: {},
        };
      }
    }

    // Valid, fresh, date- and location-matched live forecast — evaluate ONLY actual returned numbers!
    const code = weather.weatherCode ?? -1;
    const precipProb = weather.precipitationProbability ?? 0;
    const precipMm = weather.precipitationMm ?? 0;
    const tempMaxC = weather.tempMaxC;
    const tempMinC = weather.tempMinC;
    const windMaxKmh = weather.windMaxKmh ?? 0;
    const condition = weather.conditionLabel || weather.summary;

    const heavyRainOrStorm =
      code >= 95 || code === 65 || code === 82 || precipProb >= 65 || precipMm >= 10;
    const lightToModerateRain =
      !heavyRainOrStorm &&
      (precipProb >= 35 || (code >= 51 && code <= 81) || precipMm >= 1);
    const highHeat = typeof tempMaxC === 'number' && tempMaxC >= 32;
    const highWind = windMaxKmh >= 30;
    const coldWeather = typeof tempMinC === 'number' && tempMinC <= 10;

    const hasAnyRisk =
      heavyRainOrStorm || lightToModerateRain || highHeat || highWind || coldWeather;

    const riskLevel: WeatherPlanReport['riskLevel'] =
      heavyRainOrStorm || (highHeat && (tempMaxC ?? 0) >= 37) || windMaxKmh >= 45
        ? 'high'
        : lightToModerateRain || highHeat || highWind || coldWeather
          ? 'moderate'
          : 'low';

    const recommendedRescueType: WeatherEvaluation['recommendedRescueType'] = heavyRainOrStorm
      ? 'heavy_storm'
      : lightToModerateRain
        ? 'light_rain'
        : highHeat || highWind
          ? 'extreme_heat_wind'
          : undefined;

    const rainTrigger =
      heavyRainOrStorm || lightToModerateRain
        ? `${condition} — ${precipProb}% precipitation probability${precipMm > 0 ? ` (${precipMm} mm expected)` : ''} on ${weather.forecastDate ?? brief.eventDate}`
        : undefined;
    const heatTrigger = highHeat
      ? `Forecast high of ${tempMaxC}°C on ${weather.forecastDate ?? brief.eventDate}`
      : undefined;
    const windTrigger = highWind
      ? `Forecast wind gusts up to ${windMaxKmh} km/h on ${weather.forecastDate ?? brief.eventDate}`
      : undefined;
    const coldTrigger = coldWeather
      ? `Forecast low of ${tempMinC}°C on ${weather.forecastDate ?? brief.eventDate}`
      : undefined;

    return {
      status: 'applied_live_forecast',
      sourceLabel: 'Live forecast (Open-Meteo)',
      forecastLocation: weather.locationMatched || brief.venueLocation,
      forecastDate: weather.forecastDate ?? brief.eventDate,
      forecastSummary: weather.summary,
      riskLevel,
      statusNotice: hasAnyRisk
        ? `Forecast triggered outdoor adjustments below.`
        : 'No weather changes recommended. Recheck forecast closer to the event.',
      flags: {
        heavyRainOrStorm,
        lightToModerateRain,
        highHeat,
        highWind,
        coldWeather,
      },
      triggerDescriptions: {
        rain: rainTrigger,
        heat: heatTrigger,
        wind: windTrigger,
        cold: coldTrigger,
      },
      recommendedRescueType,
    };
  }

  return {
    status: 'not_requested',
    sourceLabel: 'Not requested',
    riskLevel: 'none',
    statusNotice: 'Normal event plan generated without weather-specific assumptions.',
    flags: {
      heavyRainOrStorm: false,
      lightToModerateRain: false,
      highHeat: false,
      highWind: false,
      coldWeather: false,
    },
    triggerDescriptions: {},
  };
}

/**
 * Formats structured weather context for Live Gemini prompts so Gemini sees the exact validated
 * forecast values (or explicit unavailability/off status) and never hallucinates weather conditions.
 */
export function buildWeatherPromptContext(brief: EventBrief, evaluation: WeatherEvaluation): string {
  if (evaluation.status === 'not_requested') {
    return 'Weather planning is OFF / not requested. Do NOT add weather-specific schedule changes or weather assumptions.';
  }
  if (evaluation.status === 'unavailable_or_stale') {
    return `Weather forecast is UNAVAILABLE or STALE (${evaluation.statusNotice}). Do NOT invent weather data or claim the plan is weather-aware.`;
  }
  return JSON.stringify(
    {
      status: evaluation.status,
      sourceLabel: evaluation.sourceLabel,
      location: evaluation.forecastLocation,
      eventDate: evaluation.forecastDate,
      summary: evaluation.forecastSummary,
      riskLevel: evaluation.riskLevel,
      detectedTriggers: evaluation.triggerDescriptions,
      rawMetrics:
        brief.weather.source === 'live_forecast'
          ? {
              conditionLabel: brief.weather.conditionLabel,
              tempMinC: brief.weather.tempMinC,
              tempMaxC: brief.weather.tempMaxC,
              precipitationProbability: brief.weather.precipitationProbability,
              precipitationMm: brief.weather.precipitationMm,
              windMaxKmh: brief.weather.windMaxKmh,
            }
          : { manualScenario: brief.weather.manualScenario },
      hardRule:
        'Use ONLY these exact values. Never invent weather numbers. Do NOT override fixedStartTime or the strict endTime curfew. If weather risk is low/mild, make NO weather-driven schedule changes.',
    },
    null,
    2
  );
}

/**
 * Applies concrete, traceable weather-driven adjustments across schedule notes/placement,
 * venue setup, preparation checklist, budget rationales (preserving exact budget totals!),
 * and Devil's Advocate audit findings.
 *
 * Strictly preserves:
 *  - All fixedStartTime anchors
 *  - Strict brief.endTime curfew
 *  - Exact brief.totalBudget parity
 *  - brief.venueSetting (does not silently rewrite indoor/outdoor)
 */
export function applyWeatherAwareAdjustments(
  brief: EventBrief,
  schedule: ScheduledItem[],
  budgetCategories: BudgetCategoryItem[],
  checklist: ChecklistTask[],
  evaluation: WeatherEvaluation
): {
  schedule: ScheduledItem[];
  budgetCategories: BudgetCategoryItem[];
  checklist: ChecklistTask[];
  weatherReport: WeatherPlanReport;
  weatherAuditFindings: AuditFinding[];
} {
  const nextSchedule = schedule.map((s) => ({ ...s }));
  const nextBudget = budgetCategories.map((b) => ({ ...b }));
  const nextChecklist = checklist.map((c) => ({ ...c }));
  const adjustments: WeatherAdjustment[] = [];
  const weatherAuditFindings: AuditFinding[] = [];

  // If weather planning is off or forecast is unavailable/stale, make ZERO weather modifications
  if (evaluation.status === 'not_requested' || evaluation.status === 'unavailable_or_stale') {
    if (evaluation.status === 'unavailable_or_stale') {
      weatherAuditFindings.push({
        id: makeId('find'),
        severity: 'suggestion',
        area: 'weather',
        issue: evaluation.statusNotice,
        recommendation:
          'Fetch a fresh forecast for your exact event date and location on Event Brief, or choose a manual weather scenario if outdoor contingency planning is needed.',
        status: 'noted',
      });
    }
    return {
      schedule: nextSchedule,
      budgetCategories: nextBudget,
      checklist: nextChecklist,
      weatherReport: {
        status: evaluation.status,
        sourceLabel: evaluation.sourceLabel,
        forecastLocation: evaluation.forecastLocation,
        forecastDate: evaluation.forecastDate,
        forecastSummary: evaluation.forecastSummary,
        riskLevel: evaluation.riskLevel,
        statusNotice: evaluation.statusNotice,
        adjustments: [],
      },
      weatherAuditFindings,
    };
  }

  const { heavyRainOrStorm, lightToModerateRain, highHeat, highWind, coldWeather } =
    evaluation.flags;
  const hasAnyRisk =
    heavyRainOrStorm || lightToModerateRain || highHeat || highWind || coldWeather;

  // Mild / clear forecast -> explicitly report that no weather-driven change was needed
  if (!hasAnyRisk) {
    return {
      schedule: nextSchedule,
      budgetCategories: nextBudget,
      checklist: nextChecklist,
      weatherReport: {
        status: evaluation.status,
        sourceLabel: evaluation.sourceLabel,
        forecastLocation: evaluation.forecastLocation,
        forecastDate: evaluation.forecastDate,
        forecastSummary: evaluation.forecastSummary,
        riskLevel: 'low',
        statusNotice: evaluation.statusNotice,
        adjustments: [],
      },
      weatherAuditFindings,
    };
  }

  const avSensitiveItems = nextSchedule.filter(isWeatherSensitiveItem);
  const avTitles = avSensitiveItems.slice(0, 4).map((i) => `"${i.title}"`).join(', ');
  const fixedItems = nextSchedule.filter((i) => Boolean(i.fixedStartTime));
  const fixedTitles = fixedItems.map((i) => `"${i.title}" (${i.fixedStartTime})`).join(', ');
  const breakItems = nextSchedule.filter((i) => i.kind !== 'program');

  let fixedConstraintConflict: string | undefined;

  // =========================================================================
  // A. HEAVY RAIN / STORM RISK (HIGH)
  // =========================================================================
  if (heavyRainOrStorm && evaluation.triggerDescriptions.rain) {
    const trigger = evaluation.triggerDescriptions.rain;

    for (const item of avSensitiveItems) {
      if (!item.placementRationale.toLowerCase().includes('covered') && !item.placementRationale.toLowerCase().includes('indoor backup')) {
        item.placementRationale = item.placementRationale.trim()
          ? `${item.placementRationale.trim()} Stage under cover / indoor backup.`
          : 'Stage under cover / indoor backup.';
      }
    }

    adjustments.push({
      id: makeId('wadj'),
      area: 'venue_setup',
      triggerCondition: trigger,
      changeMade: avSensitiveItems.length > 0
        ? `Move AV-sensitive items (${avTitles}) under waterproof canopy or indoor backup.`
        : 'Use waterproof canopy staging, AV covers, and indoor backup standby.',
      rationale: 'Protects live electronics and crowd safety from storm risk.',
    });

    const curfewInfo = extractCurfewConstraint(brief);
    const hardStopText = curfewInfo.label || `${brief.endTime} window end`;
    if (fixedItems.length > 0 || /curfew|strict/i.test(`${brief.restrictions} ${brief.notes}`)) {
      fixedConstraintConflict = `Storm risk (${trigger}) may delay fixed outdoor slots (${fixedTitles || 'lineup'}) past ${hardStopText}. Pre-move indoors or run Event Rescue.`;
      weatherAuditFindings.push({
        id: makeId('find'),
        severity: 'warning',
        area: 'weather',
        issue: fixedConstraintConflict,
        recommendation: 'Decide 24h ahead to move indoors or simulate storm relocation in Event Rescue.',
        status: 'unresolved',
      });
    } else {
      adjustments.push({
        id: makeId('wadj'),
        area: 'schedule',
        triggerCondition: trigger,
        changeMade: 'Pre-stage AV under cover to keep changeovers within buffer.',
        rationale: 'Prevents rain setup delays from causing overruns.',
      });
    }

    nextChecklist.unshift(
      {
        id: makeId('chk'),
        task: 'Confirm indoor backup (24h go/no-go call)',
        ownerRole: 'Operations Lead',
        dueTiming: '24–48h before',
        category: 'Contingency',
        completed: false,
      },
      {
        id: makeId('chk'),
        task: 'Install waterproof tarps, cable ramps & AV shields',
        ownerRole: 'AV & Tech Lead',
        dueTiming: '3 hours before',
        category: 'Stage & AV',
        completed: false,
      }
    );

    adjustments.push({
      id: makeId('wadj'),
      area: 'contingency',
      triggerCondition: trigger,
      changeMade: 'Added indoor backup call (24–48h prior) and AV waterproofing tasks.',
      rationale: 'Ensures backup room and rain gear are ready early.',
    });

    adjustments.push({
      id: makeId('wadj'),
      area: 'event_rescue',
      triggerCondition: trigger,
      changeMade: 'Set Event Rescue preset to "Heavy Rain / Storm".',
      rationale: 'Enables quick indoor-relocation simulation.',
    });
  }

  // B. LIGHT TO MODERATE RAIN RISK
  if (lightToModerateRain && evaluation.triggerDescriptions.rain) {
    const trigger = evaluation.triggerDescriptions.rain;

    for (const item of avSensitiveItems) {
      if (!item.placementRationale.toLowerCase().includes('covered') && !item.placementRationale.toLowerCase().includes('rain')) {
        item.placementRationale = item.placementRationale.trim()
          ? `${item.placementRationale.trim()} Covered AV canopy.`
          : 'Covered AV canopy.';
      }
    }
    for (const brk of breakItems) {
      brk.placementRationale = brk.placementRationale.trim()
        ? `${brk.placementRationale.trim()} Covered tents.`
        : 'Covered tents.';
    }

    adjustments.push({
      id: makeId('wadj'),
      area: 'venue_setup',
      triggerCondition: trigger,
      changeMade: `Cover AV segments (${avTitles || 'stage'})${breakItems.length > 0 ? ` and ${breakItems[0].title}` : ''} with canopies and rain shields.`,
      rationale: 'Keeps gear and refreshments dry without cancelling outdoors.',
    });

    nextChecklist.unshift({
      id: makeId('chk'),
      task: 'Stage waterproof AV covers, canopies & umbrella bin',
      ownerRole: 'Operations & AV Lead',
      dueTiming: '24 hours before',
      category: 'Contingency',
      completed: false,
    });

    adjustments.push({
      id: makeId('wadj'),
      area: 'contingency',
      triggerCondition: trigger,
      changeMade: 'Added rain-cover and canopy staging task.',
      rationale: 'Keeps schedule running on time during light showers.',
    });

    adjustments.push({
      id: makeId('wadj'),
      area: 'event_rescue',
      triggerCondition: trigger,
      changeMade: 'Set Event Rescue preset to "Light Rain".',
      rationale: 'Fast fallback if showers intensify.',
    });
  }

  // C. HIGH HEAT RISK
  if (highHeat && evaluation.triggerDescriptions.heat) {
    const trigger = evaluation.triggerDescriptions.heat;

    for (const brk of breakItems) {
      brk.placementRationale = brk.placementRationale.trim()
        ? `${brk.placementRationale.trim()} Shade + water station.`
        : 'Shade + water station.';
    }

    adjustments.push({
      id: makeId('wadj'),
      area: 'venue_setup',
      triggerCondition: trigger,
      changeMade: 'Add shade canopies and chilled hydration stations at entry and break areas.',
      rationale: `Reduces heat fatigue for ~${brief.audienceSize} outdoor attendees.`,
    });

    nextChecklist.unshift({
      id: makeId('chk'),
      task: `Set up shade canopies & chilled water (~${brief.audienceSize} guests)`,
      ownerRole: 'Hospitality Lead',
      dueTiming: '2 hours before',
      category: 'Contingency',
      completed: false,
    });

    adjustments.push({
      id: makeId('wadj'),
      area: 'contingency',
      triggerCondition: trigger,
      changeMade: 'Added shade and water refill setup task.',
      rationale: 'Ensures heat mitigation is ready before doors open.',
    });
  }

  // D. HIGH WIND RISK
  if (highWind && evaluation.triggerDescriptions.wind) {
    const trigger = evaluation.triggerDescriptions.wind;

    adjustments.push({
      id: makeId('wadj'),
      area: 'venue_setup',
      triggerCondition: trigger,
      changeMade: 'Anchor signage/tents with sandbags and add mic windscreens.',
      rationale: 'Prevents toppled banners and wind distortion on outdoor mics.',
    });

    nextChecklist.unshift({
      id: makeId('chk'),
      task: 'Sandbag tents/banners & fit mic windscreens',
      ownerRole: 'Stage & Safety Lead',
      dueTiming: '90 min before',
      category: 'Stage & AV',
      completed: false,
    });

    adjustments.push({
      id: makeId('wadj'),
      area: 'contingency',
      triggerCondition: trigger,
      changeMade: 'Added wind-anchoring and mic windscreen check.',
      rationale: 'Avoids safety hazards and protects audio clarity.',
    });
  }

  // E. COLD WEATHER RISK
  if (coldWeather && evaluation.triggerDescriptions.cold) {
    const trigger = evaluation.triggerDescriptions.cold;

    adjustments.push({
      id: makeId('wadj'),
      area: 'venue_setup',
      triggerCondition: trigger,
      changeMade: 'Add warm drinks and send warm-dress notice to attendees.',
      rationale: 'Maintains comfort in cool outdoor weather.',
    });

    nextChecklist.unshift({
      id: makeId('chk'),
      task: 'Send warm-dress notice & prep hot drinks',
      ownerRole: 'Hospitality Lead',
      dueTiming: '24 hours before',
      category: 'Contingency',
      completed: false,
    });
  }

  // F. BUDGET RATIONALE ALIGNMENT (STRICTLY PRESERVES EXACT BUDGET TOTAL!)
  if (evaluation.riskLevel === 'moderate' || evaluation.riskLevel === 'high') {
    const weatherTriggersSummary = Object.values(evaluation.triggerDescriptions)
      .filter(Boolean)
      .join('; ');
    const targetCat =
      nextBudget.find((c) => /contingency|reserve|buffer/i.test(c.category)) ||
      nextBudget.find((c) => /venue|tent|setup/i.test(c.category));

    if (targetCat && weatherTriggersSummary) {
      const weatherBudgetNote = heavyRainOrStorm
        ? 'Includes AV covers, ballast, and backup move.'
        : lightToModerateRain
          ? 'Includes rain tarps and covered canopies.'
          : highHeat
            ? 'Includes shade canopies and water stations.'
            : 'Includes sandbags, anchors, and mic windscreens.';

      if (!targetCat.rationale.includes(weatherBudgetNote)) {
        targetCat.rationale = `${targetCat.rationale} ${weatherBudgetNote}`;
      }

      adjustments.push({
        id: makeId('wadj'),
        area: 'budget',
        triggerCondition: weatherTriggersSummary,
        changeMade: `Earmarked ${targetCat.category} (${formatCurrency(targetCat.allocatedAmount, brief.currency)}) for weather gear.`,
        rationale: `Absorbs weather costs within ${formatCurrency(brief.totalBudget, brief.currency)} budget.`,
      });
    }
  }

  // Confirm Devil's Advocate weather audit entry when weather risks were handled cleanly
  if (!fixedConstraintConflict) {
    weatherAuditFindings.push({
      id: makeId('find'),
      severity: 'suggestion',
      area: 'weather',
      issue: `${adjustments.length} weather adjustment(s) applied (${evaluation.sourceLabel}).`,
      recommendation: 'Re-check forecast 24h before event.',
      status: 'fixed',
      resolutionNote: 'Applied without changing fixed times or budget total.',
    });
  }

  return {
    schedule: nextSchedule,
    budgetCategories: nextBudget,
    checklist: nextChecklist,
    weatherReport: {
      status: evaluation.status,
      sourceLabel: evaluation.sourceLabel,
      forecastLocation: evaluation.forecastLocation,
      forecastDate: evaluation.forecastDate,
      forecastSummary: evaluation.forecastSummary,
      riskLevel: evaluation.riskLevel,
      statusNotice: evaluation.statusNotice,
      adjustments,
      fixedConstraintConflict,
      recommendedRescueType: evaluation.recommendedRescueType,
    },
    weatherAuditFindings,
  };
}
