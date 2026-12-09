import type {
  AgentLogEntry,
  AgentRunMode,
  DisruptionRequest,
  EventBrief,
  EventPlan,
  RescueResult,
} from '../shared/types.ts';
import { WEATHER_CACHE_TTL_MS } from '../shared/constants.ts';

export type TrioErrorCode = 'quota_exceeded' | 'auth_error' | 'service_busy' | 'unknown';

/** Typed API error carrying structured server error classification for recovery UX. */
export class TrioApiError extends Error {
  errorCode: TrioErrorCode;
  canFallbackToDemo: boolean;

  constructor(
    message: string,
    errorCode: TrioErrorCode = 'unknown',
    canFallbackToDemo = false
  ) {
    super(message);
    this.name = 'TrioApiError';
    this.errorCode = errorCode;
    this.canFallbackToDemo = canFallbackToDemo;
  }
}

export interface ServerHealth {
  ok: boolean;
  aiAvailable: boolean;
  model: string;
  modelDisplayName: string;
  weatherSupported: boolean;
}

export interface WeatherApiResponse {
  available: boolean;
  locationMatched?: string;
  requestedLocation?: string;
  forecastDate?: string;
  weatherCode?: number;
  conditionLabel?: string;
  summary?: string;
  tempMinC?: number;
  tempMaxC?: number;
  precipitationProbability?: number;
  precipitationMm?: number;
  windMaxKmh?: number;
  reason?: string;
  checkedAt: string;
}

const weatherResponseCache = new Map<string, { expiresAt: number; data: WeatherApiResponse }>();
const inFlightWeatherRequests = new Map<string, Promise<WeatherApiResponse>>();

/** Fetches backend health and Live AI configuration status. */
export async function fetchServerHealth(signal?: AbortSignal): Promise<ServerHealth> {
  try {
    const res = await fetch('/api/health', { signal });
    if (!res.ok) {
      throw new Error(`Health check failed (${res.status})`);
    }
    return (await res.json()) as ServerHealth;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new Error(
      err instanceof Error ? err.message : 'Unable to reach TRIO server health endpoint.',
      { cause: err }
    );
  }
}

/**
 * Fetches an outdoor weather forecast via `/api/weather/check` with TTL caching,
 * in-flight deduplication, and optional AbortSignal cancellation.
 */
export async function checkOutdoorWeatherApi(
  location: string,
  eventDate: string,
  venueSetting: string,
  signal?: AbortSignal
): Promise<WeatherApiResponse> {
  const cacheKey = `${location.trim().toLowerCase()}|${eventDate.trim()}|${venueSetting}`;
  const cached = weatherResponseCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const existing = inFlightWeatherRequests.get(cacheKey);
  if (existing) {
    return existing;
  }

  const requestPromise = (async (): Promise<WeatherApiResponse> => {
    try {
      const res = await fetch('/api/weather/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ location, eventDate, venueSetting }),
        signal,
      });
      const data = (await res.json()) as WeatherApiResponse;
      if (data.available) {
        weatherResponseCache.set(cacheKey, {
          expiresAt: Date.now() + WEATHER_CACHE_TTL_MS,
          data,
        });
      }
      return data;
    } finally {
      inFlightWeatherRequests.delete(cacheKey);
    }
  })();

  inFlightWeatherRequests.set(cacheKey, requestPromise);
  return requestPromise;
}

function parseSseChunk<TResult>(
  chunk: string,
  finalEventName: string,
  onAgentEvent: (entry: AgentLogEntry) => void
): { finalResult?: TResult; streamError?: TrioApiError } {
  const lines = chunk.split('\n');
  let eventType = 'message';
  let dataStr = '';

  for (const line of lines) {
    if (line.startsWith('event:')) {
      eventType = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataStr += line.slice(5).trim();
    }
  }

  if (!dataStr) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(dataStr);
  } catch {
    return {};
  }

  if (eventType === 'agent_event') {
    onAgentEvent(parsed as AgentLogEntry);
    return {};
  }
  if (eventType === finalEventName) {
    return { finalResult: parsed as TResult };
  }
  if (eventType === 'error') {
    const errPayload = parsed as {
      message?: string;
      errorCode?: TrioErrorCode;
      canFallbackToDemo?: boolean;
    };
    return {
      streamError: new TrioApiError(
        errPayload.message || 'Agent run failed.',
        errPayload.errorCode || 'unknown',
        Boolean(errPayload.canFallbackToDemo)
      ),
    };
  }
  return {};
}

async function consumeSseEndpoint<TResult>(
  url: string,
  body: unknown,
  finalEventName: string,
  onAgentEvent: (entry: AgentLogEntry) => void,
  signal?: AbortSignal
): Promise<TResult> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    let errText = `Server returned HTTP ${res.status}`;
    try {
      const json = (await res.json()) as { error?: string };
      if (json.error) errText = json.error;
    } catch {
      // Ignore non-JSON error body
    }
    throw new TrioApiError(errText, 'unknown', false);
  }

  if (!res.body) {
    throw new TrioApiError('Streaming response unavailable from server.', 'unknown', false);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: TResult | null = null;
  let streamError: TrioApiError | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() ?? '';

      for (const chunk of chunks) {
        const parsed = parseSseChunk<TResult>(chunk, finalEventName, onAgentEvent);
        if (parsed.finalResult !== undefined) finalResult = parsed.finalResult;
        if (parsed.streamError) streamError = parsed.streamError;
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (streamError) {
    throw streamError;
  }
  if (!finalResult) {
    throw new TrioApiError(
      'Agent workflow ended before returning a complete plan. Please retry.',
      'unknown',
      false
    );
  }
  return finalResult;
}

/** Runs the three-agent planning workflow via `/api/plan/run`. */
export async function runPlanAgents(
  brief: EventBrief,
  mode: AgentRunMode,
  onAgentEvent: (entry: AgentLogEntry) => void,
  signal?: AbortSignal
): Promise<EventPlan> {
  return consumeSseEndpoint<EventPlan>(
    '/api/plan/run',
    { brief, mode },
    'plan_complete',
    onAgentEvent,
    signal
  );
}

/** Revises an existing event plan with organizer instructions via `/api/plan/revise`. */
export async function revisePlanAgents(
  brief: EventBrief,
  currentPlan: EventPlan,
  instructions: string,
  mode: AgentRunMode,
  onAgentEvent: (entry: AgentLogEntry) => void,
  signal?: AbortSignal
): Promise<EventPlan> {
  return consumeSseEndpoint<EventPlan>(
    '/api/plan/revise',
    { brief, currentPlan, instructions, mode },
    'plan_complete',
    onAgentEvent,
    signal
  );
}

/** Simulates a day-of disruption rescue plan via `/api/plan/rescue`. */
export async function runEventRescueAgents(
  brief: EventBrief,
  currentPlan: EventPlan,
  disruption: DisruptionRequest,
  mode: AgentRunMode,
  onAgentEvent: (entry: AgentLogEntry) => void,
  signal?: AbortSignal
): Promise<RescueResult> {
  return consumeSseEndpoint<RescueResult>(
    '/api/plan/rescue',
    { brief, currentPlan, disruption, mode },
    'rescue_complete',
    onAgentEvent,
    signal
  );
}
