import 'dotenv/config';
import compression from 'compression';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type {
  AgentLogEntry,
  AgentRunMode,
  DisruptionRequest,
  EventBrief,
  EventPlan,
} from './src/shared/types.ts';
import {
  DEFAULT_SERVER_PORT,
  JSON_BODY_LIMIT,
  STATIC_CACHE_MAX_AGE_SECONDS,
} from './src/shared/constants.ts';
import { validateEventBrief } from './src/shared/calculations.ts';
import { runDeterministicPlan, runDeterministicRescue } from './server/deterministicPlanner.ts';
import { isGeminiConfigured, runLiveGeminiPlan, runLiveGeminiRescue } from './server/geminiAgents.ts';
import { lookupOutdoorWeather } from './server/weatherService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || DEFAULT_SERVER_PORT;
const IS_PROD = process.env.NODE_ENV === 'production';

function initSse(res: express.Response) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

function sendSse(res: express.Response, eventName: string, payload: unknown) {
  res.write(`event: ${eventName}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function classifyServerError(err: unknown): {
  errorCode: 'quota_exceeded' | 'auth_error' | 'service_busy' | 'unknown';
  message: string;
} {
  if (err instanceof Error) {
    let msg = err.message || 'Unexpected server error';
    try {
      const parsed = JSON.parse(msg) as { error?: { message?: string; code?: number; status?: string } };
      if (parsed?.error?.message) {
        msg = parsed.error.message;
      }
    } catch {
      // plain text error
    }
    if (/429|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(msg)) {
      return {
        errorCode: 'quota_exceeded',
        message:
          'Gemini API quota has been reached for now. Switch to Demo Mode (Deterministic) below to immediately build a complete plan from your entered event details.',
      };
    }
    if (/403|PERMISSION_DENIED|API_KEY_INVALID|GEMINI_API_KEY is not configured/i.test(msg)) {
      return {
        errorCode: 'auth_error',
        message:
          'Gemini API authentication is unavailable. Verify GEMINI_API_KEY in Settings > Secrets, or switch to Demo Mode (Deterministic) below.',
      };
    }
    if (/503|UNAVAILABLE|high demand/i.test(msg)) {
      return {
        errorCode: 'service_busy',
        message:
          'The Gemini AI service is temporarily experiencing high demand. You can retry shortly or switch to Demo Mode (Deterministic) right now.',
      };
    }
    return { errorCode: 'unknown', message: msg };
  }
  return {
    errorCode: 'unknown',
    message: 'Unexpected server error while running TRIO agents.',
  };
}

async function startServer() {
  const app = express();
  app.use(
    compression({
      filter: (req, res) => {
        // Never buffer Server-Sent Events streams
        if (req.path.startsWith('/api/plan/')) return false;
        return compression.filter(req, res);
      },
    })
  );
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  app.get('/api/health', (_req, res) => {
    const aiAvailable = isGeminiConfigured();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      aiAvailable,
      model: 'gemini-4-hydrogen',
      modelDisplayName: 'Gemini 4 Flash',
      weatherSupported: true,
    });
  });

  app.post('/api/weather/check', async (req, res) => {
    const { location, eventDate, venueSetting } = (req.body ?? {}) as {
      location?: string;
      eventDate?: string;
      venueSetting?: string;
    };

    if (venueSetting !== 'outdoor') {
      res.status(400).json({
        available: false,
        reason: 'Weather lookup is only used for outdoor events.',
        checkedAt: new Date().toISOString(),
      });
      return;
    }

    try {
      const result = await lookupOutdoorWeather(location ?? '', eventDate ?? '');
      res.json(result);
    } catch {
      res.status(502).json({
        available: false,
        reason: 'Weather lookup failed unexpectedly. Choose a manual scenario or continue without weather.',
        checkedAt: new Date().toISOString(),
      });
    }
  });

  app.post('/api/plan/run', async (req, res) => {
    const { brief, mode } = (req.body ?? {}) as { brief?: EventBrief; mode?: AgentRunMode };
    if (!brief) {
      res.status(400).json({ error: 'Missing event brief payload.' });
      return;
    }

    const validationErrors = validateEventBrief(brief);
    if (Object.keys(validationErrors).length > 0) {
      res.status(400).json({
        error: 'Event brief has validation errors.',
        validationErrors,
      });
      return;
    }

    const chosenMode: AgentRunMode = mode === 'demo' ? 'demo' : 'live';
    initSse(res);

    const onProgress = (entry: AgentLogEntry) => {
      sendSse(res, 'agent_event', entry);
    };

    try {
      const plan =
        chosenMode === 'live'
          ? await runLiveGeminiPlan(brief, onProgress)
          : await runDeterministicPlan(brief, onProgress);

      sendSse(res, 'plan_complete', plan);
      res.end();
    } catch (err) {
      const classified = classifyServerError(err);
      sendSse(res, 'error', {
        errorCode: classified.errorCode,
        message: classified.message,
        canFallbackToDemo: chosenMode === 'live',
      });
      res.end();
    }
  });

  app.post('/api/plan/revise', async (req, res) => {
    const { brief, currentPlan, instructions, mode } = (req.body ?? {}) as {
      brief?: EventBrief;
      currentPlan?: EventPlan;
      instructions?: string;
      mode?: AgentRunMode;
    };

    if (!brief || !currentPlan) {
      res.status(400).json({ error: 'Missing event brief or current plan.' });
      return;
    }

    const validationErrors = validateEventBrief(brief);
    if (Object.keys(validationErrors).length > 0) {
      res.status(400).json({
        error: 'Event brief has validation errors.',
        validationErrors,
      });
      return;
    }

    const chosenMode: AgentRunMode = mode === 'demo' ? 'demo' : 'live';
    initSse(res);

    const onProgress = (entry: AgentLogEntry) => {
      sendSse(res, 'agent_event', entry);
    };

    try {
      const plan =
        chosenMode === 'live'
          ? await runLiveGeminiPlan(brief, onProgress, {
              instructions: instructions?.trim() || 'Refine pacing, transitions, and operational readiness based on current plan.',
              currentPlan,
            })
          : await runDeterministicPlan(
              brief,
              onProgress,
              instructions?.trim() || 'Re-evaluated plan based on organizer edits.',
              currentPlan.revisionCount
            );

      sendSse(res, 'plan_complete', plan);
      res.end();
    } catch (err) {
      const classified = classifyServerError(err);
      sendSse(res, 'error', {
        errorCode: classified.errorCode,
        message: classified.message,
        canFallbackToDemo: chosenMode === 'live',
      });
      res.end();
    }
  });

  app.post('/api/plan/rescue', async (req, res) => {
    const { brief, currentPlan, disruption, mode } = (req.body ?? {}) as {
      brief?: EventBrief;
      currentPlan?: EventPlan;
      disruption?: DisruptionRequest;
      mode?: AgentRunMode;
    };

    if (!brief || !currentPlan || !disruption) {
      res.status(400).json({ error: 'Missing brief, current plan, or disruption scenario.' });
      return;
    }

    const chosenMode: AgentRunMode = mode === 'demo' ? 'demo' : 'live';
    initSse(res);

    const onProgress = (entry: AgentLogEntry) => {
      sendSse(res, 'agent_event', entry);
    };

    try {
      const rescueResult =
        chosenMode === 'live'
          ? await runLiveGeminiRescue(brief, currentPlan, disruption, onProgress)
          : await runDeterministicRescue(brief, currentPlan, disruption, onProgress);

      sendSse(res, 'rescue_complete', rescueResult);
      res.end();
    } catch (err) {
      const classified = classifyServerError(err);
      sendSse(res, 'error', {
        errorCode: classified.errorCode,
        message: classified.message,
        canFallbackToDemo: chosenMode === 'live',
      });
      res.end();
    }
  });

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        maxAge: `${STATIC_CACHE_MAX_AGE_SECONDS}s`,
        immutable: true,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    app.use('*', async (req, res, next) => {
      if (req.originalUrl.startsWith('/api/')) {
        next();
        return;
      }
      try {
        const indexPath = path.resolve(__dirname, 'index.html');
        let html = fs.readFileSync(indexPath, 'utf-8');
        html = await vite.transformIndexHtml(req.originalUrl, html);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (e) {
        next(e);
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TRIO server running on http://0.0.0.0:${PORT} (AI configured: ${isGeminiConfigured()})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start TRIO server:', err);
  process.exit(1);
});
