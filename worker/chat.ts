import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { Env } from './env';

export const ALLOWED_MODELS = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
export const DEFAULT_MODEL = 'gemini-3.1-flash-lite';

const DEFAULT_SYSTEM_INSTRUCTION =
  'You are a fast, helpful, concise AI assistant in Folio Chat (a branching chat interface). Always reply in the exact same language as the user’s latest message (e.g., English for English prompts, German for German prompts). Be direct, natural, and well-structured using clean Markdown. For mathematical expressions and formulas, always use standard LaTeX delimiters ($...$ for inline math, $$...$$ on separate lines for display equations). When the user asks for an interactive visualization, interactive graph, simulation, or mini web app, provide a complete, self-contained single-file HTML/CSS/JS solution inside a ```html fenced code block with a descriptive <title> tag so Folio Chat can render it live as an interactive Preview.';

interface HistoryItem {
  role: 'user' | 'model';
  text: string;
}

interface AttachmentPayload {
  name?: string;
  mimeType?: string;
  dataUrl?: string;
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

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function createGeminiClient(env: Env): GoogleGenAI | null {
  const apiKey = env.GEMINI_API_KEY?.trim();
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

/** Resolves the effective Gemini ThinkingLevel for the selected model and requested level. */
export function resolveThinkingLevel(model: string, requested?: string): ThinkingLevel {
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

/** Handles `POST /api/chat` and streams Gemini responses as Server-Sent Events (SSE). */
export async function handleChatRequest(request: Request, env: Env): Promise<Response> {
  let body: ChatRequestBody;
  try {
    body = ((await request.json()) ?? {}) as ChatRequestBody;
  } catch {
    return jsonResponse({ error: 'Ungültiges JSON-Format in der Anfrage.' }, 400);
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];

  if (!message && rawAttachments.length === 0) {
    return jsonResponse({ error: 'Bitte gib eine Nachricht ein oder hänge eine Datei an.' }, 400);
  }

  const ai = createGeminiClient(env);
  if (!ai) {
    return jsonResponse(
      {
        error:
          'Es ist kein Gemini API-Schlüssel konfiguriert. Bitte hinterlege GEMINI_API_KEY in den Settings > Secrets.',
      },
      503
    );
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
    return jsonResponse(
      { error: 'Bitte gib eine Nachricht ein oder hänge eine gültige Datei an.' },
      400
    );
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

  const encoder = new TextEncoder();
  const abortController = new AbortController();
  let streamClosed = false;

  const onRequestAbort = () => {
    streamClosed = true;
    if (!abortController.signal.aborted) {
      abortController.abort();
    }
  };

  if (request.signal.aborted) {
    onRequestAbort();
  } else {
    request.signal.addEventListener('abort', onRequestAbort, { once: true });
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const sendEvent = (payload: Record<string, unknown>) => {
        if (streamClosed || abortController.signal.aborted) return;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };

      sendEvent({
        status: thinkingLevel === ThinkingLevel.MINIMAL ? 'streaming' : 'thinking',
        model: requestedModel,
        thinkingLevel,
      });

      let emittedText = false;

      const streamModel = async (activeModel: string, activeThinking: ThinkingLevel) => {
        const responseStream = await ai.models.generateContentStream({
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

        for await (const chunk of responseStream) {
          if (streamClosed || abortController.signal.aborted) {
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
            sendEvent({ text });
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
            !streamClosed &&
            !abortController.signal.aborted
          ) {
            activeModel = 'gemini-3.1-flash-lite';
            activeThinking = ThinkingLevel.LOW;
            sendEvent({
              status: 'streaming',
              model: activeModel,
              thinkingLevel: activeThinking,
              fallback: true,
            });
            result = await streamModel(activeModel, activeThinking);
          } else {
            throw primaryErr;
          }
        }

        sendEvent({
          done: true,
          model: activeModel,
          thinkingLevel: activeThinking,
          usage: result.usage,
        });
      } catch (err) {
        if (!streamClosed && !abortController.signal.aborted) {
          const formatted = formatGeminiError(err);
          sendEvent({ error: formatted.message, status: formatted.status });
        }
      } finally {
        request.signal.removeEventListener('abort', onRequestAbort);
        if (!streamClosed) {
          streamClosed = true;
          try {
            controller.close();
          } catch {
            // Stream may already be closed/cancelled by consumer
          }
        }
      }
    },
    cancel() {
      streamClosed = true;
      request.signal.removeEventListener('abort', onRequestAbort);
      if (!abortController.signal.aborted) {
        abortController.abort();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
