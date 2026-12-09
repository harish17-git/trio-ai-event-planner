/** Shared application constants replacing magic numbers and repeated keys. */

export const STORAGE_BRIEF_KEY = 'trio_event_brief_v1';
export const STORAGE_PLAN_KEY = 'trio_event_plan_v1';

export const DEFAULT_DEBOUNCE_MS = 300;
export const WEATHER_CACHE_TTL_MS = 10 * 60 * 1000;
export const SERVER_WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;
export const WEATHER_FETCH_TIMEOUT_MS = 6000;
export const MAX_FORECAST_HORIZON_DAYS = 15;
export const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const MIN_TRANSITION_BUFFER_MINUTES = 0;
export const MAX_TRANSITION_BUFFER_MINUTES = 30;
export const MIN_PROGRAM_DURATION_MINUTES = 5;
export const MAX_PROGRAM_DURATION_MINUTES = 240;

export const STATIC_CACHE_MAX_AGE_SECONDS = 31_536_000;
export const DEFAULT_SERVER_PORT = 3000;
export const JSON_BODY_LIMIT = '2mb';
