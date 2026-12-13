// Key Relay — pure logic (no DOM, no SillyTavern imports; tested with node --test)

export const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    rotationMode: 'random', // 'random' | 'round-robin'
    maxRetries: 1, // 0 = rotate only (no auto-retry), 1..5 = retry up to N backup keys
    retryDelayMs: 350,
    notifications: true,
    followChatCompletionSource: true,
    rotateAuthErrors: true,
    rotateQuotaErrors: true,
    rotateCreditErrors: true,
    rotateProhibitedContent: true,
    rotateServerErrors: false,
    quotaCooldownSeconds: 90,
    authCooldownMinutes: 1440,
    creditCooldownMinutes: 60,
    serverCooldownSeconds: 20,
    selectedProvider: 'makersuite',
    keyPageSize: 10,
    cooldowns: {},
    lastEvent: null,
    diagnostics: [],
});

export const MAX_DIAGNOSTICS = 5;
export const MAX_ERROR_DETAIL_LENGTH = 360;

/**
 * Built-in Chat Completion providers shared across TauriTavern and SillyTavern.
 * Ordered with the most commonly multi-keyed providers first.
 */
export const PROVIDER_LIST = Object.freeze([
    Object.freeze({
        id: 'makersuite',
        label: 'Google AI Studio',
        source: 'makersuite',
        secretKey: 'api_key_makersuite',
        placeholder: 'AIza... หรือ AQ....',
        prefixes: ['AIza', 'AQ.'],
        patterns: [],
    }),
    Object.freeze({
        id: 'openrouter',
        label: 'OpenRouter',
        source: 'openrouter',
        secretKey: 'api_key_openrouter',
        placeholder: 'sk-or-v1-...',
        prefixes: ['sk-or-'],
        patterns: [],
    }),
    Object.freeze({
        id: 'xai',
        label: 'xAI (Grok)',
        source: 'xai',
        secretKey: 'api_key_xai',
        placeholder: 'xai-...',
        prefixes: ['xai-'],
        patterns: [],
    }),
    Object.freeze({
        id: 'zai',
        label: 'Z.AI (GLM)',
        source: 'zai',
        secretKey: 'api_key_zai',
        placeholder: 'id.secret',
        prefixes: [],
        patterns: [/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/],
    }),
    Object.freeze({
        id: 'deepseek',
        label: 'DeepSeek',
        source: 'deepseek',
        secretKey: 'api_key_deepseek',
        placeholder: 'sk-...',
        prefixes: ['sk-'],
        patterns: [],
    }),
    Object.freeze({
        id: 'claude',
        label: 'Claude',
        source: 'claude',
        secretKey: 'api_key_claude',
        placeholder: 'sk-ant-...',
        prefixes: ['sk-ant-'],
        patterns: [],
    }),
    Object.freeze({
        id: 'openai',
        label: 'OpenAI',
        source: 'openai',
        secretKey: 'api_key_openai',
        placeholder: 'sk-...',
        prefixes: ['sk-'],
        patterns: [],
    }),
    Object.freeze({
        id: 'custom',
        label: 'Custom (OpenAI-compatible)',
        source: 'custom',
        secretKey: 'api_key_custom',
        placeholder: 'API key สำหรับ Custom endpoint',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'vertexai',
        label: 'Google Vertex AI',
        source: 'vertexai',
        secretKey: 'api_key_vertexai',
        placeholder: 'AQ.... หรือ API key',
        prefixes: ['AQ.', 'AIza'],
        patterns: [],
    }),
    Object.freeze({
        id: 'nanogpt',
        label: 'NanoGPT',
        source: 'nanogpt',
        secretKey: 'api_key_nanogpt',
        placeholder: 'NanoGPT API key',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'chutes',
        label: 'Chutes',
        source: 'chutes',
        secretKey: 'api_key_chutes',
        placeholder: 'cpk_...',
        prefixes: ['cpk_'],
        patterns: [],
    }),
    Object.freeze({
        id: 'electronhub',
        label: 'Electron Hub',
        source: 'electronhub',
        secretKey: 'api_key_electronhub',
        placeholder: 'ek-...',
        prefixes: ['ek-'],
        patterns: [],
    }),
    Object.freeze({
        id: 'groq',
        label: 'Groq',
        source: 'groq',
        secretKey: 'api_key_groq',
        placeholder: 'gsk_...',
        prefixes: ['gsk_'],
        patterns: [],
    }),
    Object.freeze({
        id: 'mistralai',
        label: 'Mistral AI',
        source: 'mistralai',
        secretKey: 'api_key_mistralai',
        placeholder: 'Mistral API key',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'moonshot',
        label: 'Moonshot AI',
        source: 'moonshot',
        secretKey: 'api_key_moonshot',
        placeholder: 'sk-...',
        prefixes: ['sk-'],
        patterns: [],
    }),
    Object.freeze({
        id: 'siliconflow',
        label: 'SiliconFlow',
        source: 'siliconflow',
        secretKey: 'api_key_siliconflow',
        placeholder: 'sk-...',
        prefixes: ['sk-'],
        patterns: [],
    }),
    Object.freeze({
        id: 'fireworks',
        label: 'Fireworks AI',
        source: 'fireworks',
        secretKey: 'api_key_fireworks',
        placeholder: 'fw_...',
        prefixes: ['fw_'],
        patterns: [],
    }),
    Object.freeze({
        id: 'cohere',
        label: 'Cohere',
        source: 'cohere',
        secretKey: 'api_key_cohere',
        placeholder: 'Cohere API key',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'perplexity',
        label: 'Perplexity',
        source: 'perplexity',
        secretKey: 'api_key_perplexity',
        placeholder: 'pplx-...',
        prefixes: ['pplx-'],
        patterns: [],
    }),
    Object.freeze({
        id: 'aimlapi',
        label: 'AI/ML API',
        source: 'aimlapi',
        secretKey: 'api_key_aimlapi',
        placeholder: 'AI/ML API key',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'cometapi',
        label: 'CometAPI',
        source: 'cometapi',
        secretKey: 'api_key_cometapi',
        placeholder: 'sk-...',
        prefixes: ['sk-'],
        patterns: [],
    }),
    Object.freeze({
        id: 'minimax',
        label: 'MiniMax',
        source: 'minimax',
        secretKey: 'api_key_minimax',
        placeholder: 'MiniMax API key',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'azure_openai',
        label: 'Azure OpenAI',
        source: 'azure_openai',
        secretKey: 'api_key_azure_openai',
        placeholder: 'Azure API key',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'aws_bedrock',
        label: 'AWS Bedrock',
        source: 'aws_bedrock',
        secretKey: 'api_key_aws_bedrock',
        placeholder: 'AWS Bedrock API key',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'workers_ai',
        label: 'Cloudflare Workers AI',
        source: 'workers_ai',
        secretKey: 'api_key_workers_ai',
        placeholder: 'Cloudflare API token',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'pollinations',
        label: 'Pollinations',
        source: 'pollinations',
        secretKey: 'api_key_pollinations',
        placeholder: 'Pollinations API key',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'opencode',
        label: 'OpenCode',
        source: 'opencode',
        secretKey: 'api_key_opencode',
        placeholder: 'OpenCode API key',
        prefixes: [],
        patterns: [],
    }),
    Object.freeze({
        id: 'ai21',
        label: 'AI21',
        source: 'ai21',
        secretKey: 'api_key_ai21',
        placeholder: 'AI21 API key',
        prefixes: [],
        patterns: [],
    }),
]);

export const PROVIDERS = Object.freeze(
    Object.fromEntries(PROVIDER_LIST.map(provider => [provider.id, provider])),
);

/**
 * Resolve a Chat Completion source name to its provider descriptor.
 * Handles Vertex AI auth modes and unknown future providers that have matching
 * `api_key_<source>` secrets in the store.
 */
export function resolveProvider(source, { vertexaiAuthMode = 'express', secretState = null } = {}) {
    const id = String(source || '').trim().toLowerCase();
    if (!id) return null;

    const known = PROVIDERS[id];
    if (known) {
        if (id === 'vertexai' && vertexaiAuthMode === 'full') {
            return {
                ...known,
                secretKey: 'vertexai_service_account_json',
                placeholder: 'Vertex AI Service Account JSON',
                prefixes: [],
                patterns: [],
            };
        }
        return known;
    }

    const fallbackSecretKey = `api_key_${id}`;
    if (secretState && Array.isArray(secretState[fallbackSecretKey])) {
        return {
            id,
            label: id,
            source: id,
            secretKey: fallbackSecretKey,
            placeholder: 'API key',
            prefixes: [],
            patterns: [],
        };
    }

    return null;
}

export function safeNumber(value, fallback, min, max) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
}

export function normalizeSettings(raw) {
    const loaded = raw && typeof raw === 'object' ? raw : {};
    const out = {
        ...DEFAULT_SETTINGS,
        ...loaded,
        rotationMode: loaded.rotationMode === 'round-robin' ? 'round-robin' : 'random',
        maxRetries: Math.round(safeNumber(loaded.maxRetries, DEFAULT_SETTINGS.maxRetries, 0, 5)),
        retryDelayMs: Math.round(safeNumber(loaded.retryDelayMs, DEFAULT_SETTINGS.retryDelayMs, 0, 5000)),
        quotaCooldownSeconds: Math.round(safeNumber(loaded.quotaCooldownSeconds, DEFAULT_SETTINGS.quotaCooldownSeconds, 5, 86400)),
        authCooldownMinutes: Math.round(safeNumber(loaded.authCooldownMinutes, DEFAULT_SETTINGS.authCooldownMinutes, 1, 10080)),
        creditCooldownMinutes: Math.round(safeNumber(loaded.creditCooldownMinutes, DEFAULT_SETTINGS.creditCooldownMinutes, 1, 10080)),
        serverCooldownSeconds: Math.round(safeNumber(loaded.serverCooldownSeconds, DEFAULT_SETTINGS.serverCooldownSeconds, 5, 3600)),
        keyPageSize: Math.round(safeNumber(loaded.keyPageSize, DEFAULT_SETTINGS.keyPageSize, 5, 50)),
        selectedProvider: typeof loaded.selectedProvider === 'string' && loaded.selectedProvider.trim()
            ? loaded.selectedProvider.trim().toLowerCase()
            : DEFAULT_SETTINGS.selectedProvider,
        cooldowns: {},
        diagnostics: Array.isArray(loaded.diagnostics) ? loaded.diagnostics.slice(0, MAX_DIAGNOSTICS) : [],
    };

    if (loaded.cooldowns && typeof loaded.cooldowns === 'object') {
        for (const [providerId, map] of Object.entries(loaded.cooldowns)) {
            if (map && typeof map === 'object') {
                out.cooldowns[providerId] = { ...map };
            }
        }
    }

    return out;
}

export function pruneCooldowns(cooldowns, now = Date.now()) {
    if (!cooldowns || typeof cooldowns !== 'object') return false;
    let changed = false;
    for (const [providerId, map] of Object.entries(cooldowns)) {
        if (!map || typeof map !== 'object') {
            delete cooldowns[providerId];
            changed = true;
            continue;
        }
        for (const [secretId, expiry] of Object.entries(map)) {
            const ts = Number(expiry);
            if (!Number.isFinite(ts) || ts <= now) {
                delete map[secretId];
                changed = true;
            }
        }
    }
    return changed;
}

export function cooldownRemaining(cooldowns, providerId, secretId, now = Date.now()) {
    const expiry = Number(cooldowns?.[providerId]?.[secretId] || 0);
    return Math.max(0, expiry - now);
}

export function formatRemainingTh(ms) {
    if (ms <= 0) return '';
    const sec = Math.ceil(ms / 1000);
    if (sec < 60) return `${sec} วินาที`;
    const min = Math.ceil(sec / 60);
    if (min < 60) return `${min} นาที`;
    const hr = Math.ceil(min / 60);
    return `${hr} ชั่วโมง`;
}

export function getCooldownDuration(settings, failure) {
    switch (failure?.kind) {
        case 'auth':
            return safeNumber(settings?.authCooldownMinutes, DEFAULT_SETTINGS.authCooldownMinutes, 1, 10080) * 60_000;
        case 'quota':
            return safeNumber(settings?.quotaCooldownSeconds, DEFAULT_SETTINGS.quotaCooldownSeconds, 5, 86400) * 1000;
        case 'credit':
            return safeNumber(settings?.creditCooldownMinutes, DEFAULT_SETTINGS.creditCooldownMinutes, 1, 10080) * 60_000;
        case 'server':
            return safeNumber(settings?.serverCooldownSeconds, DEFAULT_SETTINGS.serverCooldownSeconds, 5, 3600) * 1000;
        case 'generation':
            // Gemini PROHIBITED_CONTENT is usually prompt/node-specific; keep a short cooldown so we don't lock the key.
            return 15_000;
        default:
            return 0;
    }
}

export function isRotationEnabled(settings, failure) {
    if (!settings || !failure) return false;
    switch (failure.kind) {
        case 'auth': return Boolean(settings.rotateAuthErrors);
        case 'quota': return Boolean(settings.rotateQuotaErrors);
        case 'credit': return Boolean(settings.rotateCreditErrors);
        case 'generation': return Boolean(settings.rotateProhibitedContent);
        case 'server': return Boolean(settings.rotateServerErrors);
        default: return false;
    }
}

/**
 * Pick the next ready backup key.
 * - random: uniformly picks among ready non-active keys
 * - round-robin: walks in list order starting right after activeId, wrapping around
 */
export function pickNextKey(secrets, { activeId = null, providerCooldowns = {}, now = Date.now(), mode = 'random', rng = Math.random } = {}) {
    if (!Array.isArray(secrets) || secrets.length < 2) return null;

    const isReady = (secret) => (
        Boolean(secret?.id)
        && secret.id !== activeId
        && Number(providerCooldowns?.[secret.id] || 0) <= now
    );

    if (mode === 'round-robin') {
        const startIdx = secrets.findIndex(s => s.id === activeId);
        const offset = startIdx >= 0 ? startIdx + 1 : 0;
        for (let step = 0; step < secrets.length; step++) {
            const candidate = secrets[(offset + step) % secrets.length];
            if (isReady(candidate)) return candidate;
        }
        return null;
    }

    const ready = secrets.filter(isReady);
    if (!ready.length) return null;
    const pick = Math.min(ready.length - 1, Math.max(0, Math.floor(rng() * ready.length)));
    return ready[pick];
}

// ── Redaction & text helpers ──────────────────────────────────────────────────

export function redactSensitiveText(value) {
    let text = String(value || '');
    const rules = [
        [/AIza[A-Za-z0-9_-]{15,}/g, '[REDACTED_GOOGLE_KEY]'],
        [/AQ\.[A-Za-z0-9._-]{10,}/g, '[REDACTED_GOOGLE_AUTH_KEY]'],
        [/sk-or-v1-[A-Za-z0-9_-]{10,}/gi, '[REDACTED_OPENROUTER_KEY]'],
        [/sk-ant-[A-Za-z0-9_-]{10,}/gi, '[REDACTED_ANTHROPIC_KEY]'],
        [/\bxai-[A-Za-z0-9_-]{10,}\b/gi, '[REDACTED_XAI_KEY]'],
        [/\bgsk_[A-Za-z0-9_-]{10,}\b/gi, '[REDACTED_GROQ_KEY]'],
        [/\bpplx-[A-Za-z0-9_-]{10,}\b/gi, '[REDACTED_PERPLEXITY_KEY]'],
        [/\bcpk_[A-Za-z0-9._-]{10,}\b/gi, '[REDACTED_CHUTES_KEY]'],
        [/\bsk-[A-Za-z0-9_-]{15,}\b/g, '[REDACTED_API_KEY]'],
        [/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED_TOKEN]'],
        [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]'],
        [/((?:api[_-]?key|token|password|secret|cookie|authorization|prompt|messages?|content|request[_-]?body)\s*[=:]\s*)[^\s,;"']+/gi, '$1[REDACTED]'],
        [/([?&](?:key|api_key|token|access_token|auth|signature|prompt|message|content)=)[^&#\s]+/gi, '$1[REDACTED]'],
        [/("|').{140,}?\1/g, '[REDACTED_LONG_TEXT]'],
    ];
    for (const [pattern, replacement] of rules) {
        text = text.replace(pattern, replacement);
    }
    return text;
}

export function collapseDiagnosticText(value, maxLength = MAX_ERROR_DETAIL_LENGTH) {
    const text = redactSensitiveText(value)
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!text) return '';
    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

// ── TauriTavern & SillyTavern error detection ─────────────────────────────────

const BUILTIN_API_ERROR_LABELS = Object.freeze([
    'API Error',
    'API 错误',
    'API 錯誤',
    'ข้อผิดพลาด API',
    'Ошибка API',
    'API エラー',
    'API 오류',
]);

function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * TauriTavern formats non-quiet chat failures as assistant text starting with:
 *   `[${translateSillyTavern('API Error', 'API Error')}]\n${message}`
 */
export function stripTauriErrorPrefix(text, extraLabels = []) {
    if (typeof text !== 'string') return { matched: false, message: '' };
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('[')) return { matched: false, message: '' };

    const labels = [...BUILTIN_API_ERROR_LABELS];
    for (const label of extraLabels || []) {
        const clean = String(label || '').trim();
        if (clean && !labels.includes(clean)) labels.push(clean);
    }

    for (const label of labels) {
        const re = new RegExp(`^\\[${escapeRegExp(label)}\\]\\s*(?:\\r?\\n|:)?\\s*([\\s\\S]*)$`, 'i');
        const match = trimmed.match(re);
        if (match) {
            return { matched: true, message: match[1].trim() };
        }
    }
    return { matched: false, message: '' };
}

/**
 * Extract an upstream HTTP status code embedded inside TauriTavern / ST error text,
 * e.g. "Google Gemini endpoint failed with status 429: Resource has been exhausted".
 */
export function extractEmbeddedStatus(bodyText) {
    const text = String(bodyText || '').trim();
    if (!text) return null;

    try {
        const parsed = JSON.parse(text);
        const err = parsed?.error || parsed?.errors?.[0];
        if (err && typeof err === 'object') {
            const numeric = Number(err.code || err.status);
            if ([400, 401, 402, 403, 404, 408, 413, 425, 429, 500, 502, 503, 504, 529].includes(numeric)) {
                return numeric;
            }
            if (err.status === 'UNAVAILABLE') return 503;
            if (err.type === 'overloaded_error' || err.code === 'overloaded_error') return 529;
        }
    } catch { /* plain text */ }

    const explicit = text.match(/\b(?:failed with status|http status|status code|http|status)\s*[:=]?\s*(401|402|403|404|408|413|425|429|500|502|503|504|529)\b/i);
    if (explicit) return Number(explicit[1]);

    const leading = text.match(/^(401|402|403|404|408|413|429|500|502|503|504|529)(?:\s|:|$)/);
    if (leading) return Number(leading[1]);

    if (/\bUNAVAILABLE\b/.test(text) && !/\bmodel\s+is\s+not\s+available\b/i.test(text)) return 503;
    if (/\boverloaded_error\b/i.test(text)) return 529;
    return null;
}

export function extractProviderError(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const raw = payload.error || payload.errors?.[0] || null;
    if (!raw) return null;

    if (raw === true) {
        const msg = collapseDiagnosticText(payload.message || payload.detail || 'Provider returned an error without details.');
        return {
            source: 'provider',
            status: extractEmbeddedStatus(msg),
            code: collapseDiagnosticText(payload.code || ''),
            message: msg,
            combined: collapseDiagnosticText([payload.code, msg].filter(Boolean).join(' ')),
        };
    }

    if (typeof raw === 'string') {
        const msg = collapseDiagnosticText(raw);
        return {
            source: 'provider',
            status: extractEmbeddedStatus(msg),
            code: '',
            message: msg,
            combined: msg,
        };
    }

    const code = collapseDiagnosticText(
        raw.code
        || raw.error_code
        || payload.code
        || (raw.status === 'UNAVAILABLE' ? raw.status : '')
        || (raw.type === 'overloaded_error' ? raw.type : ''),
    );
    const message = collapseDiagnosticText(
        raw.message
        || raw.detail
        || raw.error
        || raw.type
        || payload.message
        || (code ? `Provider error code: ${code}` : 'Provider returned an error object'),
    );
    const combined = collapseDiagnosticText([code, message].filter(Boolean).join(' '));
    const numericStatus = Number(raw.code || raw.status);
    const status = [400, 401, 402, 403, 404, 408, 413, 425, 429, 500, 502, 503, 504, 529].includes(numericStatus)
        ? numericStatus
        : extractEmbeddedStatus(combined);

    return { source: 'provider', status, code, message, combined };
}

function getGeminiBlockReason(payload) {
    if (!payload || typeof payload !== 'object') return null;

    const candidates = Array.isArray(payload.candidates) ? payload.candidates : null;
    const parts = candidates?.[0]?.content?.parts;
    const hasUsableText = Array.isArray(parts) && parts.some(
        part => part && part.thought !== true && (
            (typeof part.text === 'string' && part.text.trim().length > 0)
            || Boolean(part.functionCall)
            || Boolean(part.inlineData)
        ),
    );
    if (hasUsableText) return null;

    const blockReason = payload.promptFeedback?.blockReason;
    if (blockReason && String(blockReason).toUpperCase() !== 'BLOCK_REASON_UNSPECIFIED') {
        return `Prompt was blocked due to: ${blockReason}`;
    }

    const finishReason = candidates?.[0]?.finishReason;
    if (finishReason && /^(PROHIBITED_CONTENT|SAFETY|BLOCKLIST|SPII|RECITATION|IMAGE_SAFETY)$/i.test(String(finishReason))) {
        return `Google Gemini Candidate text empty. Finish reason: ${finishReason}`;
    }

    return null;
}

/**
 * Inspect a parsed JSON response from `/api/backends/chat-completions/generate`
 * (non-streaming). Detects standard provider errors, TauriTavern synthetic
 * `[API Error]` completions, and Gemini blocked/empty candidates.
 */
export function extractJsonPayloadError(payload, { apiErrorLabels = [] } = {}) {
    if (!payload || typeof payload !== 'object') return null;

    const direct = extractProviderError(payload) || extractProviderError(payload?.[0]);
    if (direct) return direct;

    // TauriTavern wraps non-stream chat failures in an OpenAI completion object
    // with id "tauritavern-error-<ts>" and content "[API Error]\n<message>".
    const assistantContent = payload?.choices?.[0]?.message?.content;
    if (typeof assistantContent === 'string' && assistantContent) {
        const isSyntheticId = typeof payload.id === 'string' && payload.id.startsWith('tauritavern-error-');
        const stripped = stripTauriErrorPrefix(assistantContent, apiErrorLabels);
        if (isSyntheticId || stripped.matched) {
            const rawMsg = stripped.matched ? stripped.message : assistantContent.trim();
            const message = collapseDiagnosticText(rawMsg || 'TauriTavern returned an API error');
            return {
                source: 'tauritavern',
                status: extractEmbeddedStatus(rawMsg),
                code: '',
                message,
                combined: message,
            };
        }
    }

    const geminiBlocked = getGeminiBlockReason(payload);
    if (geminiBlocked) {
        return {
            source: 'gemini-blocked',
            status: null,
            code: 'PROHIBITED_CONTENT',
            message: geminiBlocked,
            combined: geminiBlocked,
        };
    }

    return null;
}

/**
 * Extract the text payload carried by a single SSE chunk across all provider
 * stream formats (OpenAI, Gemini/Vertex, Claude, Cohere).
 */
function extractStreamChunkText(payload) {
    if (!payload || typeof payload !== 'object') return '';
    const choice = payload?.choices?.[0] || payload?.data?.choices?.[0] || null;
    if (typeof choice?.delta?.content === 'string') return choice.delta.content;
    if (typeof choice?.message?.content === 'string') return choice.message.content;

    const geminiParts = payload?.candidates?.[0]?.content?.parts;
    if (Array.isArray(geminiParts)) {
        const texts = geminiParts.map(p => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean);
        if (texts.length) return texts.join('');
    }

    if (typeof payload?.delta?.text === 'string') return payload.delta.text;
    if (typeof payload?.delta?.message?.content?.text === 'string') return payload.delta.message.content.text;
    return '';
}

/**
 * Inspect a single parsed SSE JSON event. Detects:
 * 1. Standard `{ error: ... }` frames
 * 2. TauriTavern synthetic error frames (`id: "tauritavern-error-chunk-..."` or
 *    `[API Error]\n...` in OpenAI, Gemini, Claude, or Cohere chunk shapes)
 * 3. Gemini blocked / empty candidate frames
 * 4. OpenAI-style error `finish_reason`
 */
export function extractStreamPayloadError(payload, { apiErrorLabels = [] } = {}) {
    if (!payload || typeof payload !== 'object') return null;

    const direct = extractProviderError(payload) || extractProviderError(payload?.[0]);
    if (direct) return direct;

    const chunkText = extractStreamChunkText(payload);
    const isSyntheticId = typeof payload.id === 'string' && payload.id.startsWith('tauritavern-error-');
    const stripped = stripTauriErrorPrefix(chunkText, apiErrorLabels);
    if (isSyntheticId || stripped.matched) {
        const rawMsg = stripped.matched ? stripped.message : chunkText.trim();
        const message = collapseDiagnosticText(rawMsg || 'TauriTavern stream error');
        return {
            source: 'tauritavern',
            status: extractEmbeddedStatus(rawMsg),
            code: '',
            message,
            combined: message,
        };
    }

    const geminiBlocked = getGeminiBlockReason(payload);
    if (geminiBlocked) {
        return {
            source: 'gemini-blocked',
            status: null,
            code: 'PROHIBITED_CONTENT',
            message: geminiBlocked,
            combined: geminiBlocked,
        };
    }

    const finishReason = payload?.choices?.[0]?.finish_reason;
    if (finishReason && /error|fail|insufficient|balance|permission|limit/i.test(String(finishReason))) {
        const message = `Stream finish_reason: ${finishReason}`;
        return { source: 'provider', status: null, code: String(finishReason), message, combined: message };
    }

    return null;
}

export function parseStreamPayloadLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed || trimmed === 'data: [DONE]' || trimmed === '[DONE]') return null;
    const payload = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
    if (!payload.startsWith('{') && !payload.startsWith('[')) return null;
    try {
        return JSON.parse(payload);
    } catch {
        return null;
    }
}

/**
 * Returns true if the SSE JSON event carries genuine assistant output (so the
 * interceptor should immediately release the stream without buffering further).
 * Always returns false for TauriTavern synthetic `[API Error]` chunks!
 */
export function streamPayloadHasVisibleOutput(payload, options = {}) {
    if (!payload || typeof payload !== 'object') return false;
    if (extractStreamPayloadError(payload, options)) return false;

    const choice = payload?.choices?.[0] || payload?.data?.choices?.[0] || null;
    const delta = choice?.delta || choice?.message || {};
    if (
        delta?.content
        || delta?.reasoning_content
        || delta?.reasoning
        || delta?.tool_calls?.length
        || delta?.function_call
    ) {
        return true;
    }

    // Google Gemini / Vertex AI stream chunks
    const parts = payload?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
        const hasPart = parts.some(
            part => part && (
                (typeof part.text === 'string' && part.text.length > 0)
                || Boolean(part.functionCall)
                || Boolean(part.inlineData)
            ),
        );
        if (hasPart) return true;
    }

    // Claude / Anthropic stream chunks
    if (
        payload?.delta?.text
        || payload?.delta?.thinking
        || payload?.content_block?.text
        || payload?.content_block?.thinking
    ) {
        return true;
    }

    // Cohere stream chunks
    if (payload?.delta?.message?.content?.text) {
        return true;
    }

    return Boolean(payload?.content || payload?.text);
}

// ── Failure classification ────────────────────────────────────────────────────

export function classifyFailure(status, bodyText = '') {
    const rawStatus = Number(status || 0);
    const embedded = extractEmbeddedStatus(bodyText);
    // ST non-streaming Google route (500) and TauriTavern quiet requests (502)
    // wrap upstream provider statuses in the body; prefer the embedded status.
    const effectiveStatus = ([500, 502].includes(rawStatus) && embedded)
        ? embedded
        : (rawStatus >= 400 ? rawStatus : (embedded || rawStatus));
    const text = String(bodyText || '').toLowerCase();

    // Explicit provider 503 / 529 take priority over keyword guesses.
    if (effectiveStatus === 503 || (embedded === 503 && [200, 500, 502].includes(rawStatus))) {
        return { kind: 'server', status: 503, code: 'unavailable', label: 'เซิร์ฟเวอร์ผู้ให้บริการไม่พร้อมใช้งาน (503)' };
    }
    if (effectiveStatus === 529 || /\boverloaded_error\b/i.test(text)) {
        return { kind: 'server', status: 529, code: 'overloaded', label: 'ผู้ให้บริการมีผู้ใช้งานหนาแน่น (529)' };
    }

    // Gemini blocked or empty candidates (both SillyTavern "Google AI Studio" and TauriTavern "Google Gemini").
    const geminiGenFailure = /(?:google\s+(?:ai\s+studio|gemini)\s+candidate\s+text\s+empty|google\s+(?:ai\s+studio|gemini)\s+api\s+returned\s+no\s+candidate|candidate\s+text\s+empty|prompt\s+was\s+blocked\s+due\s+to\s*:?\s*(?:prohibited_content|safety|blocklist|spii|recitation)|finish[_\s-]*reason.{0,50}(?:prohibited_content|safety|blocklist|spii|recitation)|\bprohibited_content\b)/i;
    if (geminiGenFailure.test(text)) {
        return {
            kind: 'generation',
            status: effectiveStatus || 200,
            code: 'generation-empty',
            label: 'Gemini ถูกกรองหรือไม่ได้คืนข้อความ (PROHIBITED_CONTENT)',
        };
    }

    const creditPattern = /(insufficient\s+(credits?|balance|funds)|account\s+balance\s+exhausted|account\s+is\s+in\s+arrears|in\s+arrears|please\s+recharge|recharge\s+and\s+try\s+again|payment\s+required|not\s+enough\s+(credits?|balance|funds)|credit\s+limit|prepaid\s+(credit|balance)|billing\s+(limit|issue)|subscription\s+plan.{0,80}(does\s+not|doesn['’]?t|not).{0,80}(include|access)|plan.{0,60}no\s+access|\b1113\b|\b1311\b)/i;
    const quotaPattern = /(resource_exhausted|quota|rate[\s_-]*limit|too\s+many\s+requests|requests?\s+per\s+(minute|day)|tokens?\s+per\s+(minute|day)|daily\s+call\s+limit|usage\s+limit\s+reached|weekly\s*\/?\s*monthly\s+limit|high\s+(concurrency|frequency)|\b1302\b|\b1303\b|\b1304\b|\b1305\b|\b1308\b|\b1310\b)/i;
    const authPattern = /(unauthenticated|unauthorized|forbidden|permission[_\s-]*denied|invalid\s+(?:x-)?(?:api[\s_-]*)?key|incorrect\s+(?:api[\s_-]*)?key|missing\s+(?:api[\s_-]*)?key|api[\s_-]*key\s*(?:is\s*)?(?:not\s*valid|invalid|expired|revoked|disabled)|expired\s+(?:api[\s_-]*)?key|revoked\s+(?:api[\s_-]*)?key|disabled\s+(?:api[\s_-]*)?key|authentication\s+(?:failed|error)|no\s+api\s+permission|do\s+not\s+have\s+permission|invalid\s+authentication|\b100[0-4]\b|\b1220\b)/i;
    const contextPattern = /(context\s*(length|window)|maximum\s+context|too\s+many\s+tokens|token\s+limit|prompt\s+is\s+too\s+long|input\s+too\s+long|exceeds?\s+the\s+maximum\s+number\s+of\s+tokens)/i;
    const safetyPattern = /(safety|blocked|prohibited|content\s+filter|policy\s+violation)/i;
    const modelPattern = /(model\s+(not\s+found|does\s+not\s+exist|is\s+not\s+available)|unknown\s+model|unsupported\s+model|endpoint\s+not\s+found)/i;
    const timeoutPattern = /(timeout|timed\s*out|deadline\s+exceeded|gateway\s+timeout)/i;
    const networkPattern = /(could\s+not\s+connect|could\s+not\s+find\s+the\s+target|secure\s+connection|network\s+request\s+failed|proxy\s+failed|connection\s+refused)/i;

    let kind = 'other';
    if (effectiveStatus === 402 || creditPattern.test(text)) kind = 'credit';
    else if (effectiveStatus === 429 || quotaPattern.test(text)) kind = 'quota';
    else if (effectiveStatus === 401 || effectiveStatus === 403 || authPattern.test(text)) kind = 'auth';
    else if ([500, 502, 503, 504, 529].includes(effectiveStatus)) kind = 'server';

    if (kind === 'credit') return { kind, status: effectiveStatus || 402, code: 'credit', label: 'เครดิตไม่พอ (402)' };
    if (kind === 'quota') return { kind, status: effectiveStatus || 429, code: 'quota', label: 'โควต้าหรือ rate limit เต็ม (429)' };
    if (kind === 'auth') return { kind, status: effectiveStatus || 401, code: effectiveStatus === 403 ? 'permission' : 'auth', label: 'คีย์ไม่ถูกต้องหรือไม่มีสิทธิ์ (401/403)' };
    if (contextPattern.test(text) || effectiveStatus === 413) return { kind: 'other', status: effectiveStatus || 413, code: 'context', label: 'บริบทหรือจำนวนโทเคนเกินขีดจำกัด' };
    if (safetyPattern.test(text)) return { kind: 'other', status: effectiveStatus || 200, code: 'safety', label: 'คำขอถูกระบบความปลอดภัยปฏิเสธ' };
    if (modelPattern.test(text) || effectiveStatus === 404) return { kind: 'other', status: effectiveStatus || 404, code: 'model', label: 'ไม่พบโมเดลหรือปลายทาง API (404)' };
    if (effectiveStatus === 408 || effectiveStatus === 504 || timeoutPattern.test(text)) return { kind: effectiveStatus === 504 ? 'server' : 'other', status: effectiveStatus || 408, code: 'timeout', label: 'คำขอหมดเวลา' };
    if (effectiveStatus === 502) return { kind: 'server', status: 502, code: 'gateway', label: 'Gateway ติดต่อ API ไม่สำเร็จ (502)' };
    if (effectiveStatus >= 500) return { kind: 'server', status: effectiveStatus, code: 'server', label: `เซิร์ฟเวอร์ผู้ให้บริการขัดข้อง (${effectiveStatus})` };
    if (networkPattern.test(text)) return { kind: 'other', status: effectiveStatus || 0, code: 'network', label: 'เชื่อมต่อเครือข่ายหรือปลายทางไม่สำเร็จ' };

    return { kind, status: effectiveStatus || rawStatus, code: 'http', label: effectiveStatus ? `ข้อผิดพลาด HTTP ${effectiveStatus}` : 'เกิดข้อผิดพลาดจาก API' };
}

export function classifyThrownError(error) {
    const name = String(error?.name || 'Error');
    const message = String(error?.message || error || 'Unknown error');
    const text = `${name} ${message}`.toLowerCase();

    if (/aborterror|aborted|operation was aborted|cancelled/.test(text)) {
        return { kind: 'other', code: 'aborted', label: 'คำขอถูกยกเลิก' };
    }
    if (/timeout|timed\s*out|deadline\s+exceeded/.test(text)) {
        return { kind: 'other', code: 'timeout', label: 'การเชื่อมต่อหมดเวลา' };
    }
    if (/connection\s*(closed|reset|terminated)|socket\s+hang\s+up|econnreset|broken\s+pipe/.test(text)) {
        return { kind: 'other', code: 'connection-closed', label: 'การเชื่อมต่อถูกตัดกลางทาง' };
    }
    if (/failed\s+to\s+fetch|networkerror|network\s+request\s+failed|load\s+failed|offline/.test(text)) {
        return { kind: 'other', code: 'network', label: 'เชื่อมต่อเครือข่ายไม่สำเร็จ' };
    }
    return { kind: 'other', code: 'client', label: 'เกิดข้อผิดพลาดก่อนได้รับคำตอบ' };
}

// ── Key parsing & validation ──────────────────────────────────────────────────

export function parseKeyLines(text, labelPrefix = '', existingCount = 0) {
    const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const seen = new Set();
    const entries = [];
    const prefix = String(labelPrefix || '').trim();

    for (const line of lines) {
        let label = '';
        let value = line;
        const pipe = line.indexOf('|');
        if (pipe > 0) {
            label = line.slice(0, pipe).trim();
            value = line.slice(pipe + 1).trim();
        }
        if (!value || seen.has(value)) continue;
        seen.add(value);

        const seq = existingCount + entries.length + 1;
        entries.push({
            label: label || (prefix ? `${prefix} ${seq}` : `Key ${seq}`),
            value,
        });
    }
    return entries;
}

export function validateKey(provider, value) {
    const key = String(value || '').trim();
    if (!key) return { valid: false, warning: 'คีย์ว่าง' };
    const hasRules = (provider?.prefixes?.length || 0) + (provider?.patterns?.length || 0) > 0;
    if (!hasRules) return { valid: true, warning: '' };

    const familiarPrefix = (provider.prefixes || []).some(p => key.startsWith(p));
    const familiarPattern = (provider.patterns || []).some(re => re.test(key));
    return {
        valid: true,
        warning: (familiarPrefix || familiarPattern)
            ? ''
            : `รูปแบบไม่เหมือนคีย์ ${provider.label} ทั่วไป แต่บันทึกให้แล้ว`,
    };
}

// ── Diagnostic formatting ─────────────────────────────────────────────────────

export function getDisplayName(secret) {
    if (!secret) return 'ยังไม่มีคีย์ที่ใช้งาน';
    const label = String(secret.label || '').trim();
    if (label) return label;
    const masked = String(secret.value || '').trim();
    if (masked) return masked;
    return `Key ${String(secret.id || '').slice(0, 8)}`;
}

export function formatDiagnosticReport(record) {
    if (!record) return '';
    const attempts = Array.isArray(record.attempts) ? record.attempts : [];
    const recovered = Boolean(record.recovered);
    const statusHeader = recovered ? 'RECOVERED' : 'FAILED';
    const divider = '─'.repeat(48);

    const lines = [
        'Key Relay Diagnostic Report',
        divider,
        `Result      : ${statusHeader}`,
        `Host        : ${record.host || 'Unknown'}`,
        `Version     : ${record.version || 'Unknown'}`,
        `Provider    : ${record.providerLabel || record.provider || 'Unknown'}`,
        `Model       : ${record.model || 'Unknown'}`,
        `Request     : ${record.requestType === 'test' ? 'Test' : 'Chat'} (${record.streaming ? 'stream' : 'non-stream'})`,
        `Time        : ${record.createdAt || ''}`,
        `Elapsed     : ${((Number(record.elapsedMs || 0)) / 1000).toFixed(2)}s`,
        `Request ID  : ${record.id || ''}`,
        '',
        'ATTEMPTS',
    ];

    if (!attempts.length) {
        lines.push('  (no attempts recorded)');
    } else {
        attempts.forEach((a, idx) => {
            const label = idx === 0 ? 'Initial' : `Retry #${idx}`;
            const statusPart = a.status ? `HTTP ${a.status}` : (a.type || 'error');
            lines.push(`  ${idx + 1}. [${label}] Key: ${a.keyLabel || 'Unknown'} -> ${statusPart} (${a.causeCode || 'unknown'})`);
            if (a.cause) lines.push(`     Cause : ${a.cause}`);
            if (a.detail) lines.push(`     Detail: ${collapseDiagnosticText(a.detail, 300)}`);
            if (a.rotatedTo) lines.push(`     Switch: -> ${a.rotatedTo} (${a.rotationReason || 'rotated'})`);
            else if (a.rotationReason && a.rotationReason !== 'not-needed') {
                lines.push(`     Switch: skipped (${a.rotationReason})`);
            }
        });
    }

    if (Array.isArray(record.notes) && record.notes.length) {
        lines.push('', 'NOTES');
        for (const note of record.notes) {
            lines.push(`  - ${collapseDiagnosticText(note, 300)}`);
        }
    }

    lines.push(
        '',
        'PRIVACY',
        '  API keys, prompts, chat content, cookies and tokens are redacted/omitted.',
    );

    return lines.join('\n');
}
