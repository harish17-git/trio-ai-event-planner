import type {
  AgentLogEntry,
  AgentRunMode,
  DisruptionRequest,
  EventBrief,
  EventPlan,
  RescueResult,
} from '../shared/types.ts';

export type TrioErrorCode = 'quota_exceeded' | 'auth_error' | 'service_busy' | 'unknown';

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

export async function fetchServerHealth(): Promise<ServerHealth> {
  const res = await fetch('/api/health');
  if (!res.ok) {
    throw new Error(`Health check failed (${res.status})`);
  }
  return (await res.json()) as ServerHealth;
}

export async function checkOutdoorWeatherApi(
  location: string,
  eventDate: string,
  venueSetting: string
): Promise<WeatherApiResponse> {
  const res = await fetch('/api/weather/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ location, eventDate, venueSetting }),
  });
  return (await res.json()) as WeatherApiResponse;
}

async function consumeSseEndpoint<TResult>(
  url: string,
  body: unknown,
  finalEventName: string,
  onAgentEvent: (entry: AgentLogEntry) => void
): Promise<TResult> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let errText = `Server returned HTTP ${res.status}`;
    try {
      const json = (await res.json()) as { error?: string };
      if (json.error) errText = json.error;
    } catch {
      // ignore non-json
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

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() ?? '';

    for (const chunk of chunks) {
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

      if (!dataStr) continue;
      const parsed = JSON.parse(dataStr);

      if (eventType === 'agent_event') {
        onAgentEvent(parsed as AgentLogEntry);
      } else if (eventType === finalEventName) {
        finalResult = parsed as TResult;
      } else if (eventType === 'error') {
        const errPayload = parsed as {
          message?: string;
          errorCode?: TrioErrorCode;
          canFallbackToDemo?: boolean;
        };
        streamError = new TrioApiError(
          errPayload.message || 'Agent run failed.',
          errPayload.errorCode || 'unknown',
          Boolean(errPayload.canFallbackToDemo)
        );
      }
    }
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

export async function runPlanAgents(
  brief: EventBrief,
  mode: AgentRunMode,
  onAgentEvent: (entry: AgentLogEntry) => void
): Promise<EventPlan> {
  return consumeSseEndpoint<EventPlan>(
    '/api/plan/run',
    { brief, mode },
    'plan_complete',
    onAgentEvent
  );
}

export async function revisePlanAgents(
  brief: EventBrief,
  currentPlan: EventPlan,
  instructions: string,
  mode: AgentRunMode,
  onAgentEvent: (entry: AgentLogEntry) => void
): Promise<EventPlan> {
  return consumeSseEndpoint<EventPlan>(
    '/api/plan/revise',
    { brief, currentPlan, instructions, mode },
    'plan_complete',
    onAgentEvent
  );
}

export async function runEventRescueAgents(
  brief: EventBrief,
  currentPlan: EventPlan,
  disruption: DisruptionRequest,
  mode: AgentRunMode,
  onAgentEvent: (entry: AgentLogEntry) => void
): Promise<RescueResult> {
  return consumeSseEndpoint<RescueResult>(
    '/api/plan/rescue',
    { brief, currentPlan, disruption, mode },
    'rescue_complete',
    onAgentEvent
  );
}
