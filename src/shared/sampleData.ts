import type { EventBrief } from './types.ts';

function getUpcomingDate(daysFromNow: number): string {
  const date = new Date();
  date.setDate(date.getDate() + daysFromNow);
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export const SAMPLE_EVENT_BRIEF: EventBrief = {
  eventName: 'Westridge College Innovation & Arts Fest',
  eventType: 'College Showcase & Symposium',
  venueSetting: 'outdoor',
  venueLocation: 'Austin, TX — Westridge Main Quad Lawn',
  eventDate: getUpcomingDate(5),
  startTime: '13:00',
  endTime: '18:00',
  audienceType: 'Undergraduate students, faculty, and local alumni',
  audienceSize: 240,
  desiredMood: 'Energetic, welcoming, and creative with strong closing momentum',
  totalBudget: 4500,
  currency: 'USD',
  transitionBufferMinutes: 5,
  programs: [
    {
      id: 'prog_1',
      title: 'Opening Drumline & Welcome Remarks',
      category: 'Opening / Performance',
      durationMinutes: 25,
      priority: 'essential',
      energyLevel: 'high',
      fixedStartTime: '13:00',
      notes: 'Dean speaks for 8 minutes right after the student drumline intro.',
    },
    {
      id: 'prog_2',
      title: 'Student Robotics Live Demo',
      category: 'Live Demo',
      durationMinutes: 40,
      priority: 'essential',
      energyLevel: 'high',
      notes: 'Requires 10 min AV & power check on stage.',
    },
    {
      id: 'prog_3',
      title: 'Faculty Panel: Design & AI Ethics',
      category: 'Panel / Talk',
      durationMinutes: 45,
      priority: 'high',
      energyLevel: 'low',
      notes: 'Seated discussion with 3 panelists and Q&A.',
    },
    {
      id: 'prog_4',
      title: 'Acoustic Indie Set (Campus Band)',
      category: 'Music / Performance',
      durationMinutes: 30,
      priority: 'medium',
      energyLevel: 'medium',
      notes: 'Needs 3 mics and acoustic DI box.',
    },
    {
      id: 'prog_5',
      title: 'Rapid-Fire Startup Pitch Battle',
      category: 'Competition',
      durationMinutes: 45,
      priority: 'essential',
      energyLevel: 'high',
      notes: '5 student teams, 6 minutes each plus judges voting.',
    },
    {
      id: 'prog_6',
      title: 'Student Short Film Screening',
      category: 'Screening',
      durationMinutes: 25,
      priority: 'medium',
      energyLevel: 'low',
      notes: 'Works best later in the afternoon when sun glare drops.',
    },
    {
      id: 'prog_7',
      title: 'Awards Ceremony & Closing Showcase',
      category: 'Closing / Awards',
      durationMinutes: 35,
      priority: 'essential',
      energyLevel: 'high',
      fixedStartTime: '17:20',
      notes: 'Must finish cleanly before 18:00 campus noise curfew.',
    },
  ],
  breaks: [
    {
      id: 'brk_1',
      title: 'Refreshments & Expo Booth Stroll',
      kind: 'meal',
      durationMinutes: 25,
      preferredTime: '15:10',
    },
  ],
  notes: 'Campus noise curfew is strictly 18:00. Student volunteers will handle check-in and stage transitions.',
  restrictions: 'No open flames; sound levels must stay below 85 dB; accessible seating ramp required near stage.',
  preferences: 'Avoid stacking two calm/seated talks back to back so students do not drift away mid-afternoon.',
  weather: {
    enabled: false,
    source: 'none',
    status: 'idle',
  },
};

export const EMPTY_EVENT_BRIEF: EventBrief = {
  eventName: '',
  eventType: 'School / College Event',
  venueSetting: 'indoor',
  venueLocation: '',
  eventDate: getUpcomingDate(7),
  startTime: '09:00',
  endTime: '13:00',
  audienceType: '',
  audienceSize: 100,
  desiredMood: '',
  totalBudget: 1500,
  currency: 'USD',
  transitionBufferMinutes: 5,
  programs: [],
  breaks: [],
  notes: '',
  restrictions: '',
  preferences: '',
  weather: {
    enabled: false,
    source: 'none',
    status: 'idle',
  },
};
