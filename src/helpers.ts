export const DEFAULT_BASE_URL = 'https://api.llmfork.com';
export const DEFAULT_CHAT_MODEL = 'deepseek/deepseek-v4.1-flash';
export const BUDGET_GUARD_MODEL = 'llmfork/budget-guard';
export const PING_MODEL = 'llmfork/ping';
export const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';
export const DEFAULT_AUDIO_MODEL = 'openai/whisper-1';
export const DEFAULT_AUDIO_FILENAME = 'voice-note.ogg';
export const DEFAULT_AUDIO_MIME_TYPE = 'audio/ogg';
export const DEFAULT_TIMEOUT_MS = 60_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 300_000;
export const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
export const MAX_ERROR_TEXT_CHARS = 2_048;

const MAX_TAG_LENGTH = 64;
const MAX_SESSION_ID_LENGTH = 64;
const MICRO_USD_SCALE = 1_000_000n;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001f\u007f]+/g;
const MICRO_USD_INT_RE = /^-?\d+$/;
const BASE64_DATA_URI_RE = /^data:[^;,]+(?:;[^;,=]+=[^;,]+)*;base64,/i;
const BASE64_STRICT_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const TEMPERATURE_DECIMAL_RE = /^(?:0(?:\.\d+)?|1(?:\.\d+)?|2(?:\.0+)?)$/;
const POSITIVE_INT_RE = /^\d+$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const VALID_CACHE_TTL_POLICIES = new Set<string>(['default_5m', 'auto_1h']);
const VIRTUAL_MODELS = new Set<string>([PING_MODEL, BUDGET_GUARD_MODEL]);

export type CacheTtlPolicy = 'default_5m' | 'auto_1h';

export interface BuildLlmForkHeadersParams {
  apiKey: string;
  workflowTag?: string;
  sessionId?: string;
  cacheTtlPolicy?: string;
  contentType?: string;
}

export interface TelemetryHeaders extends Record<string, string | null> {
  requestId: string | null;
  resolvedModel: string | null;
  upstreamClass: string | null;
  cacheRatio: string | null;
  cacheTtl: string | null;
  loopSavedUusd: string | null;
  loopSavedUsd: string | null;
  keyBudgetLimitUusd: string | null;
  keyBudgetLimitUsd: string | null;
  keyBudgetRemainingUusd: string | null;
  keyBudgetRemainingUsd: string | null;
  errorCode: string | null;
  mode: string | null;
  costUusd: string | null;
  costUsd: string | null;
  settlementStatus: string | null;
}

export function normalizeBaseUrl(rawBaseUrl: string | undefined): string {
  if (rawBaseUrl === undefined) {
    return DEFAULT_BASE_URL;
  }
  if (CONTROL_CHAR_RE.test(rawBaseUrl)) {
    throw new Error('Base URL must not contain control characters');
  }
  const trimmed = rawBaseUrl.trim();
  if (trimmed.length === 0) {
    return DEFAULT_BASE_URL;
  }
  if (trimmed.includes('?')) {
    throw new Error('Base URL must not contain a query string');
  }
  if (trimmed.includes('#')) {
    throw new Error('Base URL must not contain a fragment');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Base URL must be a valid URL');
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Base URL must not contain embedded credentials');
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Base URL must not contain a query string or fragment');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (parsed.protocol === 'http:') {
    if (!LOOPBACK_HOSTS.has(hostname)) {
      throw new Error('Plaintext HTTP base URL is allowed strictly for loopback hosts');
    }
  } else if (parsed.protocol !== 'https:') {
    throw new Error('Base URL must use https:// (or http:// for loopback only)');
  }

  const withoutTrailingSlashes = trimmed.replace(/\/+$/, '');
  const withoutV1 = withoutTrailingSlashes.replace(/\/v1$/i, '');
  return withoutV1.replace(/\/+$/, '');
}

export function parseMicroUsdHeader(raw: string | null | undefined): bigint | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !MICRO_USD_INT_RE.test(trimmed)) {
    return null;
  }
  return BigInt(trimmed);
}

export function formatMicroUsdToUsd(uusd: bigint): string {
  const isNegative = uusd < 0n;
  const abs = isNegative ? -uusd : uusd;
  const whole = abs / MICRO_USD_SCALE;
  const frac = (abs % MICRO_USD_SCALE).toString().padStart(6, '0');
  return `${isNegative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function parseFallbackModels(raw: string | undefined, primaryModel: string): string[] {
  const primary = primaryModel.trim();
  const result: string[] = [];
  const seen = new Set<string>();

  if (primary.length > 0) {
    result.push(primary);
    seen.add(primary);
  }

  if (raw === undefined || raw.trim().length === 0) {
    return result;
  }

  const parts = raw.split(/[,\r\n]+/);
  const fallbackEntries: string[] = [];
  for (const part of parts) {
    const cleaned = part.trim();
    if (cleaned.length > 0) {
      fallbackEntries.push(cleaned);
    }
  }

  if (fallbackEntries.length > 0) {
    const normalizedPrimary = primary.toLowerCase();
    if (normalizedPrimary === BUDGET_GUARD_MODEL) {
      throw new Error(
        'Cannot combine budgetGuard with fallbackModels; llmfork/budget-guard must not be placed inside models[]',
      );
    }
    if (VIRTUAL_MODELS.has(normalizedPrimary)) {
      throw new Error(
        `Virtual model "${primary}" must not be combined with fallbackModels / models[]`,
      );
    }
    for (const entry of fallbackEntries) {
      if (VIRTUAL_MODELS.has(entry.toLowerCase())) {
        throw new Error(
          `Virtual model "${entry}" must not be placed inside fallbackModels / models[]`,
        );
      }
      if (!seen.has(entry)) {
        result.push(entry);
        seen.add(entry);
      }
    }
  }

  return result;
}

function sanitizeHeaderValue(raw: string | undefined, maxLen: number): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const cleaned = raw.replace(CONTROL_CHAR_GLOBAL_RE, '').trim().slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function buildLlmForkHeaders(params: BuildLlmForkHeadersParams): Record<string, string> {
  if (CONTROL_CHAR_RE.test(params.apiKey)) {
    throw new Error('API key must not contain control characters');
  }
  const apiKey = params.apiKey.trim();
  if (apiKey.length === 0) {
    throw new Error('LLMFork API key is required');
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
  };

  const workflowTag = sanitizeHeaderValue(params.workflowTag, MAX_TAG_LENGTH);
  if (workflowTag !== undefined) {
    headers['X-LLMFork-Tag'] = workflowTag;
  }

  const sessionId = sanitizeHeaderValue(params.sessionId, MAX_SESSION_ID_LENGTH);
  if (sessionId !== undefined) {
    headers['X-LLMFork-Session-Id'] = sessionId;
  }

  if (params.cacheTtlPolicy !== undefined) {
    const trimmedPolicy = params.cacheTtlPolicy.trim();
    if (trimmedPolicy.length > 0) {
      if (!VALID_CACHE_TTL_POLICIES.has(trimmedPolicy)) {
        throw new Error("cacheTtlPolicy must be 'default_5m' or 'auto_1h'");
      }
      headers['X-LLMFork-Cache-TTL-Policy'] = trimmedPolicy;
    }
  }

  if (params.contentType !== undefined) {
    const contentType = sanitizeHeaderValue(params.contentType, 128);
    if (contentType !== undefined) {
      headers['Content-Type'] = contentType;
    }
  }

  return headers;
}

export function redactSecrets(text: string, extraSecrets?: readonly string[]): string {
  let out = text;

  if (extraSecrets !== undefined && extraSecrets.length > 0) {
    const filtered = extraSecrets
      .filter((secret): secret is string => secret.length > 0)
      .sort((a, b) => b.length - a.length);
    for (const secret of filtered) {
      out = out.split(secret).join('[REDACTED]');
    }
  }

  return out
    .replace(/\bBearer\s+[^\s"',;)}]+/gi, 'Bearer [REDACTED]')
    .replace(/sk-lfrk-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]');
}

function getTrimmedHeader(headers: Headers, name: string): string | null {
  const value = headers.get(name);
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function extractTelemetryHeaders(headers: Headers): TelemetryHeaders {
  const loopSavedRaw = getTrimmedHeader(headers, 'x-llmfork-loop-saved-uusd');
  const loopSavedParsed = parseMicroUsdHeader(loopSavedRaw);
  const budgetLimitRaw = getTrimmedHeader(headers, 'x-llmfork-key-budget-limit-uusd');
  const budgetLimitParsed = parseMicroUsdHeader(budgetLimitRaw);
  const budgetRemainingRaw = getTrimmedHeader(headers, 'x-llmfork-key-budget-remaining-uusd');
  const budgetRemainingParsed = parseMicroUsdHeader(budgetRemainingRaw);
  const costRaw = getTrimmedHeader(headers, 'x-llmfork-cost-uusd');
  const costParsed = parseMicroUsdHeader(costRaw);

  return {
    requestId: getTrimmedHeader(headers, 'x-request-id'),
    resolvedModel: getTrimmedHeader(headers, 'x-llmfork-resolved-model'),
    upstreamClass: getTrimmedHeader(headers, 'x-llmfork-upstream-class'),
    cacheRatio: getTrimmedHeader(headers, 'x-llmfork-cache-ratio'),
    cacheTtl: getTrimmedHeader(headers, 'x-llmfork-cache-ttl'),
    loopSavedUusd: loopSavedRaw,
    loopSavedUsd: loopSavedParsed !== null ? formatMicroUsdToUsd(loopSavedParsed) : null,
    keyBudgetLimitUusd: budgetLimitRaw,
    keyBudgetLimitUsd:
      budgetLimitParsed !== null ? formatMicroUsdToUsd(budgetLimitParsed) : null,
    keyBudgetRemainingUusd: budgetRemainingRaw,
    keyBudgetRemainingUsd:
      budgetRemainingParsed !== null ? formatMicroUsdToUsd(budgetRemainingParsed) : null,
    errorCode: getTrimmedHeader(headers, 'x-llmfork-error-code'),
    mode: getTrimmedHeader(headers, 'x-llmfork-mode'),
    costUusd: costRaw,
    costUsd: costParsed !== null ? formatMicroUsdToUsd(costParsed) : null,
    settlementStatus: getTrimmedHeader(headers, 'x-llmfork-settlement-status'),
  };
}

export function validateAudioBase64(raw: string): Buffer {
  const withoutPrefix = raw.trim().replace(BASE64_DATA_URI_RE, '');
  const cleaned = withoutPrefix.replace(/[\r\n\t ]+/g, '');

  if (cleaned.length === 0) {
    throw new Error('Audio base64 payload must not be empty');
  }
  if (cleaned.length % 4 !== 0 || !BASE64_STRICT_RE.test(cleaned)) {
    throw new Error('Audio base64 payload is invalid');
  }

  // Compute exact decoded byte length in BigInt before allocating the buffer.
  const paddingBytes = cleaned.endsWith('==') ? 2n : cleaned.endsWith('=') ? 1n : 0n;
  const decodedLengthEstimate = (BigInt(cleaned.length) * 3n) / 4n - paddingBytes;
  const maxBytesBigInt = BigInt(MAX_AUDIO_BYTES);

  if (decodedLengthEstimate <= 0n) {
    throw new Error('Audio base64 payload must decode to non-empty bytes');
  }
  if (decodedLengthEstimate > maxBytesBigInt) {
    throw new Error(`Audio payload exceeds maximum allowed size (${MAX_AUDIO_BYTES} bytes)`);
  }

  const decoded = Buffer.from(cleaned, 'base64');
  if (decoded.length === 0) {
    throw new Error('Audio base64 payload must decode to non-empty bytes');
  }
  if (decoded.length > MAX_AUDIO_BYTES) {
    throw new Error(`Audio payload exceeds maximum allowed size (${MAX_AUDIO_BYTES} bytes)`);
  }

  return decoded;
}

export function parseTimeoutMs(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_TIMEOUT_MS;
  }

  let value: number;
  if (typeof raw === 'number') {
    if (raw <= 0 || raw % 1 !== 0 || raw !== raw) {
      throw new Error('timeoutMs must be a positive integer');
    }
    value = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return DEFAULT_TIMEOUT_MS;
    }
    if (!POSITIVE_INT_RE.test(trimmed)) {
      throw new Error('timeoutMs must be a positive integer');
    }
    const parsedBigInt = BigInt(trimmed);
    const minBigInt = BigInt(MIN_TIMEOUT_MS);
    const maxBigInt = BigInt(MAX_TIMEOUT_MS);
    if (parsedBigInt <= 0n) {
      throw new Error('timeoutMs must be a positive integer');
    }
    if (parsedBigInt < minBigInt) {
      return MIN_TIMEOUT_MS;
    }
    if (parsedBigInt > maxBigInt) {
      return MAX_TIMEOUT_MS;
    }
    value = parseInt(parsedBigInt.toString(), 10);
  } else {
    throw new Error('timeoutMs must be a positive integer');
  }

  if (value < MIN_TIMEOUT_MS) {
    return MIN_TIMEOUT_MS;
  }
  if (value > MAX_TIMEOUT_MS) {
    return MAX_TIMEOUT_MS;
  }
  return value;
}

export function parseOptionalTemperature(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }

  if (typeof raw === 'number') {
    if (raw >= 0 && raw <= 2) {
      return raw;
    }
    throw new Error('temperature must be a finite number between 0 and 2');
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    if (!TEMPERATURE_DECIMAL_RE.test(trimmed)) {
      throw new Error('temperature must be a finite number between 0 and 2');
    }
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === 'number' && parsed >= 0 && parsed <= 2) {
      return parsed;
    }
  }

  throw new Error('temperature must be a finite number between 0 and 2');
}

export function parseOptionalMaxTokens(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }

  if (typeof raw === 'number') {
    if (raw === 0) {
      return undefined;
    }
    if (raw > 0 && raw % 1 === 0 && raw <= 1_000_000) {
      return raw;
    }
    throw new Error('maxTokens must be an integer between 1 and 1000000');
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    if (!POSITIVE_INT_RE.test(trimmed)) {
      throw new Error('maxTokens must be an integer between 1 and 1000000');
    }
    const parsedBigInt = BigInt(trimmed);
    if (parsedBigInt === 0n) {
      return undefined;
    }
    if (parsedBigInt >= 1n && parsedBigInt <= 1_000_000n) {
      return parseInt(parsedBigInt.toString(), 10);
    }
  }

  throw new Error('maxTokens must be an integer between 1 and 1000000');
}
