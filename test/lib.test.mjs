import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    PROVIDER_LIST,
    resolveProvider,
    normalizeSettings,
    pruneCooldowns,
    cooldownRemaining,
    formatRemainingTh,
    getCooldownDuration,
    isRotationEnabled,
    pickNextKey,
    redactSensitiveText,
    stripTauriErrorPrefix,
    extractEmbeddedStatus,
    extractJsonPayloadError,
    extractStreamPayloadError,
    parseStreamPayloadLine,
    streamPayloadHasVisibleOutput,
    classifyFailure,
    classifyThrownError,
    parseKeyLines,
    validateKey,
    formatDiagnosticReport,
} from '../lib.js';

describe('resolveProvider', () => {
    it('resolves all built-in chat completion sources', () => {
        for (const p of PROVIDER_LIST) {
            const resolved = resolveProvider(p.source);
            assert.equal(resolved?.id, p.id);
            assert.equal(resolved?.secretKey, p.secretKey);
        }
    });

    it('switches Vertex AI secret key for full service-account auth mode', () => {
        assert.equal(resolveProvider('vertexai', { vertexaiAuthMode: 'express' }).secretKey, 'api_key_vertexai');
        assert.equal(resolveProvider('vertexai', { vertexaiAuthMode: 'full' }).secretKey, 'vertexai_service_account_json');
    });

    it('falls back dynamically for future providers present in secretState', () => {
        const dyn = resolveProvider('future_llm', { secretState: { api_key_future_llm: [{ id: '1' }] } });
        assert.equal(dyn?.secretKey, 'api_key_future_llm');
        assert.equal(resolveProvider('future_llm', { secretState: {} }), null);
    });
});

describe('TauriTavern synthetic error detection (non-streaming JSON)', () => {
    it('detects TauriTavern HTTP 200 synthetic error completion with 429', () => {
        const payload = {
            id: 'tauritavern-error-1734000000',
            object: 'chat.completion',
            choices: [{
                index: 0,
                message: {
                    role: 'assistant',
                    content: '[API Error]\nGoogle Gemini endpoint failed with status 429: Resource has been exhausted (e.g. check quota).',
                },
                finish_reason: 'stop',
            }],
        };

        const err = extractJsonPayloadError(payload);
        assert.ok(err);
        assert.equal(err.source, 'tauritavern');
        assert.equal(err.status, 429);

        const failure = classifyFailure(200, err.combined);
        assert.equal(failure.kind, 'quota');
        assert.equal(failure.status, 429);
    });

    it('detects localized TauriTavern [API Error] header', () => {
        const payload = {
            id: 'chatcmpl-123',
            choices: [{
                message: {
                    role: 'assistant',
                    content: '[ข้อผิดพลาด API]\nAPI key not valid. Please pass a valid API key.',
                },
            }],
        };
        const err = extractJsonPayloadError(payload);
        assert.ok(err);
        assert.equal(err.source, 'tauritavern');
        const failure = classifyFailure(200, err.combined);
        assert.equal(failure.kind, 'auth');
    });

    it('supports custom localized label from SillyTavern.i18n', () => {
        const res = stripTauriErrorPrefix('[Erro de API]\nInsufficient credits', ['Erro de API']);
        assert.equal(res.matched, true);
        assert.equal(res.message, 'Insufficient credits');
    });

    it('ignores normal assistant JSON completion', () => {
        const payload = {
            id: 'chatcmpl-ok',
            choices: [{ message: { role: 'assistant', content: 'สวัสดีค่ะ มีอะไรให้ช่วยไหมคะ' } }],
        };
        assert.equal(extractJsonPayloadError(payload), null);
    });

    it('detects TauriTavern Gemini PROHIBITED_CONTENT error text', () => {
        const payload = {
            id: 'tauritavern-error-123',
            choices: [{
                message: {
                    role: 'assistant',
                    content: '[API Error]\nGoogle Gemini API returned no candidate. Prompt was blocked due to: PROHIBITED_CONTENT',
                },
            }],
        };
        const err = extractJsonPayloadError(payload);
        assert.ok(err);
        const failure = classifyFailure(200, err.combined);
        assert.equal(failure.kind, 'generation');
        assert.equal(failure.code, 'generation-empty');
    });
});

describe('TauriTavern synthetic error detection (streaming SSE)', () => {
    it('detects OpenAI-style TauriTavern error chunk and does NOT mark as visible output', () => {
        const chunk = {
            id: 'tauritavern-error-chunk-1734000000',
            object: 'chat.completion.chunk',
            choices: [{
                index: 0,
                delta: { content: '[API Error]\nOpenRouter endpoint failed with status 402: Insufficient credits.' },
                finish_reason: null,
            }],
        };
        assert.equal(streamPayloadHasVisibleOutput(chunk), false);
        const err = extractStreamPayloadError(chunk);
        assert.ok(err);
        assert.equal(err.status, 402);
        assert.equal(classifyFailure(200, err.combined).kind, 'credit');
    });

    it('detects Gemini/Vertex TauriTavern error chunk in candidates.parts', () => {
        const chunk = {
            candidates: [{
                index: 0,
                content: {
                    parts: [{ text: '[API Error]\nGoogle Gemini endpoint failed with status 429: Quota exceeded' }],
                },
            }],
        };
        assert.equal(streamPayloadHasVisibleOutput(chunk), false);
        const err = extractStreamPayloadError(chunk);
        assert.ok(err);
        assert.equal(err.source, 'tauritavern');
        assert.equal(err.status, 429);
        assert.equal(classifyFailure(200, err.combined).kind, 'quota');
    });

    it('detects Claude TauriTavern error chunk in delta.text', () => {
        const chunk = { delta: { text: '[API Error]\nInvalid x-api-key' } };
        assert.equal(streamPayloadHasVisibleOutput(chunk), false);
        const err = extractStreamPayloadError(chunk);
        assert.ok(err);
        assert.equal(classifyFailure(200, err.combined).kind, 'auth');
    });

    it('detects Cohere TauriTavern error chunk', () => {
        const chunk = {
            type: 'content-delta',
            delta: { message: { content: { text: '[API Error]\nCohere endpoint failed with status 503: Service unavailable' } } },
        };
        assert.equal(streamPayloadHasVisibleOutput(chunk), false);
        const err = extractStreamPayloadError(chunk);
        assert.ok(err);
        assert.equal(classifyFailure(200, err.combined).kind, 'server');
    });

    it('recognizes real visible output across Gemini, OpenAI, Claude, and Cohere chunks', () => {
        assert.equal(streamPayloadHasVisibleOutput({
            candidates: [{ content: { parts: [{ text: 'สวัสดี' }] } }],
        }), true);
        assert.equal(streamPayloadHasVisibleOutput({
            choices: [{ delta: { content: 'Hello' } }],
        }), true);
        assert.equal(streamPayloadHasVisibleOutput({
            delta: { text: 'Bonjour' },
        }), true);
        assert.equal(streamPayloadHasVisibleOutput({
            delta: { message: { content: { text: 'Hola' } } },
        }), true);
    });

    it('detects raw Gemini blocked candidate in SSE', () => {
        const chunk = {
            promptFeedback: { blockReason: 'PROHIBITED_CONTENT' },
        };
        const err = extractStreamPayloadError(chunk);
        assert.ok(err);
        assert.equal(classifyFailure(200, err.combined).kind, 'generation');
    });

    it('parses SSE data lines cleanly', () => {
        assert.deepEqual(parseStreamPayloadLine('data: {"ok":1}'), { ok: 1 });
        assert.equal(parseStreamPayloadLine('data: [DONE]'), null);
        assert.equal(parseStreamPayloadLine(': keep-alive'), null);
    });
});

describe('classifyFailure & extractEmbeddedStatus', () => {
    it('extracts embedded HTTP status codes', () => {
        assert.equal(extractEmbeddedStatus('Google Gemini endpoint failed with status 429: quota'), 429);
        assert.equal(extractEmbeddedStatus('OpenRouter endpoint failed with status 402: no credit'), 402);
        assert.equal(extractEmbeddedStatus('503 UNAVAILABLE'), 503);
        assert.equal(extractEmbeddedStatus('{"error":{"code":529,"type":"overloaded_error"}}'), 529);
    });

    it('classifies native ST HTTP error codes and Z.AI business codes', () => {
        assert.equal(classifyFailure(401, 'Unauthorized').kind, 'auth');
        assert.equal(classifyFailure(403, 'Forbidden').kind, 'auth');
        assert.equal(classifyFailure(429, 'Rate limit exceeded').kind, 'quota');
        assert.equal(classifyFailure(402, 'Insufficient credits').kind, 'credit');
        assert.equal(classifyFailure(503, 'Unavailable').kind, 'server');
        assert.equal(classifyFailure(200, 'Error code 1113: account in arrears').kind, 'credit');
        assert.equal(classifyFailure(200, 'Error code 1304: usage limit reached').kind, 'quota');
        assert.equal(classifyFailure(413, 'Prompt too long').kind, 'other');
        assert.equal(classifyFailure(413, 'Prompt too long').code, 'context');
    });

    it('unwraps TauriTavern quiet HTTP 502 wrapper to embedded upstream status', () => {
        const f429 = classifyFailure(502, JSON.stringify({ error: { message: 'OpenRouter endpoint failed with status 429: slow down' } }));
        assert.equal(f429.kind, 'quota');
        assert.equal(f429.status, 429);

        const f402 = classifyFailure(502, JSON.stringify({ error: { message: 'OpenRouter endpoint failed with status 402: billing' } }));
        assert.equal(f402.kind, 'credit');
        assert.equal(f402.status, 402);
    });

    it('classifies thrown network / abort errors', () => {
        assert.equal(classifyThrownError({ name: 'AbortError', message: 'aborted' }).code, 'aborted');
        assert.equal(classifyThrownError(new TypeError('Failed to fetch')).code, 'network');
    });
});

describe('pickNextKey (random & round-robin) and cooldowns', () => {
    const secrets = [
        { id: 'k1', label: 'Key 1', active: true },
        { id: 'k2', label: 'Key 2', active: false },
        { id: 'k3', label: 'Key 3', active: false },
        { id: 'k4', label: 'Key 4', active: false },
    ];

    it('picks next key in circular order in round-robin mode and skips cooldowns', () => {
        const now = 10_000;
        const p1 = pickNextKey(secrets, { activeId: 'k1', mode: 'round-robin', now });
        assert.equal(p1?.id, 'k2');

        const p2 = pickNextKey(secrets, {
            activeId: 'k1',
            mode: 'round-robin',
            providerCooldowns: { k2: now + 5000 },
            now,
        });
        assert.equal(p2?.id, 'k3');

        // Wrap-around from last key to k1
        const p3 = pickNextKey(secrets, { activeId: 'k4', mode: 'round-robin', now });
        assert.equal(p3?.id, 'k1');
    });

    it('picks uniformly in random mode and excludes active + cooling keys', () => {
        const now = 10_000;
        const pick = pickNextKey(secrets, {
            activeId: 'k1',
            providerCooldowns: { k2: now + 5000, k3: now + 5000 },
            now,
            mode: 'random',
            rng: () => 0.5,
        });
        assert.equal(pick?.id, 'k4');

        const none = pickNextKey(secrets, {
            activeId: 'k1',
            providerCooldowns: { k2: now + 1, k3: now + 1, k4: now + 1 },
            now,
            mode: 'random',
        });
        assert.equal(none, null);
    });

    it('prunes expired cooldowns and formats Thai remaining durations', () => {
        const cooldowns = { makersuite: { a: 500, b: 15_000 } };
        assert.equal(pruneCooldowns(cooldowns, 1000), true);
        assert.equal(cooldowns.makersuite.a, undefined);
        assert.equal(cooldownRemaining(cooldowns, 'makersuite', 'b', 1000), 14_000);
        assert.equal(formatRemainingTh(14_000), '14 วินาที');
        assert.equal(formatRemainingTh(125_000), '3 นาที');
        assert.equal(formatRemainingTh(7_200_000), '2 ชั่วโมง');
    });

    it('respects settings toggles and cooldown durations', () => {
        const s = normalizeSettings({ rotateServerErrors: false, quotaCooldownSeconds: 120 });
        assert.equal(isRotationEnabled(s, { kind: 'quota' }), true);
        assert.equal(isRotationEnabled(s, { kind: 'server' }), false);
        assert.equal(getCooldownDuration(s, { kind: 'quota' }), 120_000);
    });
});

describe('parseKeyLines, validateKey, redaction & report formatting', () => {
    it('parses plain lines, labeled lines, and deduplicates', () => {
        const parsed = parseKeyLines(
            'AIza1111111111111111111\nMain | AIza2222222222222222222\nAIza1111111111111111111\n\n',
            'Gem',
            2,
        );
        assert.equal(parsed.length, 2);
        assert.deepEqual(parsed[0], { label: 'Gem 3', value: 'AIza1111111111111111111' });
        assert.deepEqual(parsed[1], { label: 'Main', value: 'AIza2222222222222222222' });
    });

    it('validates provider key formats gently', () => {
        const gm = resolveProvider('makersuite');
        assert.equal(validateKey(gm, 'AIzaSyAbcdef123456').warning, '');
        assert.ok(validateKey(gm, 'weird-key').warning.length > 0);
        assert.equal(validateKey(gm, '').valid, false);
    });

    it('redacts sensitive tokens and keys from error details', () => {
        const raw = 'Error for AIzaSyABCDEFGHIJKLMNOP12345 and sk-or-v1-abcdef1234567890 Bearer tok_123456';
        const clean = redactSensitiveText(raw);
        assert.ok(!clean.includes('AIzaSy'));
        assert.ok(!clean.includes('sk-or-v1-'));
        assert.ok(!clean.includes('tok_123456'));
    });

    it('formats a readable multi-attempt diagnostic report', () => {
        const report = formatDiagnosticReport({
            id: 'KR-test-1',
            host: 'TauriTavern',
            version: '1.0.0',
            provider: 'makersuite',
            providerLabel: 'Google AI Studio',
            model: 'gemini-2.5-pro',
            requestType: 'chat',
            streaming: true,
            createdAt: '2026-12-13T12:00:00.000Z',
            elapsedMs: 1450,
            recovered: true,
            attempts: [
                {
                    keyLabel: 'Gem 1',
                    status: 429,
                    causeCode: 'quota',
                    cause: 'โควต้าเต็ม',
                    detail: 'Google Gemini endpoint failed with status 429',
                    rotatedTo: 'Gem 2',
                    rotationReason: 'success',
                },
                {
                    keyLabel: 'Gem 2',
                    status: 200,
                    causeCode: 'success',
                    cause: 'สำเร็จ',
                },
            ],
        });
        assert.ok(report.includes('RECOVERED'));
        assert.ok(report.includes('Host        : TauriTavern'));
        assert.ok(report.includes('Switch: -> Gem 2'));
    });
});
