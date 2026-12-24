// Key Relay — Automatic API key failover and rotation for TauriTavern & SillyTavern
// Works with both TauriTavern's HTTP 200 [API Error] responses and standard SillyTavern HTTP errors.
// Uses SillyTavern.getContext() + /api/secrets/* only (no internal ST module imports).

import { installThemePalette } from './theme-palette.js';
import {
    DEFAULT_SETTINGS,
    MAX_DIAGNOSTICS,
    PROVIDER_LIST,
    PROVIDERS,
    resolveProvider,
    safeNumber,
    normalizeSettings,
    pruneCooldowns,
    cooldownRemaining,
    formatRemainingTh,
    getCooldownDuration,
    isRotationEnabled,
    pickNextKey,
    collapseDiagnosticText,
    extractJsonPayloadError,
    extractStreamPayloadError,
    parseStreamPayloadLine,
    streamPayloadHasVisibleOutput,
    classifyFailure,
    classifyThrownError,
    parseKeyLines,
    validateKey,
    getDisplayName,
    formatDiagnosticReport,
} from './lib.js';

const MODULE = 'key_relay';
const TITLE = 'Key Relay';
const VERSION = '1.0.2'; // keep in sync with manifest.json
const LOG = '[KeyRelay]';
const GENERATE_PATH = '/api/backends/chat-completions/generate';
const LARGE_KEY_COUNT = 25;
const BASE_URL = new URL('.', import.meta.url);
const FILES = ['index.js', 'lib.js', 'style.css', 'theme-palette.js', 'manifest.json'];

let settings = normalizeSettings(null);
let secretState = {};
let originalFetch = null;
let wrappedFetch = null;
let initialized = false;
let uiRoot = null;
let overlayRoot = null;
let overlayOpenedAt = 0;
let currentReportText = '';
let conflictNames = [];
let keyListState = { page: 0, query: '', editingId: null, confirmDeleteId: null };
let confirmBulkMode = null;
let confirmClearReports = false;
let bulkRunning = false;
let testRunning = false;
let testToken = null;
let remoteVersion = '';
let versionToastShown = false;
let versionCheckedAt = 0;
let versionCheckTimer = null;
const rotationLocks = new Map();
const subscriptions = [];

// ── Host & SillyTavern context helpers ────────────────────────────────────────

function getContext() {
    return globalThis.SillyTavern?.getContext?.() || null;
}

function isTauriTavern() {
    return Boolean(globalThis.__TAURITAVERN__);
}

function getHostLabel() {
    return isTauriTavern() ? 'TauriTavern' : 'SillyTavern';
}

function getApiErrorLabels() {
    const labels = [];
    try {
        const translated = globalThis.SillyTavern?.i18n?.translate?.('API Error', 'API Error');
        if (typeof translated === 'string' && translated.trim()) {
            labels.push(translated.trim());
        }
    } catch { /* ignore */ }
    return labels;
}

function getHeaders(omitContentType = false) {
    const ctx = getContext();
    if (typeof ctx?.getRequestHeaders === 'function') {
        try {
            return ctx.getRequestHeaders(omitContentType ? { omitContentType: true } : undefined);
        } catch {
            return ctx.getRequestHeaders();
        }
    }
    return omitContentType ? {} : { 'Content-Type': 'application/json' };
}

function baseFetch(input, init) {
    const fn = originalFetch || window.fetch.bind(window);
    return fn(input, init);
}

function loadSettings() {
    const ctx = getContext();
    const extSettings = ctx?.extensionSettings;
    const raw = extSettings?.[MODULE];
    settings = normalizeSettings(raw);
    pruneCooldowns(settings.cooldowns);
    if (extSettings) {
        extSettings[MODULE] = settings;
    }
}

function saveSettings() {
    const ctx = getContext();
    if (ctx?.extensionSettings) {
        ctx.extensionSettings[MODULE] = settings;
    }
    ctx?.saveSettingsDebounced?.();
}

function notify(type, message, force = false) {
    if (!force && !settings.notifications && type !== 'error') return;
    const method = type === 'error' ? 'error' : type === 'warning' ? 'warn' : 'info';
    console[method](`${LOG} ${message}`);
    const toastr = globalThis.toastr;
    if (toastr && typeof toastr[type] === 'function') {
        toastr[type](message, TITLE);
    }
}

function getCurrentChatCompletionSource() {
    const ctx = getContext();
    const fromSettings = ctx?.chatCompletionSettings?.chat_completion_source;
    if (typeof fromSettings === 'string' && fromSettings.trim()) return fromSettings.trim().toLowerCase();
    const el = document.querySelector('#chat_completion_source');
    return String(el?.value || '').trim().toLowerCase();
}

function getVertexAiAuthMode(body = null) {
    if (body?.vertexai_auth_mode) return String(body.vertexai_auth_mode);
    const ctx = getContext();
    return String(ctx?.chatCompletionSettings?.vertexai_auth_mode || 'express');
}

function currentProvider() {
    return resolveProvider(settings.selectedProvider, {
        vertexaiAuthMode: getVertexAiAuthMode(),
        secretState,
    }) || PROVIDERS.makersuite;
}

function getProviderSecrets(provider) {
    if (!provider?.secretKey) return [];
    const list = secretState?.[provider.secretKey];
    return Array.isArray(list) ? list : [];
}

function getActiveSecret(provider) {
    return getProviderSecrets(provider).find(s => s.active) || null;
}

// ── Secrets REST API (works identically on TauriTavern & SillyTavern) ─────────

async function secretPost(action, body) {
    const omitCt = body === undefined;
    const response = await baseFetch(`/api/secrets/${action}`, {
        method: 'POST',
        headers: getHeaders(omitCt),
        body: omitCt ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
        let detail = '';
        try { detail = await response.text(); } catch { /* ignore */ }
        throw new Error(`Secret ${action} failed (${response.status})${detail ? `: ${collapseDiagnosticText(detail, 120)}` : ''}`);
    }
    return response;
}

async function readSecrets() {
    const res = await secretPost('read');
    const data = await res.json();
    secretState = data && typeof data === 'object' ? data : {};
    return secretState;
}

async function writeSecretApi(secretKey, value, label) {
    const res = await secretPost('write', { key: secretKey, value, label });
    const data = await res.json().catch(() => ({}));
    return data?.id || null;
}

async function rotateSecretSilently(provider, id, emitEvent = true) {
    await secretPost('rotate', { key: provider.secretKey, id });
    await readSecrets();
    if (emitEvent) {
        const ctx = getContext();
        const ev = ctx?.eventTypes?.SECRET_ROTATED;
        if (ev) await ctx.eventSource?.emit?.(ev, provider.secretKey);
    }
}

async function deleteSecretApi(provider, id) {
    await secretPost('delete', { key: provider.secretKey, id });
}

async function renameSecretApi(provider, id, label) {
    await secretPost('rename', { key: provider.secretKey, id, label });
    await readSecrets();
    const ctx = getContext();
    const ev = ctx?.eventTypes?.SECRET_EDITED;
    if (ev) await ctx.eventSource?.emit?.(ev, provider.secretKey);
}

// ── Cooldown & serialized rotation ────────────────────────────────────────────

function markCooldown(provider, secretId, failure) {
    if (!secretId) return;
    const duration = getCooldownDuration(settings, failure);
    if (duration <= 0) return;
    settings.cooldowns[provider.id] ??= {};
    settings.cooldowns[provider.id][secretId] = Date.now() + duration;
    saveSettings();
}

function clearCooldown(provider, secretId) {
    if (settings.cooldowns?.[provider.id]?.[secretId] !== undefined) {
        delete settings.cooldowns[provider.id][secretId];
        saveSettings();
    }
}

function clearAllCooldowns(provider) {
    if (settings.cooldowns?.[provider.id]) {
        settings.cooldowns[provider.id] = {};
        saveSettings();
    }
}

function enqueueRotation(providerId, task) {
    const prev = rotationLocks.get(providerId) || Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    let queued;
    queued = next.finally(() => {
        if (rotationLocks.get(providerId) === queued) rotationLocks.delete(providerId);
    });
    rotationLocks.set(providerId, queued);
    return queued;
}

async function rotateAfterFailure(provider, failedSecretId, failure) {
    return enqueueRotation(provider.id, async () => {
        await readSecrets();
        pruneCooldowns(settings.cooldowns);

        const secrets = getProviderSecrets(provider);
        if (secrets.length < 2) {
            notify('warning', `${provider.label}: ${failure.label} แต่ยังไม่มีคีย์สำรองให้สลับ`, true);
            return { switched: false, reason: 'no-backup', next: null };
        }

        const active = secrets.find(s => s.active) || null;
        if (failedSecretId && active && active.id !== failedSecretId) {
            return { switched: true, alreadySwitched: true, reason: 'already-switched', next: active };
        }

        if (failedSecretId) {
            markCooldown(provider, failedSecretId, failure);
        }

        const next = pickNextKey(secrets, {
            activeId: active?.id || failedSecretId,
            providerCooldowns: settings.cooldowns[provider.id] || {},
            now: Date.now(),
            mode: settings.rotationMode,
        });

        if (!next) {
            const nearest = secrets
                .map(s => cooldownRemaining(settings.cooldowns, provider.id, s.id))
                .filter(ms => ms > 0)
                .sort((a, b) => a - b)[0];
            const suffix = nearest ? ` (พ้นพักในประมาณ ${formatRemainingTh(nearest)})` : '';
            notify('warning', `${provider.label}: คีย์สำรองทุกอันอยู่ในช่วงพัก${suffix}`, true);
            return { switched: false, reason: 'all-cooling-down', next: null };
        }

        await rotateSecretSilently(provider, next.id, true);

        settings.lastEvent = {
            provider: provider.id,
            providerLabel: provider.label,
            fromId: failedSecretId || active?.id || null,
            toId: next.id,
            toLabel: getDisplayName(next),
            reason: failure.kind,
            reasonLabel: failure.label,
            time: new Date().toISOString(),
        };
        saveSettings();

        notify('info', `${provider.label}: สลับไป ${getDisplayName(next)} (${failure.label})`);
        renderAll();
        return { switched: true, alreadySwitched: false, reason: 'success', next };
    });
}

async function manualRotate(provider) {
    try {
        await readSecrets();
        pruneCooldowns(settings.cooldowns);
        const secrets = getProviderSecrets(provider);
        if (secrets.length < 2) {
            notify('warning', `${provider.label} ต้องมีอย่างน้อย 2 คีย์จึงจะสลับได้`, true);
            return false;
        }
        const active = getActiveSecret(provider);
        const next = pickNextKey(secrets, {
            activeId: active?.id || null,
            providerCooldowns: settings.cooldowns[provider.id] || {},
            now: Date.now(),
            mode: settings.rotationMode,
        });
        if (!next) {
            notify('warning', 'คีย์สำรองทุกอันยังอยู่ในช่วงพัก กด ยกเลิกพัก ก่อนหากต้องการใช้', true);
            return false;
        }
        await rotateSecretSilently(provider, next.id, true);
        notify('success', `${provider.label}: สลับไป ${getDisplayName(next)} แล้ว`, true);
        renderAll();
        return true;
    } catch (error) {
        console.error(`${LOG} manualRotate failed`, error);
        notify('error', `สลับคีย์ไม่สำเร็จ: ${collapseDiagnosticText(error?.message || error, 120)}`, true);
        return false;
    }
}

// ── Streaming & response inspection ───────────────────────────────────────────

function isStreamingResponse(body, response) {
    return Boolean(body?.stream) || String(response.headers.get('content-type') || '').toLowerCase().includes('text/event-stream');
}

function isJsonResponse(response) {
    return String(response.headers.get('content-type') || '').toLowerCase().includes('json');
}

function rebuildStreamingResponse(response, chunks, reader) {
    const stream = new ReadableStream({
        async start(controller) {
            try {
                for (const chunk of chunks) controller.enqueue(chunk);
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    controller.enqueue(value);
                }
                controller.close();
            } catch (error) {
                controller.error(error);
            }
        },
        cancel(reason) {
            return reader.cancel(reason);
        },
    });
    return new Response(stream, {
        status: response.status,
        statusText: response.statusText,
        headers: new Headers(response.headers),
    });
}

/**
 * Peek only the beginning of an SSE stream until either:
 *  - a genuine visible token arrives (release stream immediately with zero lag), OR
 *  - a TauriTavern synthetic `[API Error]` / upstream error arrives before output
 *    (caller can cleanly cancel this stream, rotate key, and retry transparently).
 */
async function inspectInitialStreamingResponse(response, apiErrorLabels, maxBufferedBytes = 64_000) {
    const reader = response.body?.getReader?.();
    if (!reader) return { response, error: null, visibleOutput: false, cancel: async () => {} };

    const chunks = [];
    const decoder = new TextDecoder();
    let pending = '';
    let bufferedBytes = 0;
    let streamDone = false;

    const inspectLine = (line) => {
        const parsed = parseStreamPayloadLine(line);
        if (!parsed) return null;
        const err = extractStreamPayloadError(parsed, { apiErrorLabels });
        if (err) return { type: 'error', error: err };
        if (streamPayloadHasVisibleOutput(parsed, { apiErrorLabels })) return { type: 'output' };
        return null;
    };

    try {
        while (bufferedBytes < maxBufferedBytes) {
            const { done, value } = await reader.read();
            if (done) {
                streamDone = true;
                break;
            }
            chunks.push(value);
            bufferedBytes += value.byteLength || value.length || 0;
            pending += decoder.decode(value, { stream: true });

            const lines = pending.split(/\r?\n/);
            pending = lines.pop() || '';
            for (const line of lines) {
                const verdict = inspectLine(line);
                if (!verdict) continue;
                if (verdict.type === 'error') {
                    return {
                        response: rebuildStreamingResponse(response, chunks, reader),
                        error: verdict.error,
                        visibleOutput: false,
                        cancel: () => reader.cancel().catch(() => {}),
                    };
                }
                if (verdict.type === 'output') {
                    return {
                        response: rebuildStreamingResponse(response, chunks, reader),
                        error: null,
                        visibleOutput: true,
                        cancel: async () => {},
                    };
                }
            }
        }

        if (streamDone) {
            pending += decoder.decode();
            if (pending.trim()) {
                const verdict = inspectLine(pending);
                if (verdict?.type === 'error') {
                    return {
                        response: rebuildStreamingResponse(response, chunks, reader),
                        error: verdict.error,
                        visibleOutput: false,
                        cancel: () => reader.cancel().catch(() => {}),
                    };
                }
                if (verdict?.type === 'output') {
                    return {
                        response: rebuildStreamingResponse(response, chunks, reader),
                        error: null,
                        visibleOutput: true,
                        cancel: async () => {},
                    };
                }
            }
        }
    } catch (error) {
        return {
            response: rebuildStreamingResponse(response, chunks, reader),
            error: { source: 'stream-throw', status: null, code: 'stream', message: collapseDiagnosticText(error?.message || error), combined: collapseDiagnosticText(error?.message || error) },
            visibleOutput: false,
            cancel: () => reader.cancel().catch(() => {}),
        };
    }

    return {
        response: rebuildStreamingResponse(response, chunks, reader),
        error: null,
        visibleOutput: false,
        cancel: async () => {},
    };
}

/**
 * Watch the remainder of a live stream in the background. If a provider fails
 * mid-stream after text was already shown, rotate the key for the NEXT request
 * without replaying duplicate output.
 */
async function monitorStreamingTail(response, { provider, keyAtStart, record, startedAt, apiErrorLabels }) {
    let clone;
    try {
        clone = response.clone();
    } catch {
        return;
    }
    const reader = clone.body?.getReader?.();
    if (!reader) return;

    const decoder = new TextDecoder();
    let pending = '';
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            pending += decoder.decode(value, { stream: true });
            if (pending.length > 16_000) pending = pending.slice(-16_000);
            const lines = pending.split(/\r?\n/);
            pending = lines.pop() || '';
            for (const line of lines) {
                const parsed = parseStreamPayloadLine(line);
                if (!parsed) continue;
                const err = extractStreamPayloadError(parsed, { apiErrorLabels });
                if (!err) continue;

                const failure = classifyFailure(err.status || 200, err.combined || err.message);
                const attempt = {
                    keyLabel: getDisplayName(keyAtStart),
                    status: failure.status || 200,
                    type: 'stream-mid',
                    causeCode: failure.code,
                    cause: failure.label,
                    detail: err.message,
                    rotatedTo: null,
                    rotationReason: 'not-needed',
                };
                record.notes.push('Error occurred mid-stream after visible output; rotated for next request only.');

                if (isRotationEnabled(settings, failure)) {
                    try {
                        const rot = await rotateAfterFailure(provider, keyAtStart?.id || null, failure);
                        attempt.rotationReason = rot.reason;
                        if (rot.switched && rot.next) attempt.rotatedTo = getDisplayName(rot.next);
                    } catch (rotErr) {
                        attempt.rotationReason = 'rotate-failed';
                        record.notes.push(`Mid-stream rotation failed: ${collapseDiagnosticText(rotErr?.message || rotErr)}`);
                    }
                } else {
                    attempt.rotationReason = 'disabled';
                }

                record.attempts.push(attempt);
                record.recovered = false;
                record.elapsedMs = Math.max(0, Date.now() - startedAt);
                saveDiagnosticRecord(record);
                return;
            }
        }
    } catch {
        // Stream aborted or closed cleanly by caller.
    }
}

// ── Fetch interceptor with multi-retry failover ───────────────────────────────

function getRequestUrl(input) {
    try {
        if (typeof input === 'string') return new URL(input, location.origin);
        if (input instanceof URL) return input;
        if (typeof Request !== 'undefined' && input instanceof Request) return new URL(input.url, location.origin);
    } catch {
        return null;
    }
    return null;
}

async function captureReplayableRequest(input, init) {
    let rawBody = null;
    if (typeof init?.body === 'string') {
        rawBody = init.body;
    } else if (typeof Request !== 'undefined' && input instanceof Request) {
        try {
            rawBody = await input.clone().text();
        } catch {
            rawBody = null;
        }
    }

    let parsedBody = null;
    if (rawBody) {
        try { parsedBody = JSON.parse(rawBody); } catch { parsedBody = null; }
    }

    const signal = init?.signal || (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);

    const makeAttemptArgs = () => {
        if (typeof Request !== 'undefined' && input instanceof Request) {
            const headers = new Headers(init?.headers || input.headers);
            return [
                input.url,
                {
                    method: init?.method || input.method || 'POST',
                    headers,
                    body: rawBody ?? init?.body,
                    signal,
                    credentials: init?.credentials || input.credentials,
                },
            ];
        }
        return [input, init];
    };

    return { parsedBody, signal, makeAttemptArgs };
}

function waitWithAbort(ms, signal) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener?.('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener?.('abort', onAbort, { once: true });
    });
}

function createRequestId() {
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
    const rand = globalThis.crypto?.randomUUID?.().slice(0, 8) || Math.random().toString(36).slice(2, 10);
    return `KR-${stamp}-${rand}`;
}

function saveDiagnosticRecord(record) {
    const clone = JSON.parse(JSON.stringify(record));
    const existing = (settings.diagnostics || []).filter(item => item.id !== clone.id);
    settings.diagnostics = [clone, ...existing].slice(0, MAX_DIAGNOSTICS);
    saveSettings();
    renderDiagnostics();
}

async function inspectSingleResponse(response, body, apiErrorLabels) {
    if (!response.ok) {
        let errorText = '';
        try { errorText = await response.clone().text(); } catch { errorText = ''; }
        const failure = classifyFailure(response.status, errorText);
        return {
            ok: false,
            response,
            failure,
            detail: collapseDiagnosticText(errorText || response.statusText || `HTTP ${response.status}`),
            cancel: async () => {},
            streaming: isStreamingResponse(body, response),
        };
    }

    if (isStreamingResponse(body, response)) {
        const inspected = await inspectInitialStreamingResponse(response, apiErrorLabels);
        if (inspected.error && !inspected.visibleOutput) {
            const detail = inspected.error.combined || inspected.error.message;
            const failure = classifyFailure(inspected.error.status || 200, detail);
            return {
                ok: false,
                response: inspected.response,
                failure,
                detail: collapseDiagnosticText(detail),
                cancel: inspected.cancel,
                streaming: true,
            };
        }
        return {
            ok: true,
            response: inspected.response,
            failure: null,
            detail: '',
            cancel: async () => {},
            streaming: true,
        };
    }

    if (isJsonResponse(response)) {
        try {
            const parsed = await response.clone().json();
            const embedded = extractJsonPayloadError(parsed, { apiErrorLabels });
            if (embedded) {
                const detail = embedded.combined || embedded.message;
                const failure = classifyFailure(embedded.status || 200, detail);
                return {
                    ok: false,
                    response,
                    failure,
                    detail: collapseDiagnosticText(detail),
                    cancel: async () => {},
                    streaming: false,
                };
            }
        } catch {
            // Non-JSON body or already consumed — pass through untouched.
        }
    }

    return { ok: true, response, failure: null, detail: '', cancel: async () => {}, streaming: false };
}

async function keyRelayFetch(input, init) {
    const url = getRequestUrl(input);
    const normalizedPath = url?.pathname?.replace(/\/+$/, '') || '';
    if (!settings?.enabled || conflictNames.length > 0 || !url || normalizedPath !== GENERATE_PATH) {
        return baseFetch(input, init);
    }

    const { parsedBody, signal, makeAttemptArgs } = await captureReplayableRequest(input, init);
    const provider = parsedBody
        ? resolveProvider(parsedBody.chat_completion_source, {
            vertexaiAuthMode: getVertexAiAuthMode(parsedBody),
            secretState,
        })
        : null;

    if (!provider) {
        return baseFetch(input, init);
    }

    const startedAt = Date.now();
    const apiErrorLabels = getApiErrorLabels();
    let requestType = 'chat';
    let requestId = createRequestId();
    if (testToken && !testToken.observed && testToken.providerId === provider.id) {
        testToken.observed = true;
        requestType = 'test';
        requestId = testToken.id;
    }

    const record = {
        id: requestId,
        host: getHostLabel(),
        version: VERSION,
        provider: provider.id,
        providerLabel: provider.label,
        model: collapseDiagnosticText(
            parsedBody.model
            || parsedBody.google_model
            || parsedBody.openai_model
            || parsedBody.claude_model
            || parsedBody.custom_model
            || parsedBody.zai_model
            || parsedBody.deepseek_model
            || '',
            120,
        ) || 'Unknown model',
        requestType,
        streaming: Boolean(parsedBody.stream),
        createdAt: new Date(startedAt).toISOString(),
        elapsedMs: 0,
        recovered: false,
        attempts: [],
        notes: [],
    };

    const maxRetries = safeNumber(settings.maxRetries, DEFAULT_SETTINGS.maxRetries, 0, 5);
    let lastResponse = null;

    for (let attemptIdx = 0; attemptIdx <= maxRetries; attemptIdx++) {
        const keyAtStart = getActiveSecret(provider);
        let response;
        try {
            const [attemptInput, attemptInit] = makeAttemptArgs();
            response = await baseFetch(attemptInput, attemptInit);
        } catch (error) {
            const thrown = classifyThrownError(error);
            if (thrown.code !== 'aborted' || requestType === 'test') {
                record.attempts.push({
                    keyLabel: getDisplayName(keyAtStart),
                    status: null,
                    type: 'network',
                    causeCode: thrown.code,
                    cause: thrown.label,
                    detail: collapseDiagnosticText(error?.message || error),
                    rotatedTo: null,
                    rotationReason: 'not-needed',
                });
                record.elapsedMs = Math.max(0, Date.now() - startedAt);
                saveDiagnosticRecord(record);
            }
            throw error;
        }

        const inspected = await inspectSingleResponse(response, parsedBody, apiErrorLabels);
        lastResponse = inspected.response;

        if (inspected.ok) {
            if (attemptIdx > 0) {
                record.attempts.push({
                    keyLabel: getDisplayName(keyAtStart),
                    status: inspected.response.status,
                    type: 'http',
                    causeCode: 'success',
                    cause: 'สำเร็จหลังสลับคีย์',
                    detail: '',
                    rotatedTo: null,
                    rotationReason: 'not-needed',
                });
                record.recovered = true;
                record.elapsedMs = Math.max(0, Date.now() - startedAt);
                saveDiagnosticRecord(record);
            } else if (requestType === 'test') {
                notify('success', `${provider.label}: ทดสอบคีย์ ${getDisplayName(keyAtStart)} ผ่านแล้ว`, true);
            }

            if (inspected.streaming) {
                void monitorStreamingTail(inspected.response, {
                    provider,
                    keyAtStart,
                    record,
                    startedAt,
                    apiErrorLabels,
                });
            }
            return inspected.response;
        }

        // Failure detected!
        const { failure, detail } = inspected;
        const attemptEntry = {
            keyLabel: getDisplayName(keyAtStart),
            status: failure.status || inspected.response.status,
            type: 'http',
            causeCode: failure.code,
            cause: failure.label,
            detail,
            rotatedTo: null,
            rotationReason: 'not-needed',
        };
        record.attempts.push(attemptEntry);

        if (!isRotationEnabled(settings, failure)) {
            attemptEntry.rotationReason = 'disabled';
            record.elapsedMs = Math.max(0, Date.now() - startedAt);
            saveDiagnosticRecord(record);
            return inspected.response;
        }

        let rot;
        try {
            rot = await rotateAfterFailure(provider, keyAtStart?.id || null, failure);
        } catch (rotErr) {
            attemptEntry.rotationReason = 'rotate-failed';
            record.notes.push(`Rotation error: ${collapseDiagnosticText(rotErr?.message || rotErr)}`);
            record.elapsedMs = Math.max(0, Date.now() - startedAt);
            saveDiagnosticRecord(record);
            notify('error', `${provider.label}: สลับคีย์ไม่สำเร็จ`, true);
            return inspected.response;
        }

        attemptEntry.rotationReason = rot.reason;
        if (!rot.switched) {
            record.elapsedMs = Math.max(0, Date.now() - startedAt);
            saveDiagnosticRecord(record);
            return inspected.response;
        }
        attemptEntry.rotatedTo = getDisplayName(rot.next);

        if (attemptIdx >= maxRetries) {
            if (maxRetries === 0) {
                attemptEntry.rotationReason = 'auto-retry-disabled';
            }
            record.elapsedMs = Math.max(0, Date.now() - startedAt);
            saveDiagnosticRecord(record);
            return inspected.response;
        }

        // Cancel the failed stream cleanly so the user never sees [API Error], then retry.
        await inspected.cancel();
        const delayMs = safeNumber(settings.retryDelayMs, DEFAULT_SETTINGS.retryDelayMs, 0, 5000);
        if (delayMs > 0) {
            try {
                await waitWithAbort(delayMs, signal);
            } catch (abortErr) {
                record.elapsedMs = Math.max(0, Date.now() - startedAt);
                saveDiagnosticRecord(record);
                throw abortErr;
            }
        }
    }

    return lastResponse;
}

function installFetchInterceptor() {
    if (window.fetch && window.fetch.__keyRelay) return;
    originalFetch = window.fetch.bind(window);
    wrappedFetch = keyRelayFetch;
    Object.defineProperty(wrappedFetch, '__keyRelay', { value: true });
    window.fetch = wrappedFetch;
}

function uninstallFetchInterceptor() {
    if (wrappedFetch && window.fetch === wrappedFetch && originalFetch) {
        window.fetch = originalFetch;
    }
    wrappedFetch = null;
    originalFetch = null;
}

// ── Conflict detection ────────────────────────────────────────────────────────

function detectConflicts() {
    const found = [];
    if (document.querySelector('#tmrw-keyflow-settings') || window.fetch?.__tmrwKeyFlow) {
        found.push('TMRW—KeyFlow');
    }
    const disabled = getContext()?.extensionSettings?.disabledExtensions || [];
    const domHints = [
        ['zerxzlib', 'ZerxzLib'],
    ];
    for (const [needle, label] of domHints) {
        const present = Boolean(document.querySelector(`[id*="${needle}" i]`));
        const isDisabled = disabled.some(name => String(name).toLowerCase().includes(needle));
        if (present && !isDisabled) found.push(label);
    }
    conflictNames = found;
    return found;
}

// ── Version check & hard refresh ──────────────────────────────────────────────

function newerVersion(a, b) {
    const pa = String(a).split('.').map(Number);
    const pb = String(b).split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    }
    return false;
}

async function checkRemoteVersion(manual = false) {
    if (!manual && Date.now() - versionCheckedAt < 10 * 60_000) return remoteVersion;
    versionCheckedAt = Date.now();
    try {
        const res = await baseFetch(new URL('manifest.json', BASE_URL), { cache: 'no-store' });
        if (!res.ok) return '';
        const json = await res.json();
        remoteVersion = String(json?.version || '');
        renderVersionLine();
        if (remoteVersion && newerVersion(remoteVersion, VERSION)) {
            if (!versionToastShown || manual) {
                versionToastShown = true;
                const safeVer = remoteVersion.replace(/[<>&"]/g, '');
                if (globalThis.toastr?.info) {
                    globalThis.toastr.info(
                        `ติดตั้ง v${safeVer} ไว้แล้ว แต่หน้านี้ยังรัน v${VERSION} อยู่<br>แตะที่นี่เพื่อโหลดเวอร์ชันใหม่`,
                        TITLE,
                        {
                            timeOut: 0,
                            extendedTimeOut: 0,
                            closeButton: true,
                            escapeHtml: false,
                            onclick: () => hardReloadLatest(),
                        },
                    );
                } else {
                    notify('info', `ติดตั้ง v${safeVer} ไว้แล้ว แต่หน้านี้ยังรัน v${VERSION} อยู่ กด โหลดเวอร์ชันล่าสุด`, true);
                }
            }
        } else if (manual) {
            notify('success', `ใช้เวอร์ชันล่าสุดอยู่แล้ว (v${VERSION})`, true);
        }
        return remoteVersion;
    } catch {
        if (manual) notify('warning', 'เช็คเวอร์ชันไม่สำเร็จ', true);
        return '';
    }
}

async function hardReloadLatest() {
    try {
        notify('info', 'กำลังดึงไฟล์ใหม่…', true);
        await Promise.allSettled(
            FILES.map(f => baseFetch(new URL(f, BASE_URL), { cache: 'reload' })),
        );
    } finally {
        location.reload();
    }
}

// ── Report Overlay (phone-safe fixed overlay: 100vh/100dvh, opaque, 450ms guard) ─

function ensureOverlay() {
    if (overlayRoot && document.body.contains(overlayRoot)) return overlayRoot;
    overlayRoot = document.createElement('div');
    overlayRoot.id = 'kr_overlay';
    overlayRoot.className = 'kr-overlay kr-hidden';
    overlayRoot.setAttribute('role', 'dialog');
    overlayRoot.setAttribute('aria-modal', 'true');
    overlayRoot.setAttribute('aria-labelledby', 'kr_ov_title');
    overlayRoot.innerHTML = `
        <div class="kr-ov-sheet">
            <div class="kr-ov-head">
                <div class="kr-ov-heading">
                    <strong id="kr_ov_title">รายงานตรวจสอบ Key Relay</strong>
                    <span id="kr_ov_sub" class="kr-muted"></span>
                </div>
                <button id="kr_ov_close" type="button" class="kr-icon-btn" aria-label="ปิด">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
            <div class="kr-ov-body">
                <textarea id="kr_ov_text" class="kr-report-area" readonly spellcheck="false"></textarea>
                <div id="kr_ov_error" class="kr-inline-err kr-hidden"></div>
            </div>
            <div class="kr-ov-foot">
                <button id="kr_ov_copy" type="button" class="kr-btn kr-btn-primary">
                    <i class="fa-solid fa-copy"></i> คัดลอก
                </button>
                <button id="kr_ov_close_btn" type="button" class="kr-btn">
                    ปิด
                </button>
            </div>
        </div>
    `;

    // Passive touchstart enables :active press feedback on iOS WebKit.
    overlayRoot.addEventListener('touchstart', () => {}, { passive: true });

    overlayRoot.addEventListener('click', (event) => {
        if (event.target === overlayRoot && Date.now() - overlayOpenedAt > 450) {
            closeOverlay();
        }
    });
    overlayRoot.querySelector('#kr_ov_close').addEventListener('click', closeOverlay);
    overlayRoot.querySelector('#kr_ov_close_btn').addEventListener('click', closeOverlay);
    overlayRoot.querySelector('#kr_ov_copy').addEventListener('click', () => copyReportFromOverlay());

    document.body.appendChild(overlayRoot);
    return overlayRoot;
}

function openOverlay(title, subtitle, text) {
    const root = ensureOverlay();
    overlayOpenedAt = Date.now();
    // Un-hide first, then render inside try/catch so a render error never hides the sheet.
    root.classList.remove('kr-hidden');
    try {
        currentReportText = String(text || '');
        root.querySelector('#kr_ov_title').textContent = title || 'รายงานตรวจสอบ Key Relay';
        root.querySelector('#kr_ov_sub').textContent = subtitle || '';
        const area = root.querySelector('#kr_ov_text');
        area.value = currentReportText;
        area.scrollTop = 0;
        const errBox = root.querySelector('#kr_ov_error');
        errBox.textContent = '';
        errBox.classList.add('kr-hidden');
    } catch (error) {
        const errBox = root.querySelector('#kr_ov_error');
        if (errBox) {
            errBox.textContent = `แสดงรายงานไม่สำเร็จ: ${error?.message || error}`;
            errBox.classList.remove('kr-hidden');
        }
    }
}

function closeOverlay() {
    if (!overlayRoot) return;
    overlayRoot.classList.add('kr-hidden');
}

async function copyReportFromOverlay() {
    const area = overlayRoot?.querySelector('#kr_ov_text');
    try {
        await navigator.clipboard.writeText(currentReportText);
        notify('success', 'คัดลอกรายงานแล้ว', true);
    } catch {
        if (area) {
            area.focus();
            area.select();
            try {
                if (document.execCommand('copy')) {
                    notify('success', 'คัดลอกรายงานแล้ว', true);
                    return;
                }
            } catch { /* ignore */ }
        }
        notify('info', 'แตะค้างในช่องข้อความเพื่อเลือกทั้งหมดแล้วคัดลอก', true);
    }
}

function buildDebugReport() {
    const provider = currentProvider();
    const secrets = getProviderSecrets(provider);
    const active = getActiveSecret(provider);
    const totalKeys = Object.values(secretState || {}).reduce((acc, v) => acc + (Array.isArray(v) ? v.length : 0), 0);
    return [
        'Key Relay Debug Snapshot',
        '────────────────────────────────────────',
        `Version          : ${VERSION} (remote: ${remoteVersion || 'unchecked'})`,
        `Host             : ${getHostLabel()}`,
        `Fetch wrapped    : ${Boolean(window.fetch?.__keyRelay)}`,
        `Enabled          : ${settings.enabled}`,
        `Conflicts        : ${conflictNames.length ? conflictNames.join(', ') : 'none'}`,
        `Rotation mode    : ${settings.rotationMode}`,
        `Max retries      : ${settings.maxRetries}`,
        `Chat source      : ${getCurrentChatCompletionSource() || '(unknown)'}`,
        `Selected provider: ${provider.id} (${provider.secretKey})`,
        `Keys (provider)  : ${secrets.length} (active: ${getDisplayName(active)})`,
        `Keys (all stores): ${totalKeys}`,
        `API Error labels : ${getApiErrorLabels().join(', ') || '(default)'}`,
        `Viewport         : ${window.innerWidth}x${window.innerHeight}`,
        `Saved diagnostics: ${(settings.diagnostics || []).length}`,
    ].join('\n');
}

// ── Test request ──────────────────────────────────────────────────────────────

async function runConnectionTest() {
    if (testRunning) return;
    const source = getCurrentChatCompletionSource();
    const provider = resolveProvider(source, { vertexaiAuthMode: getVertexAiAuthMode(), secretState });
    const btn = uiRoot?.querySelector('#kr_send_test');

    if (!provider) {
        notify('warning', `ยังไม่พบคีย์สำหรับ Chat Completion source "${source || 'ไม่ได้เลือก'}"`, true);
        return;
    }
    if (!settings.enabled) {
        notify('warning', 'เปิดการสลับคีย์อัตโนมัติก่อนทดสอบ', true);
        return;
    }
    if (conflictNames.length) {
        notify('warning', `ปิด ${conflictNames.join(', ')} ก่อนเพื่อไม่ให้ชนกัน`, true);
        return;
    }
    await readSecrets();
    if (!getActiveSecret(provider)) {
        notify('warning', `${provider.label} ยังไม่มีคีย์ที่ใช้งาน`, true);
        return;
    }

    const ctx = getContext();
    if (typeof ctx?.generateRaw !== 'function') {
        notify('error', 'ไคลเอนต์รุ่นนี้ไม่รองรับ generateRaw สำหรับทดสอบ', true);
        return;
    }

    testRunning = true;
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังทดสอบ…';
    }
    const requestId = createRequestId();
    testToken = { id: requestId, providerId: provider.id, observed: false };

    try {
        await ctx.generateRaw({
            prompt: 'Reply with one word: OK',
            responseLength: 8,
            trimNames: true,
        });
    } catch (error) {
        notify('warning', `ทดสอบไม่สำเร็จ: ${collapseDiagnosticText(error?.message || error, 120)}`, true);
    } finally {
        testToken = null;
        testRunning = false;
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fa-solid fa-vial"></i> ทดสอบคีย์';
        }
        renderAll();
    }
}

// ── UI actions (keys) ─────────────────────────────────────────────────────────

async function addKeysFromUi() {
    const provider = currentProvider();
    const textarea = uiRoot.querySelector('#kr_key_input');
    const prefixInput = uiRoot.querySelector('#kr_label_prefix');
    const button = uiRoot.querySelector('#kr_add_keys');

    await readSecrets();
    const existing = getProviderSecrets(provider);
    const entries = parseKeyLines(textarea.value, prefixInput.value, existing.length);

    if (!entries.length) {
        notify('warning', 'วาง API key อย่างน้อย 1 บรรทัดก่อน', true);
        return;
    }

    textarea.value = '';
    button.disabled = true;
    try {
        const prevActiveId = getActiveSecret(provider)?.id || null;
        const createdIds = [];
        let firstWarning = '';

        for (const entry of entries) {
            const check = validateKey(provider, entry.value);
            if (!check.valid) continue;
            if (check.warning && !firstWarning) firstWarning = check.warning;
            const id = await writeSecretApi(provider.secretKey, entry.value, entry.label);
            if (id) createdIds.push(id);
        }

        // Preserve previously active key so adding backups doesn't disrupt the current key.
        if (prevActiveId) {
            await rotateSecretSilently(provider, prevActiveId, false);
        } else if (createdIds.length > 1) {
            await rotateSecretSilently(provider, createdIds[0], false);
        }

        await readSecrets();
        const ctx = getContext();
        const ev = ctx?.eventTypes?.SECRET_WRITTEN;
        if (ev) await ctx.eventSource?.emit?.(ev, provider.secretKey);

        notify('success', `บันทึก ${createdIds.length} คีย์ให้ ${provider.label} แล้ว`, true);
        if (firstWarning) notify('warning', firstWarning, true);
        keyListState.page = 0;
        renderAll();
    } catch (error) {
        console.error(`${LOG} addKeysFromUi failed`, error);
        notify('error', `บันทึกคีย์ไม่สำเร็จ: ${collapseDiagnosticText(error?.message || error, 120)}`, true);
    } finally {
        button.disabled = false;
    }
}

async function activateKey(provider, id) {
    try {
        await rotateSecretSilently(provider, id, true);
        clearCooldown(provider, id);
        notify('success', 'เปลี่ยนคีย์หลักแล้ว', true);
        renderAll();
    } catch (error) {
        notify('error', `สลับคีย์ไม่สำเร็จ: ${collapseDiagnosticText(error?.message || error, 120)}`, true);
    }
}

async function confirmRemoveKey(provider, id, label) {
    try {
        await deleteSecretApi(provider, id);
        clearCooldown(provider, id);
        await readSecrets();
        const ctx = getContext();
        const ev = ctx?.eventTypes?.SECRET_DELETED;
        if (ev) await ctx.eventSource?.emit?.(ev, provider.secretKey);
        keyListState.confirmDeleteId = null;
        notify('success', `ลบ ${label} แล้ว`, true);
        renderAll();
    } catch (error) {
        notify('error', `ลบคีย์ไม่สำเร็จ: ${collapseDiagnosticText(error?.message || error, 120)}`, true);
    }
}

async function saveRenameKey(provider, id, newLabel) {
    const clean = String(newLabel || '').trim();
    if (!clean) {
        notify('warning', 'กรุณาใส่ชื่อคีย์', true);
        return;
    }
    try {
        await renameSecretApi(provider, id, clean);
        keyListState.editingId = null;
        notify('success', 'บันทึกชื่อคีย์แล้ว', true);
        renderAll();
    } catch (error) {
        notify('error', `เปลี่ยนชื่อไม่สำเร็จ: ${collapseDiagnosticText(error?.message || error, 120)}`, true);
    }
}

async function executeBulkDelete(mode) {
    if (bulkRunning) return;
    const provider = currentProvider();
    await readSecrets();
    const secrets = getProviderSecrets(provider);
    if (!secrets.length) return;

    const active = secrets.find(s => s.active) || secrets[0];
    const targets = mode === 'keep-active'
        ? secrets.filter(s => s.id !== active.id)
        : secrets.slice();

    if (!targets.length) {
        notify('info', 'เหลือคีย์เดียวอยู่แล้ว', true);
        confirmBulkMode = null;
        renderBulkTools();
        return;
    }

    bulkRunning = true;
    const progress = uiRoot?.querySelector('#kr_bulk_progress');
    if (progress) {
        progress.classList.remove('kr-hidden');
        progress.textContent = `กำลังลบ 0/${targets.length}…`;
    }

    try {
        for (let i = 0; i < targets.length; i++) {
            await deleteSecretApi(provider, targets[i].id);
            clearCooldown(provider, targets[i].id);
            if (progress) progress.textContent = `กำลังลบ ${i + 1}/${targets.length}…`;
            if ((i + 1) % 15 === 0) await new Promise(r => setTimeout(r, 0));
        }
        await readSecrets();
        const ctx = getContext();
        const ev = ctx?.eventTypes?.SECRET_DELETED;
        if (ev) await ctx.eventSource?.emit?.(ev, provider.secretKey);
        confirmBulkMode = null;
        keyListState.page = 0;
        notify('success', mode === 'keep-active' ? 'ลบคีย์สำรองทั้งหมดแล้ว เหลือคีย์หลัก 1 อัน' : 'ลบคีย์ทั้งหมดแล้ว', true);
    } catch (error) {
        notify('error', `ล้างคีย์ไม่ครบ: ${collapseDiagnosticText(error?.message || error, 100)}`, true);
    } finally {
        bulkRunning = false;
        if (progress) progress.classList.add('kr-hidden');
        renderAll();
    }
}

// ── Settings panel UI ─────────────────────────────────────────────────────────

function buildUi() {
    const container = document.querySelector('#extensions_settings2');
    if (!container || document.querySelector('#kr_settings')) return null;

    const wrapper = document.createElement('div');
    wrapper.id = 'kr_settings';
    wrapper.className = 'kr-settings';
    wrapper.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>${TITLE} <small class="kr-version">v${VERSION}</small></b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="kr-body">
            <div id="kr_conflict_banner" class="kr-banner kr-banner-warn kr-hidden"></div>

            <div class="kr-summary-grid">
                <div class="kr-stat-card">
                    <span class="kr-muted">สถานะ</span>
                    <strong id="kr_status_text">กำลังโหลด…</strong>
                </div>
                <div class="kr-stat-card">
                    <span class="kr-muted">คีย์ที่ใช้อยู่</span>
                    <strong id="kr_active_text">—</strong>
                </div>
            </div>

            <label class="checkbox_label kr-check-row" for="kr_enabled">
                <input id="kr_enabled" type="checkbox">
                <span>เปิดสลับคีย์อัตโนมัติ (ใช้คีย์เดิมจนกว่าจะติด error)</span>
            </label>

            <div class="kr-row">
                <span>ผู้ให้บริการ</span>
                <select id="kr_provider" class="text_pole"></select>
            </div>
            <label class="checkbox_label kr-check-row" for="kr_follow_source">
                <input id="kr_follow_source" type="checkbox">
                <span>ติดตามผู้ให้บริการจาก Chat Completion อัตโนมัติ</span>
            </label>

            <details class="kr-section">
                <summary><i class="fa-solid fa-plus"></i> <b>เพิ่ม API key</b></summary>
                <div class="kr-section-body">
                    <input id="kr_label_prefix" class="text_pole" type="text" placeholder="ชื่อชุด เช่น Gemini สำรอง (ไม่บังคับ)">
                    <textarea id="kr_key_input" class="text_pole" rows="4" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea>
                    <small class="kr-muted">ใส่ 1 คีย์ต่อบรรทัด หรือใช้รูปแบบ <code>ชื่อ | คีย์</code> · คีย์จริงเก็บใน Secret Manager ของแอปโดยตรง</small>
                    <div class="kr-btn-row">
                        <button id="kr_add_keys" type="button" class="kr-btn kr-btn-primary">
                            <i class="fa-solid fa-floppy-disk"></i> บันทึก
                        </button>
                    </div>
                </div>
            </details>

            <details id="kr_key_manager" class="kr-section">
                <summary><i class="fa-solid fa-key"></i> <b>จัดการคีย์ <span id="kr_key_count"></span></b></summary>
                <div class="kr-section-body">
                    <div class="kr-toolbar">
                        <input id="kr_key_search" class="text_pole kr-search" type="search" placeholder="ค้นหาชื่อคีย์">
                        <button id="kr_refresh" type="button" class="kr-icon-btn" title="รีเฟรช" aria-label="รีเฟรช">
                            <i class="fa-solid fa-rotate"></i>
                        </button>
                    </div>
                    <div class="kr-btn-row">
                        <button id="kr_manual_rotate" type="button" class="kr-btn">
                            <i class="fa-solid fa-shuffle"></i> สลับคีย์ถัดไป
                        </button>
                        <button id="kr_clear_cooldowns" type="button" class="kr-btn">
                            <i class="fa-solid fa-clock-rotate-left"></i> ยกเลิกพักทั้งหมด
                        </button>
                    </div>

                    <details id="kr_bulk_tools" class="kr-subdetails kr-hidden">
                        <summary><b>เครื่องมือล้างคีย์จำนวนมาก</b></summary>
                        <div class="kr-section-body">
                            <div id="kr_bulk_text" class="kr-muted"></div>
                            <div class="kr-btn-row">
                                <button id="kr_bulk_keep" type="button" class="kr-btn">เก็บคีย์หลัก 1 อัน</button>
                                <button id="kr_bulk_all" type="button" class="kr-btn kr-btn-danger">ลบทั้งหมด</button>
                            </div>
                            <div id="kr_bulk_confirm" class="kr-confirm-bar kr-hidden"></div>
                            <div id="kr_bulk_progress" class="kr-muted kr-hidden"></div>
                        </div>
                    </details>

                    <div id="kr_key_list" class="kr-key-list"></div>

                    <div id="kr_pagination" class="kr-pagination kr-hidden">
                        <button id="kr_prev_page" type="button" class="kr-btn">ก่อนหน้า</button>
                        <span id="kr_page_label" class="kr-muted"></span>
                        <button id="kr_next_page" type="button" class="kr-btn">ถัดไป</button>
                    </div>
                </div>
            </details>

            <details class="kr-section">
                <summary><i class="fa-solid fa-sliders"></i> <b>ตั้งค่าการสลับและพักคีย์</b></summary>
                <div class="kr-section-body">
                    <div class="kr-row">
                        <span>วิธีเลือกคีย์ถัดไป</span>
                        <select id="kr_rotation_mode" class="text_pole">
                            <option value="random">สุ่ม (Random)</option>
                            <option value="round-robin">วนตามลำดับ</option>
                        </select>
                    </div>
                    <small class="kr-muted">สุ่มช่วยกระจายโหลดหลายบัญชี · วนตามลำดับไล่คีย์ทีละอัน</small>

                    <div class="kr-row">
                        <span>ลองส่งใหม่อัตโนมัติ</span>
                        <select id="kr_max_retries" class="text_pole">
                            <option value="0">ปิด (สลับอย่างเดียว)</option>
                            <option value="1">1 ครั้ง</option>
                            <option value="2">2 ครั้ง</option>
                            <option value="3">3 ครั้ง</option>
                            <option value="5">5 ครั้ง</option>
                        </select>
                    </div>
                    <small class="kr-muted">จำนวนคีย์สำรองสูงสุดที่จะลองส่งใหม่ในคำขอเดียว (แนะนำ 1–2 ครั้ง)</small>

                    <label class="checkbox_label kr-check-row" for="kr_notifications">
                        <input id="kr_notifications" type="checkbox">
                        <span>แจ้งเตือนเมื่อสลับคีย์</span>
                    </label>
                    <label class="checkbox_label kr-check-row" for="kr_rot_auth">
                        <input id="kr_rot_auth" type="checkbox">
                        <span>สลับเมื่อคีย์ไม่ผ่าน (401/403/invalid key)</span>
                    </label>
                    <label class="checkbox_label kr-check-row" for="kr_rot_quota">
                        <input id="kr_rot_quota" type="checkbox">
                        <span>สลับเมื่อโควต้าหรือ rate limit เต็ม (429)</span>
                    </label>
                    <label class="checkbox_label kr-check-row" for="kr_rot_credit">
                        <input id="kr_rot_credit" type="checkbox">
                        <span>สลับเมื่อเครดิตหมด (402/balance)</span>
                    </label>
                    <label class="checkbox_label kr-check-row" for="kr_rot_prohibited">
                        <input id="kr_rot_prohibited" type="checkbox">
                        <span>สลับเมื่อ Gemini ถูกบล็อกหรือคืนค่าว่าง (PROHIBITED_CONTENT)</span>
                    </label>
                    <label class="checkbox_label kr-check-row" for="kr_rot_server">
                        <input id="kr_rot_server" type="checkbox">
                        <span>สลับเมื่อเซิร์ฟเวอร์ผู้ให้บริการล่มชั่วคราว (5xx/529)</span>
                    </label>

                    <div class="kr-num-grid">
                        <label class="kr-num-field">
                            <span class="kr-muted">พักเมื่อ 429 (วินาที)</span>
                            <input id="kr_cd_quota" class="text_pole" type="number" min="5" max="86400">
                        </label>
                        <label class="kr-num-field">
                            <span class="kr-muted">พักเมื่อ auth fail (นาที)</span>
                            <input id="kr_cd_auth" class="text_pole" type="number" min="1" max="10080">
                        </label>
                        <label class="kr-num-field">
                            <span class="kr-muted">พักเมื่อเครดิตหมด (นาที)</span>
                            <input id="kr_cd_credit" class="text_pole" type="number" min="1" max="10080">
                        </label>
                        <label class="kr-num-field">
                            <span class="kr-muted">หน่วงก่อนลองใหม่ (ms)</span>
                            <input id="kr_retry_delay" class="text_pole" type="number" min="0" max="5000">
                        </label>
                    </div>
                </div>
            </details>

            <details id="kr_diag_section" class="kr-section">
                <summary><i class="fa-solid fa-stethoscope"></i> <b>ตรวจสอบคำขอล่าสุด <span id="kr_diag_count"></span></b></summary>
                <div class="kr-section-body">
                    <div id="kr_diag_status" class="kr-muted">ยังไม่พบคำขอที่มีปัญหา</div>
                    <div class="kr-btn-row">
                        <button id="kr_send_test" type="button" class="kr-btn">
                            <i class="fa-solid fa-vial"></i> ทดสอบคีย์
                        </button>
                        <button id="kr_view_latest" type="button" class="kr-btn">
                            <i class="fa-solid fa-file-lines"></i> ดูรายงานล่าสุด
                        </button>
                        <button id="kr_debug_btn" type="button" class="kr-btn">
                            <i class="fa-solid fa-bug"></i> ข้อมูลระบบ
                        </button>
                        <button id="kr_clear_diag" type="button" class="kr-btn kr-btn-danger">
                            <i class="fa-solid fa-trash"></i> ล้างรายงาน
                        </button>
                    </div>
                    <div id="kr_clear_diag_confirm" class="kr-confirm-bar kr-hidden"></div>
                    <div id="kr_diag_list" class="kr-diag-list"></div>
                </div>
            </details>

            <div class="kr-verline">
                <span class="kr-muted">Key Relay <b>v${VERSION}</b> · <span id="kr_host_badge">${getHostLabel()}</span> <span id="kr_remote_ver"></span></span>
                <div class="kr-btn-row">
                    <button id="kr_check_ver" type="button" class="kr-btn kr-btn-sm">
                        <i class="fa-solid fa-rotate"></i> เช็คเวอร์ชัน
                    </button>
                    <button id="kr_reload_ver" type="button" class="kr-btn kr-btn-sm">
                        <i class="fa-solid fa-cloud-arrow-down"></i> โหลดเวอร์ชันล่าสุด
                    </button>
                </div>
            </div>
                </div>
            </div>
        </div>
    `;

    container.appendChild(wrapper);
    return wrapper;
}

function bindSetting(selector, key, parser = v => v) {
    const el = uiRoot.querySelector(selector);
    if (!el) return;
    const ev = (el.type === 'checkbox' || el.tagName === 'SELECT') ? 'change' : 'input';
    el.addEventListener(ev, () => {
        settings[key] = parser(el.type === 'checkbox' ? el.checked : el.value);
        saveSettings();
        renderSummary();
    });
}

function bindUi() {
    uiRoot.querySelector('#kr_provider').addEventListener('change', (event) => {
        settings.selectedProvider = event.target.value;
        keyListState = { page: 0, query: '', editingId: null, confirmDeleteId: null };
        confirmBulkMode = null;
        saveSettings();
        renderAll();
    });

    uiRoot.querySelector('#kr_follow_source').addEventListener('change', (event) => {
        settings.followChatCompletionSource = Boolean(event.target.checked);
        saveSettings();
        if (settings.followChatCompletionSource) {
            syncProviderFromChatSource(getCurrentChatCompletionSource(), true);
        }
        renderSummary();
    });

    uiRoot.querySelector('#kr_add_keys').addEventListener('click', addKeysFromUi);
    uiRoot.querySelector('#kr_refresh').addEventListener('click', async () => {
        try {
            await readSecrets();
            pruneCooldowns(settings.cooldowns);
            renderAll();
            notify('info', 'รีเฟรชรายการคีย์แล้ว');
        } catch (err) {
            notify('error', `รีเฟรชไม่สำเร็จ: ${collapseDiagnosticText(err?.message || err, 100)}`, true);
        }
    });
    uiRoot.querySelector('#kr_manual_rotate').addEventListener('click', () => manualRotate(currentProvider()));
    uiRoot.querySelector('#kr_clear_cooldowns').addEventListener('click', () => {
        const provider = currentProvider();
        clearAllCooldowns(provider);
        notify('success', `ยกเลิกพักคีย์ทั้งหมดของ ${provider.label} แล้ว`, true);
        renderAll();
    });

    uiRoot.querySelector('#kr_key_search').addEventListener('input', (event) => {
        keyListState.query = event.target.value;
        keyListState.page = 0;
        renderKeyList();
    });
    uiRoot.querySelector('#kr_prev_page').addEventListener('click', () => {
        keyListState.page = Math.max(0, keyListState.page - 1);
        renderKeyList();
    });
    uiRoot.querySelector('#kr_next_page').addEventListener('click', () => {
        keyListState.page += 1;
        renderKeyList();
    });

    uiRoot.querySelector('#kr_bulk_keep').addEventListener('click', () => {
        confirmBulkMode = 'keep-active';
        renderBulkTools();
    });
    uiRoot.querySelector('#kr_bulk_all').addEventListener('click', () => {
        confirmBulkMode = 'delete-all';
        renderBulkTools();
    });

    uiRoot.querySelector('#kr_send_test').addEventListener('click', runConnectionTest);
    uiRoot.querySelector('#kr_view_latest').addEventListener('click', () => {
        const latest = settings.diagnostics?.[0];
        if (!latest) {
            notify('info', 'ยังไม่มีรายงานปัญหา', true);
            return;
        }
        openOverlay('รายงานตรวจสอบ Key Relay', `${latest.providerLabel} · ${latest.host}`, formatDiagnosticReport(latest));
    });
    uiRoot.querySelector('#kr_debug_btn').addEventListener('click', () => {
        openOverlay('ข้อมูลระบบ Key Relay', `${getHostLabel()} · v${VERSION}`, buildDebugReport());
    });
    uiRoot.querySelector('#kr_clear_diag').addEventListener('click', () => {
        if (!settings.diagnostics?.length) return;
        confirmClearReports = !confirmClearReports;
        renderDiagnostics();
    });

    uiRoot.querySelector('#kr_check_ver').addEventListener('click', () => checkRemoteVersion(true));
    uiRoot.querySelector('#kr_reload_ver').addEventListener('click', hardReloadLatest);

    bindSetting('#kr_enabled', 'enabled', Boolean);
    bindSetting('#kr_rotation_mode', 'rotationMode', v => (v === 'round-robin' ? 'round-robin' : 'random'));
    bindSetting('#kr_max_retries', 'maxRetries', v => Math.round(safeNumber(v, 1, 0, 5)));
    bindSetting('#kr_notifications', 'notifications', Boolean);
    bindSetting('#kr_rot_auth', 'rotateAuthErrors', Boolean);
    bindSetting('#kr_rot_quota', 'rotateQuotaErrors', Boolean);
    bindSetting('#kr_rot_credit', 'rotateCreditErrors', Boolean);
    bindSetting('#kr_rot_prohibited', 'rotateProhibitedContent', Boolean);
    bindSetting('#kr_rot_server', 'rotateServerErrors', Boolean);
    bindSetting('#kr_cd_quota', 'quotaCooldownSeconds', v => Math.round(safeNumber(v, 90, 5, 86400)));
    bindSetting('#kr_cd_auth', 'authCooldownMinutes', v => Math.round(safeNumber(v, 1440, 1, 10080)));
    bindSetting('#kr_cd_credit', 'creditCooldownMinutes', v => Math.round(safeNumber(v, 60, 1, 10080)));
    bindSetting('#kr_retry_delay', 'retryDelayMs', v => Math.round(safeNumber(v, 350, 0, 5000)));
}

function populateProviderSelect() {
    const select = uiRoot?.querySelector('#kr_provider');
    if (!select) return;

    // Sort providers that already have stored keys to the top for quick phone access.
    const withKeys = [];
    const others = [];
    for (const p of PROVIDER_LIST) {
        const count = getProviderSecrets(p).length;
        if (count > 0) withKeys.push({ p, count });
        else others.push({ p, count: 0 });
    }

    select.replaceChildren();
    const appendGroup = (label, items) => {
        if (!items.length) return;
        const group = document.createElement('optgroup');
        group.label = label;
        for (const { p, count } of items) {
            const opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = count > 0 ? `${p.label} (${count})` : p.label;
            group.appendChild(opt);
        }
        select.appendChild(group);
    };

    if (withKeys.length) {
        appendGroup('มีคีย์อยู่แล้ว', withKeys);
        appendGroup('ผู้ให้บริการอื่น', others);
    } else {
        for (const { p } of others) {
            const opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = p.label;
            select.appendChild(opt);
        }
    }

    select.value = currentProvider().id;
}

function populateControls() {
    populateProviderSelect();
    const map = {
        '#kr_enabled': settings.enabled,
        '#kr_follow_source': settings.followChatCompletionSource,
        '#kr_rotation_mode': settings.rotationMode,
        '#kr_max_retries': String(settings.maxRetries),
        '#kr_notifications': settings.notifications,
        '#kr_rot_auth': settings.rotateAuthErrors,
        '#kr_rot_quota': settings.rotateQuotaErrors,
        '#kr_rot_credit': settings.rotateCreditErrors,
        '#kr_rot_prohibited': settings.rotateProhibitedContent,
        '#kr_rot_server': settings.rotateServerErrors,
        '#kr_cd_quota': settings.quotaCooldownSeconds,
        '#kr_cd_auth': settings.authCooldownMinutes,
        '#kr_cd_credit': settings.creditCooldownMinutes,
        '#kr_retry_delay': settings.retryDelayMs,
    };
    for (const [sel, val] of Object.entries(map)) {
        const el = uiRoot.querySelector(sel);
        if (!el) continue;
        if (el.type === 'checkbox') el.checked = Boolean(val);
        else el.value = val;
    }
}

function renderConflictBanner() {
    if (!uiRoot) return;
    detectConflicts();
    const banner = uiRoot.querySelector('#kr_conflict_banner');
    if (!banner) return;
    if (conflictNames.length) {
        banner.classList.remove('kr-hidden');
        banner.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> พบส่วนเสริมสลับคีย์อื่น (${conflictNames.join(', ')}) กำลังเปิดอยู่ จึงพัก Key Relay ชั่วคราวเพื่อไม่ให้สลับคีย์ชนกัน กรุณาปิดตัวเดิมแล้วรีโหลดหน้า`;
    } else {
        banner.classList.add('kr-hidden');
        banner.textContent = '';
    }
}

function renderSummary() {
    if (!uiRoot) return;
    pruneCooldowns(settings.cooldowns);
    const provider = currentProvider();
    const secrets = getProviderSecrets(provider);
    const active = getActiveSecret(provider);
    const cooling = secrets.filter(s => cooldownRemaining(settings.cooldowns, provider.id, s.id) > 0).length;
    const ready = Math.max(0, secrets.length - cooling);

    const statusEl = uiRoot.querySelector('#kr_status_text');
    if (conflictNames.length) {
        statusEl.textContent = 'พักชั่วคราว (ชนกับส่วนเสริมอื่น)';
        statusEl.className = 'kr-status-warn';
    } else if (!settings.enabled) {
        statusEl.textContent = 'ปิดอยู่';
        statusEl.className = 'kr-muted';
    } else {
        statusEl.textContent = `เปิด · พร้อม ${ready}/${secrets.length} คีย์`;
        statusEl.className = 'kr-status-ok';
    }

    uiRoot.querySelector('#kr_active_text').textContent = getDisplayName(active);
    uiRoot.querySelector('#kr_key_count').textContent = `(${secrets.length})`;
    const input = uiRoot.querySelector('#kr_key_input');
    if (input) input.placeholder = `${provider.placeholder}\nชื่อสำรอง | ${provider.placeholder}`;
}

function renderBulkTools() {
    if (!uiRoot) return;
    const provider = currentProvider();
    const count = getProviderSecrets(provider).length;
    const details = uiRoot.querySelector('#kr_bulk_tools');
    const text = uiRoot.querySelector('#kr_bulk_text');
    const confirmBar = uiRoot.querySelector('#kr_bulk_confirm');
    const show = count >= LARGE_KEY_COUNT;

    details.classList.toggle('kr-hidden', !show);
    if (!show) {
        details.open = false;
        confirmBulkMode = null;
        return;
    }

    text.textContent = `พบ ${count} คีย์ใน ${provider.label} · การลบย้อนกลับไม่ได้`;
    confirmBar.replaceChildren();

    if (!confirmBulkMode) {
        confirmBar.classList.add('kr-hidden');
        return;
    }

    confirmBar.classList.remove('kr-hidden');
    const msg = document.createElement('span');
    msg.textContent = confirmBulkMode === 'keep-active'
        ? `ยืนยันลบคีย์สำรอง ${Math.max(0, count - 1)} อัน เหลือคีย์หลัก 1 อัน?`
        : `ยืนยันลบทั้ง ${count} คีย์ของ ${provider.label}?`;

    const yesBtn = document.createElement('button');
    yesBtn.type = 'button';
    yesBtn.className = 'kr-btn kr-btn-danger kr-btn-sm';
    yesBtn.textContent = 'ลบ';
    yesBtn.addEventListener('click', () => executeBulkDelete(confirmBulkMode));

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'kr-btn kr-btn-sm';
    cancelBtn.textContent = 'ยกเลิก';
    cancelBtn.addEventListener('click', () => {
        confirmBulkMode = null;
        renderBulkTools();
    });

    confirmBar.append(msg, yesBtn, cancelBtn);
}

function renderKeyList() {
    if (!uiRoot) return;
    pruneCooldowns(settings.cooldowns);
    const provider = currentProvider();
    const list = uiRoot.querySelector('#kr_key_list');
    const pagination = uiRoot.querySelector('#kr_pagination');
    list.replaceChildren();

    const secrets = getProviderSecrets(provider);
    const query = keyListState.query.trim().toLowerCase();
    const filtered = secrets.filter(s => {
        if (!query) return true;
        return `${getDisplayName(s)} ${s.value || ''}`.toLowerCase().includes(query);
    });

    if (!filtered.length) {
        const empty = document.createElement('div');
        empty.className = 'kr-empty';
        empty.textContent = secrets.length
            ? 'ไม่พบคีย์ที่ตรงกับคำค้นหา'
            : `ยังไม่มีคีย์ของ ${provider.label} · เปิดหัวข้อ เพิ่ม API key เพื่อเพิ่มคีย์`;
        list.appendChild(empty);
        pagination.classList.add('kr-hidden');
        return;
    }

    const pageSize = safeNumber(settings.keyPageSize, 10, 5, 50);
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    keyListState.page = Math.min(keyListState.page, totalPages - 1);
    const start = keyListState.page * pageSize;
    const items = filtered.slice(start, start + pageSize);

    for (const secret of items) {
        const row = document.createElement('div');
        row.className = `kr-key-row${secret.active ? ' is-active' : ''}`;

        const meta = document.createElement('div');
        meta.className = 'kr-key-meta';

        const titleLine = document.createElement('div');
        titleLine.className = 'kr-key-title';
        const nameEl = document.createElement('strong');
        nameEl.textContent = getDisplayName(secret);
        titleLine.appendChild(nameEl);

        if (secret.active) {
            const badge = document.createElement('span');
            badge.className = 'kr-badge kr-badge-active';
            badge.textContent = 'กำลังใช้';
            titleLine.appendChild(badge);
        }

        const masked = document.createElement('div');
        masked.className = 'kr-muted kr-masked';
        masked.textContent = secret.value || `ID: ${String(secret.id || '').slice(0, 8)}…`;
        meta.append(titleLine, masked);

        const rem = cooldownRemaining(settings.cooldowns, provider.id, secret.id);
        if (rem > 0) {
            const cd = document.createElement('div');
            cd.className = 'kr-cooldown-pill';
            cd.innerHTML = `<i class="fa-solid fa-hourglass-half"></i> พักอีกประมาณ ${formatRemainingTh(rem)}`;
            meta.appendChild(cd);
        }

        row.appendChild(meta);

        // Inline rename editor (no window.prompt!)
        if (keyListState.editingId === secret.id) {
            const editRow = document.createElement('div');
            editRow.className = 'kr-inline-edit';
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'text_pole';
            input.value = secret.label || '';
            input.placeholder = 'ชื่อคีย์ใหม่';
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') saveRenameKey(provider, secret.id, input.value);
                if (e.key === 'Escape') {
                    keyListState.editingId = null;
                    renderKeyList();
                }
            });
            const saveBtn = document.createElement('button');
            saveBtn.type = 'button';
            saveBtn.className = 'kr-btn kr-btn-primary kr-btn-sm';
            saveBtn.textContent = 'บันทึก';
            saveBtn.addEventListener('click', () => saveRenameKey(provider, secret.id, input.value));

            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'kr-btn kr-btn-sm';
            cancelBtn.textContent = 'ยกเลิก';
            cancelBtn.addEventListener('click', () => {
                keyListState.editingId = null;
                renderKeyList();
            });
            editRow.append(input, saveBtn, cancelBtn);
            row.appendChild(editRow);
        } else if (keyListState.confirmDeleteId === secret.id) {
            // Inline 2-step delete confirm (no window.confirm!)
            const confirmBar = document.createElement('div');
            confirmBar.className = 'kr-confirm-bar';
            const msg = document.createElement('span');
            msg.textContent = `ลบ “${getDisplayName(secret)}” ออกจาก Secret Manager?`;
            const yesBtn = document.createElement('button');
            yesBtn.type = 'button';
            yesBtn.className = 'kr-btn kr-btn-danger kr-btn-sm';
            yesBtn.textContent = 'ลบ';
            yesBtn.addEventListener('click', () => confirmRemoveKey(provider, secret.id, getDisplayName(secret)));
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'kr-btn kr-btn-sm';
            cancelBtn.textContent = 'ยกเลิก';
            cancelBtn.addEventListener('click', () => {
                keyListState.confirmDeleteId = null;
                renderKeyList();
            });
            confirmBar.append(msg, yesBtn, cancelBtn);
            row.appendChild(confirmBar);
        } else {
            const actions = document.createElement('div');
            actions.className = 'kr-btn-row';
            if (!secret.active) {
                const useBtn = document.createElement('button');
                useBtn.type = 'button';
                useBtn.className = 'kr-btn kr-btn-sm';
                useBtn.textContent = 'ใช้';
                useBtn.addEventListener('click', () => activateKey(provider, secret.id));
                actions.appendChild(useBtn);
            }
            if (rem > 0) {
                const uncoolBtn = document.createElement('button');
                uncoolBtn.type = 'button';
                uncoolBtn.className = 'kr-btn kr-btn-sm';
                uncoolBtn.textContent = 'ยกเลิกพัก';
                uncoolBtn.addEventListener('click', () => {
                    clearCooldown(provider, secret.id);
                    renderAll();
                });
                actions.appendChild(uncoolBtn);
            }
            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'kr-btn kr-btn-sm';
            editBtn.textContent = 'แก้ไข';
            editBtn.addEventListener('click', () => {
                keyListState.editingId = secret.id;
                keyListState.confirmDeleteId = null;
                renderKeyList();
            });
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'kr-btn kr-btn-danger kr-btn-sm';
            delBtn.textContent = 'ลบ';
            delBtn.addEventListener('click', () => {
                keyListState.confirmDeleteId = secret.id;
                keyListState.editingId = null;
                renderKeyList();
            });
            actions.append(editBtn, delBtn);
            row.appendChild(actions);
        }

        list.appendChild(row);
    }

    pagination.classList.toggle('kr-hidden', filtered.length <= pageSize);
    uiRoot.querySelector('#kr_page_label').textContent = `หน้า ${keyListState.page + 1}/${totalPages}`;
    uiRoot.querySelector('#kr_prev_page').disabled = keyListState.page <= 0;
    uiRoot.querySelector('#kr_next_page').disabled = keyListState.page >= totalPages - 1;
}

function formatShortTime(iso) {
    try {
        return new Intl.DateTimeFormat('th-TH', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
    } catch {
        return String(iso || '');
    }
}

function renderDiagnostics() {
    if (!uiRoot) return;
    const records = Array.isArray(settings.diagnostics) ? settings.diagnostics : [];
    const list = uiRoot.querySelector('#kr_diag_list');
    const count = uiRoot.querySelector('#kr_diag_count');
    const status = uiRoot.querySelector('#kr_diag_status');
    const viewBtn = uiRoot.querySelector('#kr_view_latest');
    const clearBtn = uiRoot.querySelector('#kr_clear_diag');
    const confirmBar = uiRoot.querySelector('#kr_clear_diag_confirm');

    count.textContent = records.length ? `(${records.length})` : '';
    if (viewBtn) viewBtn.disabled = records.length === 0;
    if (clearBtn) clearBtn.disabled = records.length === 0;

    confirmBar.replaceChildren();
    if (confirmClearReports && records.length) {
        confirmBar.classList.remove('kr-hidden');
        const msg = document.createElement('span');
        msg.textContent = `ล้างรายงานทั้งหมด (${records.length} รายการ)?`;
        const yesBtn = document.createElement('button');
        yesBtn.type = 'button';
        yesBtn.className = 'kr-btn kr-btn-danger kr-btn-sm';
        yesBtn.textContent = 'ลบ';
        yesBtn.addEventListener('click', () => {
            settings.diagnostics = [];
            confirmClearReports = false;
            saveSettings();
            renderDiagnostics();
            notify('success', 'ล้างรายงานแล้ว', true);
        });
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'kr-btn kr-btn-sm';
        cancelBtn.textContent = 'ยกเลิก';
        cancelBtn.addEventListener('click', () => {
            confirmClearReports = false;
            renderDiagnostics();
        });
        confirmBar.append(msg, yesBtn, cancelBtn);
    } else {
        confirmBar.classList.add('kr-hidden');
    }

    list.replaceChildren();
    if (!records.length) {
        status.textContent = 'ยังไม่พบคำขอที่มีปัญหา (เก็บเฉพาะปัญหาล่าสุด 5 รายการ ตัดคีย์และข้อความแชทออก)';
        return;
    }

    const latest = records[0];
    const lastAttempt = latest.attempts?.[latest.attempts.length - 1];
    status.textContent = `${latest.providerLabel} · ${latest.recovered ? 'สลับแล้วผ่าน' : (lastAttempt?.cause || 'ไม่สำเร็จ')}`;

    for (const rec of records) {
        const card = document.createElement('div');
        card.className = 'kr-diag-card';
        const firstAttempt = rec.attempts?.[0];
        const head = document.createElement('div');
        head.className = 'kr-diag-head';

        const title = document.createElement('strong');
        title.textContent = `${rec.providerLabel} · ${rec.recovered ? 'กู้คืนสำเร็จ' : (firstAttempt?.cause || 'ล้มเหลว')}`;

        const badge = document.createElement('span');
        badge.className = `kr-badge ${rec.recovered ? 'kr-badge-ok' : 'kr-badge-danger'}`;
        badge.textContent = rec.recovered ? 'ผ่านหลังสลับ' : 'ไม่สำเร็จ';
        head.append(title, badge);

        const sub = document.createElement('div');
        sub.className = 'kr-muted';
        sub.textContent = `${formatShortTime(rec.createdAt)} · ${rec.host} · ${rec.attempts?.length || 0} รอบ`;

        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'kr-btn kr-btn-sm';
        openBtn.innerHTML = '<i class="fa-solid fa-file-lines"></i> ดูรายละเอียด';
        openBtn.addEventListener('click', () => {
            openOverlay('รายงานตรวจสอบ Key Relay', `${rec.providerLabel} · ${rec.host}`, formatDiagnosticReport(rec));
        });

        card.append(head, sub, openBtn);
        list.appendChild(card);
    }
}

function renderVersionLine() {
    const el = uiRoot?.querySelector('#kr_remote_ver');
    if (!el) return;
    if (remoteVersion && newerVersion(remoteVersion, VERSION)) {
        el.textContent = `· ติดตั้งไว้ v${remoteVersion} ยังไม่ได้โหลด กด "โหลดเวอร์ชันล่าสุด"`;
        el.className = 'kr-status-warn';
    } else if (remoteVersion) {
        el.textContent = '· เป็นเวอร์ชันล่าสุดที่ติดตั้งไว้แล้ว';
        el.className = 'kr-muted';
    } else {
        el.textContent = '';
    }
}

function renderAll() {
    if (!uiRoot) return;
    renderConflictBanner();
    populateControls();
    renderSummary();
    renderBulkTools();
    renderKeyList();
    renderDiagnostics();
    renderVersionLine();
}

// ── Provider sync & slash commands ────────────────────────────────────────────

function syncProviderFromChatSource(source, announce = false) {
    if (!settings?.followChatCompletionSource) return false;
    const provider = resolveProvider(source, { vertexaiAuthMode: getVertexAiAuthMode(), secretState });
    if (!provider || settings.selectedProvider === provider.id) return false;
    settings.selectedProvider = provider.id;
    keyListState = { page: 0, query: '', editingId: null, confirmDeleteId: null };
    saveSettings();
    renderAll();
    if (announce) notify('info', `ติดตามผู้ให้บริการเป็น ${provider.label}`);
    return true;
}

function subscribe(eventName, handler) {
    const ctx = getContext();
    if (!eventName || !ctx?.eventSource?.on) return;
    ctx.eventSource.on(eventName, handler);
    subscriptions.push([eventName, handler]);
}

function registerCommands() {
    const ctx = getContext();
    if (typeof ctx?.registerSlashCommand !== 'function' && !ctx?.SlashCommandParser) return;
    try {
        const Parser = ctx.SlashCommandParser;
        const Cmd = ctx.SlashCommand;
        if (Parser?.addCommandObject && Cmd?.fromProps) {
            Parser.addCommandObject(Cmd.fromProps({
                name: 'keyrelay',
                callback: async (_args, value) => {
                    const arg = String(value || '').trim().toLowerCase();
                    const provider = currentProvider();
                    if (arg === 'rotate' || arg === 'next') {
                        await manualRotate(provider);
                        return getDisplayName(getActiveSecret(provider));
                    }
                    await readSecrets();
                    const active = getActiveSecret(provider);
                    const count = getProviderSecrets(provider).length;
                    const msg = `${provider.label}: ${getDisplayName(active)} (${count} คีย์ · ${getHostLabel()})`;
                    notify('info', msg, true);
                    return msg;
                },
                helpString: 'เช็คคีย์ที่ใช้อยู่ หรือพิมพ์ /keyrelay rotate เพื่อสลับคีย์ถัดไป',
            }));
            Parser.addCommandObject(Cmd.fromProps({
                name: 'kr-debug',
                callback: () => {
                    const text = buildDebugReport();
                    openOverlay('ข้อมูลระบบ Key Relay', `${getHostLabel()} · v${VERSION}`, text);
                    return text;
                },
                helpString: 'เปิดหน้าต่างข้อมูลระบบ Key Relay',
            }));
        }
    } catch (error) {
        console.warn(`${LOG} slash command registration skipped`, error);
    }
}

function handleEscape(event) {
    if (event.key !== 'Escape') return;
    if (overlayRoot && !overlayRoot.classList.contains('kr-hidden')) {
        event.stopPropagation();
        closeOverlay();
    }
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────

async function initialize() {
    if (initialized) return;
    initialized = true;

    try {
        installThemePalette({ prefix: 'kr' });
    } catch (err) {
        console.warn(`${LOG} theme-palette failed`, err);
    }

    loadSettings();
    installFetchInterceptor();

    try {
        await readSecrets();
    } catch (err) {
        console.warn(`${LOG} initial readSecrets failed`, err);
    }

    uiRoot = buildUi();
    if (uiRoot) {
        bindUi();
        syncProviderFromChatSource(getCurrentChatCompletionSource(), false);
        renderAll();
    }

    document.addEventListener('keydown', handleEscape);

    const ctx = getContext();
    const ev = ctx?.eventTypes || {};
    const onSecretEvent = async () => {
        try {
            await readSecrets();
            renderAll();
        } catch { /* ignore */ }
    };

    subscribe(ev.CHATCOMPLETION_SOURCE_CHANGED, (src) => syncProviderFromChatSource(src, false));
    subscribe(ev.SECRET_WRITTEN, onSecretEvent);
    subscribe(ev.SECRET_ROTATED, onSecretEvent);
    subscribe(ev.SECRET_DELETED, onSecretEvent);
    subscribe(ev.SECRET_EDITED, onSecretEvent);
    subscribe(ev.APP_READY, () => {
        installFetchInterceptor();
        renderAll();
    });

    registerCommands();
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void checkRemoteVersion(false);
    });
    versionCheckTimer = setTimeout(() => {
        versionCheckTimer = null;
        void checkRemoteVersion(false);
    }, 3000);

    globalThis.KeyRelay = {
        version: VERSION,
        host: getHostLabel,
        status: () => ({
            version: VERSION,
            host: getHostLabel(),
            enabled: settings.enabled,
            provider: currentProvider().id,
            activeKey: getDisplayName(getActiveSecret(currentProvider())),
            keyCount: getProviderSecrets(currentProvider()).length,
        }),
        rotate: () => manualRotate(currentProvider()),
        openReport: () => {
            const latest = settings.diagnostics?.[0];
            openOverlay(
                'รายงานตรวจสอบ Key Relay',
                latest ? `${latest.providerLabel} · ${latest.host}` : getHostLabel(),
                latest ? formatDiagnosticReport(latest) : buildDebugReport(),
            );
        },
        debug: () => buildDebugReport(),
    };
}

export async function onActivate() {
    await initialize();
}

export function onDisable() {
    uninstallFetchInterceptor();
    if (versionCheckTimer) {
        clearTimeout(versionCheckTimer);
        versionCheckTimer = null;
    }
    document.removeEventListener('keydown', handleEscape);
    const ctx = getContext();
    for (const [ev, fn] of subscriptions.splice(0)) {
        ctx?.eventSource?.removeListener?.(ev, fn);
    }
    uiRoot?.remove();
    overlayRoot?.remove();
    uiRoot = null;
    overlayRoot = null;
    initialized = false;
}

function boot() {
    const start = () => { void initialize(); };
    const ctx = getContext();
    if (document.readyState === 'loading') {
        if (ctx?.eventSource && ctx?.eventTypes?.APP_READY) {
            ctx.eventSource.on(ctx.eventTypes.APP_READY, start);
        } else {
            document.addEventListener('DOMContentLoaded', start, { once: true });
        }
    } else {
        queueMicrotask(start);
    }
}

boot();
