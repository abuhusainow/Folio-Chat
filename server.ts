import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_MODELS = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
const DEFAULT_MODEL = 'gemini-3.1-flash-lite';

const DEFAULT_SYSTEM_INSTRUCTION =
  'You are a fast, helpful, concise AI assistant in Folio Chat (a branching chat interface). Always reply in the exact same language as the user’s latest message (e.g., English for English prompts, German for German prompts). Be direct, natural, and well-structured using clean Markdown. For mathematical expressions and formulas, always use standard LaTeX delimiters ($...$ for inline math, $$...$$ on separate lines for display equations). When the user asks for an interactive visualization, interactive graph, simulation, or mini web app, provide a complete, self-contained single-file HTML/CSS/JS solution inside a ```html fenced code block with a descriptive <title> tag so Folio Chat can render it live as an interactive Preview.';

interface HistoryItem {
  role: 'user' | 'model';
  text: string;
}

interface AttachmentPayload {
  name: string;
  mimeType: string;
  dataUrl: string;
}

interface ChatRequestBody {
  history?: HistoryItem[];
  message?: string;
  attachments?: AttachmentPayload[];
  model?: string;
  thinkingLevel?: string;
  branchContextSummary?: string;
  systemInstruction?: string;
}

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function resolveThinkingLevel(model: string, requested?: string): ThinkingLevel {
  const upper = (requested ?? '').toUpperCase();

  if (model === 'gemini-3.1-flash-lite') {
    if (upper === 'LOW') return ThinkingLevel.LOW;
    if (upper === 'MEDIUM') return ThinkingLevel.MEDIUM;
    if (upper === 'HIGH') return ThinkingLevel.HIGH;
    return ThinkingLevel.MINIMAL;
  }

  // gemini-4-hydrogen supports LOW, MEDIUM, HIGH, XHIGH (never MINIMAL)
  if (upper === 'MEDIUM') return ThinkingLevel.MEDIUM;
  if (upper === 'HIGH') return ThinkingLevel.HIGH;
  if (upper === 'XHIGH') return ThinkingLevel.XHIGH;
  // Default to LOW so chat replies start streaming fast and consume minimal thinking tokens
  return ThinkingLevel.LOW;
}

function isTransientUnavailable(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  return /503|UNAVAILABLE|high demand|overloaded/i.test(raw);
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(raw)) {
    return {
      status: 403,
      message:
        'Der Gemini API-Schlüssel ist ungültig oder hat keine Berechtigung. Bitte prüfe den Schlüssel unter Settings > Secrets.',
    };
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(raw)) {
    return {
      status: 429,
      message:
        'Das Anfrage-Limit (Quota) für die Gemini API wurde erreicht. Bitte versuche es kurz später erneut oder wechsle auf „Sofort (Flash Lite)“.',
    };
  }
  if (/503|UNAVAILABLE|high demand|overloaded/i.test(raw)) {
    return {
      status: 503,
      message:
        'Das gewählte Gemini-Modell ist gerade stark ausgelastet (503). Bitte versuche es erneut oder wechsle auf „Sofort (Flash Lite)“.',
    };
  }
  if (/NOT_FOUND|404/i.test(raw)) {
    return {
      status: 404,
      message: 'Das ausgewählte Gemini-Modell ist derzeit nicht verfügbar. Bitte wechsle die Modellstufe.',
    };
  }
  return {
    status: 500,
    message: raw || 'Unerwarteter Fehler bei der Kommunikation mit Gemini.',
  };
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '24mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      models: Array.from(ALLOWED_MODELS),
      defaultModel: DEFAULT_MODEL,
      defaultThinkingLevel: 'MINIMAL',
    });
  });

  app.post('/api/chat', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as ChatRequestBody;
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];

    if (!message && rawAttachments.length === 0) {
      res.status(400).json({ error: 'Bitte gib eine Nachricht ein oder hänge eine Datei an.' });
      return;
    }

    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Es ist kein Gemini API-Schlüssel konfiguriert. Bitte hinterlege GEMINI_API_KEY in den Settings > Secrets.',
      });
      return;
    }

    const requestedModel =
      typeof body.model === 'string' && ALLOWED_MODELS.has(body.model)
        ? body.model
        : DEFAULT_MODEL;

    const thinkingLevel = resolveThinkingLevel(requestedModel, body.thinkingLevel);

    const rawHistory = Array.isArray(body.history) ? body.history : [];
    const sanitizedHistory = rawHistory
      .filter(
        (item): item is HistoryItem =>
          Boolean(item) &&
          (item.role === 'user' || item.role === 'model') &&
          typeof item.text === 'string' &&
          item.text.trim().length > 0
      )
      .map((item) => ({
        role: item.role,
        parts: [{ text: item.text }],
      }));

    const userParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    for (const att of rawAttachments) {
      if (!att?.dataUrl || typeof att.dataUrl !== 'string') continue;
      const dataUrlMatch = /^data:([^;,]+)?;base64,(.+)$/is.exec(att.dataUrl.trim());
      if (!dataUrlMatch) continue;
      const base64 = dataUrlMatch[2].trim();
      if (!base64) continue;
      const headerMime = dataUrlMatch[1]?.trim();
      userParts.push({
        inlineData: {
          mimeType:
            (typeof att.mimeType === 'string' && att.mimeType.trim()) ||
            headerMime ||
            'application/octet-stream',
          data: base64,
        },
      });
    }
    if (message) {
      userParts.push({ text: message });
    } else if (userParts.length > 0) {
      userParts.push({ text: 'Analysiere bitte die angehängte Datei.' });
    }

    if (userParts.length === 0) {
      res.status(400).json({ error: 'Bitte gib eine Nachricht ein oder hänge eine gültige Datei an.' });
      return;
    }

    const contents = [
      ...sanitizedHistory,
      {
        role: 'user' as const,
        parts: userParts,
      },
    ];

    const baseInstruction =
      typeof body.systemInstruction === 'string' && body.systemInstruction.trim().length > 0
        ? body.systemInstruction.trim()
        : DEFAULT_SYSTEM_INSTRUCTION;

    const branchContextSummary =
      typeof body.branchContextSummary === 'string' && body.branchContextSummary.trim().length > 0
        ? body.branchContextSummary.trim()
        : '';

    const systemInstruction = branchContextSummary
      ? `${baseInstruction}\n\n[Compact branch context — use as background only, do not repeat unnecessarily]\n${branchContextSummary}`
      : baseInstruction;

    // Disable proxy/TCP buffering so every token streams live to the browser immediately
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.socket?.setNoDelay(true);
    res.flushHeaders?.();
    res.write(
      `data: ${JSON.stringify({
        status: thinkingLevel === ThinkingLevel.MINIMAL ? 'streaming' : 'thinking',
        model: requestedModel,
        thinkingLevel,
      })}\n\n`
    );

    let clientClosed = false;
    const abortController = new AbortController();
    const markClientClosed = () => {
      if (!res.writableEnded) {
        clientClosed = true;
        if (!abortController.signal.aborted) {
          abortController.abort();
        }
      }
    };
    // In Node 18+/22+, req emits 'close' as soon as the POST body is consumed by express.json().
    // Track true client disconnect/socket errors on the response stream instead.
    res.on('close', markClientClosed);
    res.on('error', markClientClosed);

    let emittedText = false;

    const streamModel = async (activeModel: string, activeThinking: ThinkingLevel) => {
      const stream = await ai.models.generateContentStream({
        model: activeModel,
        contents,
        config: {
          systemInstruction,
          abortSignal: abortController.signal,
          thinkingConfig: {
            thinkingLevel: activeThinking,
          },
        },
      });

      let usage: { promptTokens?: number; outputTokens?: number } | undefined;

      for await (const chunk of stream) {
        if (clientClosed || res.writableEnded || res.destroyed) {
          break;
        }
        if (chunk.usageMetadata) {
          usage = {
            promptTokens: chunk.usageMetadata.promptTokenCount,
            outputTokens: chunk.usageMetadata.candidatesTokenCount,
          };
        }
        const text = chunk.text ?? '';
        if (text) {
          emittedText = true;
          res.write(`data: ${JSON.stringify({ text })}\n\n`);
        }
      }

      return { usage };
    };

    try {
      let activeModel = requestedModel;
      let activeThinking = thinkingLevel;
      let result: { usage?: { promptTokens?: number; outputTokens?: number } };

      try {
        result = await streamModel(activeModel, activeThinking);
      } catch (primaryErr) {
        // If gemini-4-hydrogen hits a transient 503 high-demand spike before emitting any text,
        // automatically fail over to fast gemini-3.1-flash-lite so the user still gets a live reply.
        if (
          activeModel === 'gemini-4-hydrogen' &&
          !emittedText &&
          isTransientUnavailable(primaryErr) &&
          !clientClosed &&
          !res.writableEnded &&
          !res.destroyed
        ) {
          activeModel = 'gemini-3.1-flash-lite';
          activeThinking = ThinkingLevel.LOW;
          res.write(
            `data: ${JSON.stringify({
              status: 'streaming',
              model: activeModel,
              thinkingLevel: activeThinking,
              fallback: true,
            })}\n\n`
          );
          result = await streamModel(activeModel, activeThinking);
        } else {
          throw primaryErr;
        }
      }

      if (!clientClosed && !res.writableEnded && !res.destroyed) {
        res.write(
          `data: ${JSON.stringify({
            done: true,
            model: activeModel,
            thinkingLevel: activeThinking,
            usage: result.usage,
          })}\n\n`
        );
      }
    } catch (err) {
      if (!clientClosed && !res.writableEnded && !res.destroyed) {
        const formatted = formatGeminiError(err);
        res.write(`data: ${JSON.stringify({ error: formatted.message, status: formatted.status })}\n\n`);
      }
    } finally {
      res.off('close', markClientClosed);
      res.off('error', markClientClosed);
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API-Endpunkt nicht gefunden.' });
  });

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const errObj = err as { type?: string; status?: number; statusCode?: number } | null;
    if (req.path.startsWith('/api')) {
      if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
        res.status(413).json({ error: 'Anfrage zu groß (Limit: 24 MB).' });
        return;
      }
      if (errObj?.type === 'entity.parse.failed' || errObj?.status === 400) {
        res.status(400).json({ error: 'Ungültiges JSON-Format in der Anfrage.' });
        return;
      }
      res.status(500).json({ error: 'Interner Serverfehler.' });
      return;
    }
    next(err);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Folio Chat server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Folio Chat server:', err);
  process.exit(1);
});
