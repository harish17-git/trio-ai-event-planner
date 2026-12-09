import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import {
  extractCurfewConstraint,
  formatMinutesToTime,
  parseTimeToMinutes,
  recomputeScheduleTimes,
  validateEventBrief,
} from '../src/shared/calculations.ts';
import { SAMPLE_EVENT_BRIEF } from '../src/shared/sampleData.ts';
import type { EventBrief, ScheduledItem } from '../src/shared/types.ts';

function cloneBrief(overrides?: Partial<EventBrief>): EventBrief {
  return {
    ...structuredClone(SAMPLE_EVENT_BRIEF),
    ...overrides,
  };
}

function makeItem(
  overrides: Partial<Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'>> & {
    id: string;
    title: string;
    durationMinutes: number;
  }
): Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'> {
  return {
    sourceId: overrides.sourceId ?? overrides.id,
    category: overrides.category ?? 'Program',
    kind: overrides.kind ?? 'program',
    priority: overrides.priority ?? 'high',
    energyLevel: overrides.energyLevel ?? 'high',
    placementRationale: overrides.placementRationale ?? '',
    predictedEngagement: overrides.predictedEngagement ?? 80,
    transitionAfterMinutes: overrides.transitionAfterMinutes ?? 5,
    ...overrides,
  };
}

describe('Time parsing & Event Brief validation', () => {
  it('parses valid 24-hour times including midnight and end-of-day boundaries', () => {
    assert.equal(parseTimeToMinutes('00:00'), 0);
    assert.equal(parseTimeToMinutes('09:05'), 545);
    assert.equal(parseTimeToMinutes('14:00'), 840);
    assert.equal(parseTimeToMinutes('23:59'), 1439);
    assert.equal(formatMinutesToTime(840), '14:00');
    assert.equal(formatMinutesToTime(1439), '23:59');
  });

  it('returns NaN for invalid time strings', () => {
    for (const bad of ['', '24:00', '12:60', '-1:00', '9:5', 'noon', '99:99']) {
      assert.ok(Number.isNaN(parseTimeToMinutes(bad)), `expected NaN for "${bad}"`);
    }
  });

  it('accepts a valid Event Brief with zero validation errors', () => {
    const errors = validateEventBrief(cloneBrief());
    assert.deepEqual(errors, {});
  });

  it('flags invalid core fields, boundary time errors, and out-of-window fixed activities', () => {
    const invalid = cloneBrief({
      eventName: '   ',
      venueLocation: '',
      startTime: '18:00',
      endTime: '18:00', // equal to start time (boundary)
      audienceSize: 0,
      totalBudget: -100,
      transitionBufferMinutes: 31, // > 30 upper boundary
      programs: [],
    });

    const errors = validateEventBrief(invalid);
    assert.ok(errors.eventName);
    assert.ok(errors.venueLocation);
    assert.ok(errors.endTime);
    assert.ok(errors.audienceSize);
    assert.ok(errors.totalBudget);
    assert.ok(errors.transitionBufferMinutes);
    assert.ok(errors.programs);
  });

  it('flags fixed-time program ending past event window and break preferred time at window end boundary', () => {
    const brief = cloneBrief({
      startTime: '14:00',
      endTime: '18:00',
      programs: [
        {
          id: 'p1',
          title: 'Too Early Opener',
          category: 'Opening',
          durationMinutes: 20,
          priority: 'essential',
          energyLevel: 'high',
          fixedStartTime: '13:55',
        },
        {
          id: 'p2',
          title: 'Overrunning Finale',
          category: 'Closing',
          durationMinutes: 41,
          priority: 'essential',
          energyLevel: 'high',
          fixedStartTime: '17:20', // ends 18:01 -> 1 min past endTime boundary
        },
        {
          id: 'p3',
          title: 'Zero Duration Session',
          category: 'Talk',
          durationMinutes: 0,
          priority: 'medium',
          energyLevel: 'low',
        },
      ],
      breaks: [
        {
          id: 'b1',
          title: 'Late Break',
          kind: 'break',
          durationMinutes: 15,
          preferredTime: '18:00', // boundary: prefMin === endMin is outside window
        },
      ],
    });

    const errors = validateEventBrief(brief);
    assert.ok(errors.program_p1_fixed);
    assert.ok(errors.program_p2_fixed);
    assert.ok(errors.program_p3_duration);
    assert.ok(errors.break_b1_time);
  });

  it('allows fixed-time program ending exactly at event window end boundary', () => {
    const brief = cloneBrief({
      startTime: '14:00',
      endTime: '18:00',
      programs: [
        {
          id: 'p1',
          title: 'Exact-Fit Finale',
          category: 'Closing',
          durationMinutes: 40,
          priority: 'essential',
          energyLevel: 'high',
          fixedStartTime: '17:20', // ends exactly 18:00
        },
      ],
      breaks: [],
    });

    const errors = validateEventBrief(brief);
    assert.deepEqual(errors, {});
  });
});

describe('Schedule overlap detection & transition buffers', () => {
  it('enforces adjacent transition buffers between every pair including breaks, with zero trailing buffer', () => {
    const items = [
      makeItem({ id: 'a', title: 'Opening', durationMinutes: 20, transitionAfterMinutes: 3 }),
      makeItem({
        id: 'b',
        title: 'Refreshments',
        kind: 'meal',
        durationMinutes: 25,
        transitionAfterMinutes: 0, // intentionally 0 to verify enforceAllAdjacentBuffers restores 3 min
      }),
      makeItem({ id: 'c', title: 'Faculty Panel', durationMinutes: 30, transitionAfterMinutes: 3 }),
    ];

    const computed = recomputeScheduleTimes(items, '14:00', '16:00', 3, {
      enforceAllAdjacentBuffers: true,
    });

    assert.equal(computed.schedule[0].startTime, '14:00');
    assert.equal(computed.schedule[0].endTime, '14:20');
    assert.equal(computed.schedule[0].transitionAfterMinutes, 3);

    assert.equal(computed.schedule[1].startTime, '14:23');
    assert.equal(computed.schedule[1].endTime, '14:48');
    assert.equal(computed.schedule[1].transitionAfterMinutes, 3);

    assert.equal(computed.schedule[2].startTime, '14:51');
    assert.equal(computed.schedule[2].endTime, '15:21');
    assert.equal(computed.schedule[2].transitionAfterMinutes, 0);

    assert.equal(computed.programAndBreakMinutes, 75);
    assert.equal(computed.transitionMinutesTotal, 6);
    assert.equal(computed.totalPlannedMinutes, 81);
    assert.equal(computed.overlapMinutesTotal, 0);
    assert.equal(computed.hasCriticalTimingErrors, false);
  });

  it('detects exact overlap minutes when a fixed-time activity collides with the preceding block + buffer', () => {
    const items = [
      makeItem({
        id: 'a',
        title: 'Opening',
        durationMinutes: 30,
        fixedStartTime: '14:00',
        transitionAfterMinutes: 5,
      }),
      makeItem({
        id: 'b',
        title: 'Robotics Demo',
        durationMinutes: 40,
        transitionAfterMinutes: 5,
      }),
      // Previous finishes at 14:35 + 40 + 5 = 15:20, so fixed 15:10 overlaps by 10 min
      makeItem({
        id: 'c',
        title: 'VIP Keynote',
        durationMinutes: 30,
        fixedStartTime: '15:10',
        transitionAfterMinutes: 5,
      }),
    ];

    const computed = recomputeScheduleTimes(items, '14:00', '17:00', 5);

    assert.equal(computed.overlapMinutesTotal, 10);
    assert.equal(computed.hasCriticalTimingErrors, true);
    assert.equal(computed.schedule[2].startTime, '15:10');
    assert.match(computed.schedule[2].conflictWarning ?? '', /overlaps.*10 min/i);
    assert.equal(computed.conflicts.length, 1);
  });

  it('handles exact zero-gap boundary and positive idle gap before a fixed-time activity', () => {
    // 14:00 + 25m + 5m buffer = 14:30 exact boundary
    const exactFit = recomputeScheduleTimes(
      [
        makeItem({ id: 'a', title: 'Intro', durationMinutes: 25, transitionAfterMinutes: 5 }),
        makeItem({ id: 'b', title: 'Fixed Talk', durationMinutes: 30, fixedStartTime: '14:30' }),
      ],
      '14:00',
      '16:00',
      5
    );
    assert.equal(exactFit.overlapMinutesTotal, 0);
    assert.equal(exactFit.idleGapMinutes, 0);
    assert.equal(exactFit.hasCriticalTimingErrors, false);

    // 14:00 + 20m + 5m buffer = 14:25, fixed starts 14:40 -> 15m idle gap, 0 overlap
    const withIdle = recomputeScheduleTimes(
      [
        makeItem({ id: 'a', title: 'Intro', durationMinutes: 20, transitionAfterMinutes: 5 }),
        makeItem({ id: 'b', title: 'Fixed Talk', durationMinutes: 30, fixedStartTime: '14:40' }),
      ],
      '14:00',
      '16:00',
      5
    );
    assert.equal(withIdle.overlapMinutesTotal, 0);
    assert.equal(withIdle.idleGapMinutes, 15);
    assert.equal(withIdle.hasCriticalTimingErrors, false);
  });

  it('detects fixed-time activity starting before event start time and supports 0-minute buffers', () => {
    const computed = recomputeScheduleTimes(
      [
        makeItem({
          id: 'early',
          title: 'Early Check-in',
          durationMinutes: 15,
          fixedStartTime: '13:50',
          transitionAfterMinutes: 0,
        }),
        makeItem({
          id: 'main',
          title: 'Main Session',
          durationMinutes: 30,
          transitionAfterMinutes: 0,
        }),
      ],
      '14:00',
      '15:00',
      0
    );

    assert.equal(computed.hasCriticalTimingErrors, true);
    assert.match(computed.schedule[0].conflictWarning ?? '', /10 min before event start/i);
    assert.equal(computed.transitionMinutesTotal, 0);
  });
});

describe('Fixed-time activities & separate curfew constraints', () => {
  it('extracts separate curfew times in 24h and 12h formats and ignores invalid or out-of-range times', () => {
    const c24 = extractCurfewConstraint({
      restrictions: 'Strict campus noise curfew at 18:00.',
      notes: '',
      startTime: '14:00',
      endTime: '18:30',
    });
    assert.equal(c24.curfewTime, '18:00');
    assert.equal(c24.curfewMinutes, 1080);

    const c12 = extractCurfewConstraint({
      restrictions: '',
      notes: 'Venue quiet hours 9:30 pm.',
      startTime: '17:00',
      endTime: '22:00',
    });
    assert.equal(c12.curfewTime, '21:30');
    assert.equal(c12.curfewMinutes, 1290);

    // Curfew earlier than event start should be ignored
    const cInvalid = extractCurfewConstraint({
      restrictions: 'Curfew at 10:00',
      notes: '',
      startTime: '14:00',
      endTime: '18:00',
    });
    assert.equal(cInvalid.curfewTime, undefined);
  });

  it('keeps 18:00 campus noise curfew distinct from 18:30 event window end across boundary cases', () => {
    const opts = {
      curfewTime: '18:00',
      curfewLabel: '18:00 campus noise curfew',
      enforceAllAdjacentBuffers: true,
    };

    // Ends at 17:40 -> 20 min until curfew, 50 min until event-window end
    const earlyFinish = recomputeScheduleTimes(
      [
        makeItem({
          id: 'awards',
          title: 'Awards Ceremony',
          durationMinutes: 20,
          fixedStartTime: '17:20',
          transitionAfterMinutes: 0,
        }),
      ],
      '14:00',
      '18:30',
      3,
      opts
    );
    assert.equal(earlyFinish.curfewOverrunMinutes, 0);
    assert.equal(earlyFinish.windowOverrunMinutes, 0);
    assert.equal(earlyFinish.curfewBufferMinutes, 20);
    assert.equal(earlyFinish.unusedWindowMinutes, 50);
    assert.equal(
      earlyFinish.unusedWindowExplanation,
      '20 min until curfew · 50 min until event-window end.'
    );
    assert.equal(earlyFinish.hasCriticalTimingErrors, false);

    // Ends at 18:00 exact curfew boundary -> 0 overrun
    const exactCurfew = recomputeScheduleTimes(
      [
        makeItem({
          id: 'awards',
          title: 'Awards Ceremony',
          durationMinutes: 40,
          fixedStartTime: '17:20',
          transitionAfterMinutes: 0,
        }),
      ],
      '14:00',
      '18:30',
      3,
      opts
    );
    assert.equal(exactCurfew.curfewOverrunMinutes, 0);
    assert.equal(exactCurfew.windowOverrunMinutes, 0);
    assert.equal(exactCurfew.curfewBufferMinutes, 0);
    assert.equal(exactCurfew.hasCriticalTimingErrors, false);

    // Ends at 18:01 -> violates 18:00 curfew by 1m, still inside 18:30 event window
    const pastCurfewOnly = recomputeScheduleTimes(
      [
        makeItem({
          id: 'awards',
          title: 'Awards Ceremony',
          durationMinutes: 41,
          fixedStartTime: '17:20',
          transitionAfterMinutes: 0,
        }),
      ],
      '14:00',
      '18:30',
      3,
      opts
    );
    assert.equal(pastCurfewOnly.curfewOverrunMinutes, 1);
    assert.equal(pastCurfewOnly.windowOverrunMinutes, 0);
    assert.equal(pastCurfewOnly.hasCriticalTimingErrors, true);
    assert.match(pastCurfewOnly.schedule[0].conflictWarning ?? '', /1 min past.*18:00/i);

    // Ends at 18:35 -> violates both 18:00 curfew (35m) and 18:30 event window (5m)
    const pastBoth = recomputeScheduleTimes(
      [
        makeItem({
          id: 'awards',
          title: 'Awards Ceremony',
          durationMinutes: 75,
          fixedStartTime: '17:20',
          transitionAfterMinutes: 0,
        }),
      ],
      '14:00',
      '18:30',
      3,
      opts
    );
    assert.equal(pastBoth.curfewOverrunMinutes, 35);
    assert.equal(pastBoth.windowOverrunMinutes, 5);
    assert.equal(pastBoth.hasCriticalTimingErrors, true);
  });
});
