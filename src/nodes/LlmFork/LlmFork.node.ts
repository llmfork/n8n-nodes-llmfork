import {
  BUDGET_GUARD_MODEL,
  DEFAULT_AUDIO_FILENAME,
  DEFAULT_AUDIO_MIME_TYPE,
  DEFAULT_AUDIO_MODEL,
  DEFAULT_CHAT_MODEL,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_TIMEOUT_MS,
  MAX_ERROR_TEXT_CHARS,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  PING_MODEL,
  buildLlmForkHeaders,
  extractTelemetryHeaders,
  normalizeBaseUrl,
  parseFallbackModels,
  parseOptionalMaxTokens,
  parseOptionalTemperature,
  parseTimeoutMs,
  redactSecrets,
  validateAudioBase64,
} from '../../helpers.js';
import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeType,
  INodeTypeDescription,
} from '../../n8n-types.js';

const MAX_ERROR_BYTES = 8_192;

class LlmForkHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'LlmForkHttpError';
    this.status = status;
  }
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function isPlainRecord(value: unknown): value is IDataObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readCappedErrorText(response: Response): Promise<string> {
  if (response.body === null) {
    try {
      return await response.text();
    } catch {
      return '';
    }
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (totalBytes < MAX_ERROR_BYTES) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value === undefined) {
        continue;
      }
      const remaining = MAX_ERROR_BYTES - totalBytes;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        totalBytes += remaining;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } catch {
    // Return any bytes already read; caller converts non-OK status into a redacted error.
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

async function assertOkResponse(response: Response, apiKey: string): Promise<void> {
  if (response.ok) {
    return;
  }
  const rawBody = await readCappedErrorText(response);
  // Redact before truncating so secrets crossing the truncation boundary never leak partially.
  const redacted = redactSecrets(rawBody.trim(), [apiKey]).slice(0, MAX_ERROR_TEXT_CHARS);
  const suffix = redacted.length > 0 ? `: ${redacted}` : '';
  throw new LlmForkHttpError(response.status, `LLMFork HTTP ${response.status}${suffix}`);
}

async function parseJsonResponse(response: Response): Promise<IDataObject> {
  const rawText = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new LlmForkHttpError(
      response.status,
      `LLMFork HTTP ${response.status}: Invalid JSON response`,
    );
  }
  if (!isPlainRecord(parsed)) {
    throw new LlmForkHttpError(
      response.status,
      `LLMFork HTTP ${response.status}: Expected JSON object response`,
    );
  }
  return parsed;
}

function extractChatContent(raw: IDataObject): string | null {
  const choices = raw['choices'];
  if (!Array.isArray(choices) || choices.length === 0) {
    return null;
  }
  const first = choices[0];
  if (!isPlainRecord(first)) {
    return null;
  }
  const message = first['message'];
  if (!isPlainRecord(message)) {
    return null;
  }
  const content = message['content'];
  return typeof content === 'string' ? content : null;
}

export class LlmFork implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'LLMFork',
    name: 'llmFork',
    group: ['transform'],
    version: 1,
    subtitle: '={{$parameter["operation"]}}',
    description:
      'Call LLMFork AI gateway with Auto-Cache, spend tags, fallback chains, embeddings, and Whisper audio transcription',
    defaults: {
      name: 'LLMFork',
    },
    inputs: ['main'],
    outputs: ['main'],
    credentials: [
      {
        name: 'llmForkApi',
        required: true,
      },
    ],
    properties: [
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        options: [
          {
            name: 'Chat Completion',
            value: 'chatCompletion',
            description: 'POST /v1/chat/completions with Auto-Cache and optional fallback chains',
            action: 'Create a chat completion',
          },
          {
            name: 'Embeddings',
            value: 'embeddings',
            description: 'POST /v1/embeddings for RAG workflows',
            action: 'Generate embeddings',
          },
          {
            name: 'Transcribe Audio',
            value: 'transcribeAudio',
            description: 'POST /v1/audio/transcriptions using Whisper',
            action: 'Transcribe audio',
          },
          {
            name: 'Ping (Free Dry-Run)',
            value: 'ping',
            description: '$0.00 connectivity test via llmfork/ping',
            action: 'Ping gateway',
          },
          {
            name: 'List Models',
            value: 'listModels',
            description: 'GET /v1/models catalog listing',
            action: 'List available models',
          },
        ],
        default: 'chatCompletion',
      },
      {
        displayName: 'Model',
        name: 'model',
        type: 'string',
        default: DEFAULT_CHAT_MODEL,
        required: false,
        description: 'Primary canonical model ID.',
        displayOptions: {
          show: {
            operation: ['chatCompletion'],
          },
        },
      },
      {
        displayName: 'Budget Guard (Opt-In)',
        name: 'budgetGuard',
        type: 'boolean',
        default: false,
        description:
          'When enabled and no custom model is explicitly chosen, routes via llmfork/budget-guard.',
        displayOptions: {
          show: {
            operation: ['chatCompletion'],
          },
        },
      },
      {
        displayName: 'Fallback Models',
        name: 'fallbackModels',
        type: 'string',
        typeOptions: {
          rows: 2,
        },
        default: '',
        description:
          'Optional comma- or newline-separated fallback model IDs passed via models[].',
        displayOptions: {
          show: {
            operation: ['chatCompletion'],
          },
        },
      },
      {
        displayName: 'System Prompt',
        name: 'systemPrompt',
        type: 'string',
        typeOptions: {
          rows: 4,
        },
        default: '',
        description: 'Optional deterministic system prompt prefix (never logged).',
        displayOptions: {
          show: {
            operation: ['chatCompletion'],
          },
        },
      },
      {
        displayName: 'User Prompt',
        name: 'userPrompt',
        type: 'string',
        typeOptions: {
          rows: 4,
        },
        default: '',
        required: true,
        description: 'User message content sent to the model (never logged).',
        displayOptions: {
          show: {
            operation: ['chatCompletion'],
          },
        },
      },
      {
        displayName: 'Temperature',
        name: 'temperature',
        type: 'string',
        default: '',
        placeholder: '0.2',
        description: 'Optional sampling temperature between 0 and 2.',
        displayOptions: {
          show: {
            operation: ['chatCompletion'],
          },
        },
      },
      {
        displayName: 'Max Tokens',
        name: 'maxTokens',
        type: 'number',
        typeOptions: {
          minValue: 0,
          maxValue: 1_000_000,
          numberPrecision: 0,
        },
        default: 0,
        description: 'Optional max output tokens (0 leaves unset).',
        displayOptions: {
          show: {
            operation: ['chatCompletion'],
          },
        },
      },
      {
        displayName: 'Cache TTL Policy',
        name: 'cacheTtlPolicy',
        type: 'options',
        options: [
          {
            name: 'Use Key Default',
            value: '',
            description:
              'Use the Auto-Cache TTL configured on the virtual key in the LLMFork Console dashboard.',
          },
          {
            name: '5m TTL (default_5m)',
            value: 'default_5m',
            description: 'Override X-LLMFork-Cache-TTL-Policy to 5 minutes for this request.',
          },
          {
            name: '1h Extended TTL (auto_1h)',
            value: 'auto_1h',
            description: 'Override X-LLMFork-Cache-TTL-Policy to 1 hour for this request.',
          },
        ],
        default: '',
        description:
          'Optional X-LLMFork-Cache-TTL-Policy override. Enabling or disabling Auto-Cache itself is configured on the virtual key in the LLMFork Console dashboard. Saves ~88% strictly on repeated prompt input tokens on cache-read hits.',
        displayOptions: {
          show: {
            operation: ['chatCompletion'],
          },
        },
      },
      {
        displayName: 'Embedding Model',
        name: 'embeddingModel',
        type: 'string',
        default: DEFAULT_EMBEDDING_MODEL,
        displayOptions: {
          show: {
            operation: ['embeddings'],
          },
        },
      },
      {
        displayName: 'Embedding Input',
        name: 'embeddingInput',
        type: 'string',
        typeOptions: {
          rows: 3,
        },
        default: '',
        required: true,
        description: 'Text input to embed.',
        displayOptions: {
          show: {
            operation: ['embeddings'],
          },
        },
      },
      {
        displayName: 'Audio Model',
        name: 'audioModel',
        type: 'string',
        default: DEFAULT_AUDIO_MODEL,
        displayOptions: {
          show: {
            operation: ['transcribeAudio'],
          },
        },
      },
      {
        displayName: 'Audio Base64',
        name: 'audioBase64',
        type: 'string',
        typeOptions: {
          rows: 3,
        },
        default: '',
        required: true,
        description:
          'Base64 audio payload (optional data:*;base64, prefix accepted; max 20 MiB decoded).',
        displayOptions: {
          show: {
            operation: ['transcribeAudio'],
          },
        },
      },
      {
        displayName: 'Filename',
        name: 'filename',
        type: 'string',
        default: DEFAULT_AUDIO_FILENAME,
        displayOptions: {
          show: {
            operation: ['transcribeAudio'],
          },
        },
      },
      {
        displayName: 'MIME Type',
        name: 'mimeType',
        type: 'string',
        default: DEFAULT_AUDIO_MIME_TYPE,
        displayOptions: {
          show: {
            operation: ['transcribeAudio'],
          },
        },
      },
      {
        displayName: 'Language',
        name: 'language',
        type: 'string',
        default: '',
        placeholder: 'en',
        description: 'Optional ISO language hint for Whisper transcription.',
        displayOptions: {
          show: {
            operation: ['transcribeAudio'],
          },
        },
      },
      {
        displayName: 'Workflow Tag',
        name: 'workflowTag',
        type: 'string',
        default: '',
        placeholder: 'wa:support',
        description: 'Optional opaque X-LLMFork-Tag header (max 64 chars, no PII).',
        displayOptions: {
          show: {
            operation: ['chatCompletion', 'embeddings', 'transcribeAudio', 'ping', 'listModels'],
          },
        },
      },
      {
        displayName: 'Session ID',
        name: 'sessionId',
        type: 'string',
        default: '',
        placeholder: 'conv-001',
        description:
          'Optional opaque X-LLMFork-Session-Id header (max 64 chars, allowed: [A-Za-z0-9._:/-], no PII).',
        displayOptions: {
          show: {
            operation: ['chatCompletion'],
          },
        },
      },
      {
        displayName: 'Timeout (ms)',
        name: 'timeoutMs',
        type: 'number',
        typeOptions: {
          minValue: MIN_TIMEOUT_MS,
          maxValue: MAX_TIMEOUT_MS,
          numberPrecision: 0,
        },
        default: DEFAULT_TIMEOUT_MS,
        description: 'Request timeout bounded between 1000 and 300000 ms.',
        displayOptions: {
          show: {
            operation: ['chatCompletion', 'embeddings', 'transcribeAudio', 'ping', 'listModels'],
          },
        },
      },
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const returnData: INodeExecutionData[] = [];

    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      let apiKey = '';
      try {
        const credentials = await this.getCredentials('llmForkApi', itemIndex);
        apiKey = asString(credentials['apiKey']).trim();
        if (apiKey.length === 0) {
          throw new Error('LLMFork API key credential is missing');
        }
        const baseUrl = normalizeBaseUrl(
          typeof credentials['baseUrl'] === 'string' ? credentials['baseUrl'] : undefined,
        );

        const operation = asString(
          this.getNodeParameter('operation', itemIndex, 'chatCompletion'),
          'chatCompletion',
        );
        const workflowTag = asString(this.getNodeParameter('workflowTag', itemIndex, ''));
        const timeoutMs = parseTimeoutMs(
          this.getNodeParameter('timeoutMs', itemIndex, DEFAULT_TIMEOUT_MS),
        );

        if (operation === 'chatCompletion') {
          const requestedModel = asString(
            this.getNodeParameter('model', itemIndex, DEFAULT_CHAT_MODEL),
          ).trim();
          const budgetGuard = asBoolean(
            this.getNodeParameter('budgetGuard', itemIndex, false),
            false,
          );
          const fallbackRaw = asString(this.getNodeParameter('fallbackModels', itemIndex, ''));
          if (budgetGuard && fallbackRaw.trim().length > 0) {
            throw new Error(
              'Cannot combine budgetGuard with fallbackModels; llmfork/budget-guard must not be placed inside models[]',
            );
          }
          const effectiveModel =
            budgetGuard && (requestedModel.length === 0 || requestedModel === DEFAULT_CHAT_MODEL)
              ? BUDGET_GUARD_MODEL
              : requestedModel.length > 0
                ? requestedModel
                : DEFAULT_CHAT_MODEL;

          const fallbackChain = parseFallbackModels(fallbackRaw, effectiveModel);

          const systemPrompt = asString(this.getNodeParameter('systemPrompt', itemIndex, ''));
          const userPrompt = asString(this.getNodeParameter('userPrompt', itemIndex, ''));
          if (userPrompt.trim().length === 0) {
            throw new Error('userPrompt is required for chatCompletion');
          }

          const temperature = parseOptionalTemperature(
            this.getNodeParameter('temperature', itemIndex, ''),
          );
          const maxTokens = parseOptionalMaxTokens(
            this.getNodeParameter('maxTokens', itemIndex, 0),
          );
          const cacheTtlPolicy = asString(this.getNodeParameter('cacheTtlPolicy', itemIndex, ''));
          const sessionId = asString(this.getNodeParameter('sessionId', itemIndex, ''));

          const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
          if (systemPrompt.length > 0) {
            messages.push({ role: 'system', content: systemPrompt });
          }
          messages.push({ role: 'user', content: userPrompt });

          const body: IDataObject = {
            model: effectiveModel,
            messages,
          };
          if (fallbackChain.length > 1) {
            body['models'] = fallbackChain;
          }
          if (temperature !== undefined) {
            body['temperature'] = temperature;
          }
          if (maxTokens !== undefined) {
            body['max_tokens'] = maxTokens;
          }

          const headers = buildLlmForkHeaders({
            apiKey,
            workflowTag,
            sessionId,
            cacheTtlPolicy,
            contentType: 'application/json',
          });

          const response = await fetch(`${baseUrl}/v1/chat/completions`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
          });
          await assertOkResponse(response, apiKey);
          const raw = await parseJsonResponse(response);
          const telemetry = extractTelemetryHeaders(response.headers);

          returnData.push({
            json: {
              operation,
              content: extractChatContent(raw),
              model: typeof raw['model'] === 'string' ? raw['model'] : effectiveModel,
              usage: raw['usage'] ?? null,
              telemetry,
              raw,
            },
            pairedItem: { item: itemIndex },
          });
        } else if (operation === 'embeddings') {
          const embeddingModel =
            asString(
              this.getNodeParameter('embeddingModel', itemIndex, DEFAULT_EMBEDDING_MODEL),
            ).trim() || DEFAULT_EMBEDDING_MODEL;
          const embeddingInput = asString(
            this.getNodeParameter('embeddingInput', itemIndex, ''),
          );
          if (embeddingInput.trim().length === 0) {
            throw new Error('embeddingInput is required for embeddings');
          }

          const headers = buildLlmForkHeaders({
            apiKey,
            workflowTag,
            contentType: 'application/json',
          });

          const response = await fetch(`${baseUrl}/v1/embeddings`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: embeddingModel,
              input: embeddingInput,
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });
          await assertOkResponse(response, apiKey);
          const raw = await parseJsonResponse(response);
          const telemetry = extractTelemetryHeaders(response.headers);

          returnData.push({
            json: {
              operation,
              data: raw['data'] ?? [],
              model: typeof raw['model'] === 'string' ? raw['model'] : embeddingModel,
              usage: raw['usage'] ?? null,
              telemetry,
              raw,
            },
            pairedItem: { item: itemIndex },
          });
        } else if (operation === 'transcribeAudio') {
          const audioModel =
            asString(this.getNodeParameter('audioModel', itemIndex, DEFAULT_AUDIO_MODEL)).trim() ||
            DEFAULT_AUDIO_MODEL;
          const audioBase64 = asString(this.getNodeParameter('audioBase64', itemIndex, ''));
          const filename =
            asString(this.getNodeParameter('filename', itemIndex, DEFAULT_AUDIO_FILENAME)).trim() ||
            DEFAULT_AUDIO_FILENAME;
          const mimeType =
            asString(
              this.getNodeParameter('mimeType', itemIndex, DEFAULT_AUDIO_MIME_TYPE),
            ).trim() || DEFAULT_AUDIO_MIME_TYPE;
          const language = asString(this.getNodeParameter('language', itemIndex, '')).trim();

          const audioBuffer = validateAudioBase64(audioBase64);
          const formData = new FormData();
          formData.append(
            'file',
            new Blob([new Uint8Array(audioBuffer)], { type: mimeType }),
            filename,
          );
          formData.append('model', audioModel);
          if (language.length > 0) {
            formData.append('language', language);
          }

          // Do not set Content-Type manually so fetch injects the multipart boundary.
          const headers = buildLlmForkHeaders({
            apiKey,
            workflowTag,
          });

          const response = await fetch(`${baseUrl}/v1/audio/transcriptions`, {
            method: 'POST',
            headers,
            body: formData,
            signal: AbortSignal.timeout(timeoutMs),
          });
          await assertOkResponse(response, apiKey);
          const raw = await parseJsonResponse(response);
          const telemetry = extractTelemetryHeaders(response.headers);

          returnData.push({
            json: {
              operation,
              text: typeof raw['text'] === 'string' ? raw['text'] : null,
              model: audioModel,
              telemetry,
              raw,
            },
            pairedItem: { item: itemIndex },
          });
        } else if (operation === 'ping') {
          const headers = buildLlmForkHeaders({
            apiKey,
            workflowTag,
            contentType: 'application/json',
          });

          const response = await fetch(`${baseUrl}/v1/chat/completions`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: PING_MODEL,
              messages: [{ role: 'user', content: 'ping' }],
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });
          await assertOkResponse(response, apiKey);
          const raw = await parseJsonResponse(response);
          const telemetry = extractTelemetryHeaders(response.headers);

          returnData.push({
            json: {
              operation,
              content: extractChatContent(raw),
              model: typeof raw['model'] === 'string' ? raw['model'] : PING_MODEL,
              usage: raw['usage'] ?? null,
              telemetry,
              raw,
            },
            pairedItem: { item: itemIndex },
          });
        } else if (operation === 'listModels') {
          const headers = buildLlmForkHeaders({
            apiKey,
            workflowTag,
          });

          const response = await fetch(`${baseUrl}/v1/models`, {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(timeoutMs),
          });
          await assertOkResponse(response, apiKey);
          const raw = await parseJsonResponse(response);
          const telemetry = extractTelemetryHeaders(response.headers);

          returnData.push({
            json: {
              operation,
              models: raw['data'] ?? [],
              telemetry,
              raw,
            },
            pairedItem: { item: itemIndex },
          });
        } else {
          throw new Error(`Unsupported LLMFork operation: ${operation}`);
        }
      } catch (err: unknown) {
        const rawMessage = err instanceof Error ? err.message : 'Unknown error';
        const redactedMessage = redactSecrets(rawMessage, [apiKey]);
        const status = err instanceof LlmForkHttpError ? err.status : null;

        if (this.continueOnFail()) {
          returnData.push({
            json: {
              error: redactedMessage,
              status,
            },
            pairedItem: { item: itemIndex },
          });
          continue;
        }

        if (status !== null) {
          throw new LlmForkHttpError(status, redactedMessage);
        }
        throw new Error(redactedMessage);
      }
    }

    return [returnData];
  }
}
