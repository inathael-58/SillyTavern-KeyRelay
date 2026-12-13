import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Minimal browser harness so we can test index.js's real fetch interceptor
// against realistic TauriTavern (HTTP 200 [API Error]) and SillyTavern (HTTP 4xx) flows.
function createMockBrowser({ isTauri = true, initialSecrets, onGenerate }) {
    const secrets = structuredClone(initialSecrets);
    const events = new Map();
    const emitted = [];
    const rotatedCalls = [];

    const makeElement = () => ({
        id: '',
        className: '',
        innerHTML: '',
        textContent: '',
        value: '',
        checked: false,
        disabled: false,
        open: false,
        style: {},
        classList: {
            add() {},
            remove() {},
            toggle() {},
            contains() { return false; },
        },
        setAttribute() {},
        appendChild() {},
        append() {},
        replaceChildren() {},
        addEventListener() {},
        removeEventListener() {},
        remove() {},
        querySelector() { return null; },
        querySelectorAll() { return []; },
    });

    const mockFetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : (input instanceof URL ? input.pathname : input.url);
        const path = new URL(url, 'http://localhost').pathname;

        if (path === '/api/secrets/read') {
            return new Response(JSON.stringify(secrets), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        if (path === '/api/secrets/rotate') {
            const body = JSON.parse(init.body);
            rotatedCalls.push(body);
            const list = secrets[body.key] || [];
            for (const s of list) s.active = (s.id === body.id);
            return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        if (path === '/api/backends/chat-completions/generate') {
            const body = JSON.parse(typeof init.body === 'string' ? init.body : await input.clone().text());
            const activeKey = (secrets[`api_key_${body.chat_completion_source}`] || []).find(s => s.active);
            return onGenerate({ body, activeKey });
        }
        if (path.endsWith('manifest.json')) {
            return new Response(JSON.stringify({ version: '1.0.0' }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        return new Response('Not found', { status: 404 });
    };

    const extensionSettings = {
        key_relay: {
            enabled: true,
            rotationMode: 'round-robin',
            maxRetries: 2,
            retryDelayMs: 0,
            notifications: false,
            rotateAuthErrors: true,
            rotateQuotaErrors: true,
            rotateCreditErrors: true,
            rotateProhibitedContent: true,
            rotateServerErrors: false,
        },
    };

    globalThis.location = new URL('http://localhost/');
    globalThis.window = globalThis;
    globalThis.window.fetch = mockFetch;
    globalThis.window.innerWidth = 390;
    globalThis.window.innerHeight = 844;
    globalThis.__TAURITAVERN__ = isTauri ? { abiVersion: 2 } : undefined;
    globalThis.document = {
        readyState: 'complete',
        documentElement: { style: { setProperty() {} }, classList: { add() {} } },
        body: { appendChild() {}, append() {}, contains() { return false; } },
        createElement: makeElement,
        querySelector: () => null,
        addEventListener() {},
        removeEventListener() {},
    };
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    globalThis.getComputedStyle = () => ({ color: 'rgb(30, 30, 30)' });
    globalThis.toastr = { info() {}, success() {}, warning() {}, error() {} };
    globalThis.SillyTavern = {
        i18n: { translate: (fallback) => fallback },
        getContext: () => ({
            extensionSettings,
            saveSettingsDebounced: () => {},
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            chatCompletionSettings: { chat_completion_source: 'makersuite' },
            eventTypes: {
                APP_READY: 'app_ready',
                SECRET_ROTATED: 'secret_rotated',
                SECRET_WRITTEN: 'secret_written',
                SECRET_DELETED: 'secret_deleted',
                SECRET_EDITED: 'secret_edited',
                CHATCOMPLETION_SOURCE_CHANGED: 'chatcompletion_source_changed',
            },
            eventSource: {
                on: (ev, fn) => events.set(ev, fn),
                removeListener: (ev) => events.delete(ev),
                emit: async (ev, payload) => { emitted.push([ev, payload]); },
            },
        }),
    };

    return { secrets, rotatedCalls, emitted, extensionSettings };
}

function makeSseResponse(frames) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
        start(controller) {
            for (const frame of frames) {
                const payload = typeof frame === 'string' ? frame : JSON.stringify(frame);
                controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
            }
            controller.close();
        },
    });
    return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    });
}

let moduleCounter = 0;

describe('Key Relay fetch interceptor (TauriTavern & SillyTavern end-to-end)', () => {
    beforeEach(() => {
        delete globalThis.__TAURITAVERN__;
    });

    it('recovers from TauriTavern HTTP 200 streaming [API Error] across 2 failing Gemini keys', async () => {
        const calls = [];
        const env = createMockBrowser({
            isTauri: true,
            initialSecrets: {
                api_key_makersuite: [
                    { id: 'k1', label: 'Gem 1', value: 'AIza...111', active: true },
                    { id: 'k2', label: 'Gem 2', value: 'AIza...222', active: false },
                    { id: 'k3', label: 'Gem 3', value: 'AIza...333', active: false },
                ],
            },
            onGenerate: ({ activeKey }) => {
                calls.push(activeKey.id);
                if (activeKey.id === 'k1') {
                    return makeSseResponse([
                        { candidates: [{ index: 0, content: { parts: [{ text: '[API Error]\nGoogle Gemini endpoint failed with status 429: Quota exceeded' }] } }] },
                        '[DONE]',
                    ]);
                }
                if (activeKey.id === 'k2') {
                    return makeSseResponse([
                        { candidates: [{ index: 0, content: { parts: [{ text: '[API Error]\nAPI key not valid. Please pass a valid API key.' }] } }] },
                        '[DONE]',
                    ]);
                }
                return makeSseResponse([
                    { candidates: [{ index: 0, content: { parts: [{ text: 'สวัสดีจากคีย์ 3' }] } }] },
                    '[DONE]',
                ]);
            },
        });

        const mod = await import(`../index.js?case=${++moduleCounter}`);
        await new Promise(r => setTimeout(r, 20));

        const res = await window.fetch('/api/backends/chat-completions/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_completion_source: 'makersuite',
                model: 'gemini-2.5-pro',
                stream: true,
            }),
        });

        const bodyText = await res.text();
        assert.deepEqual(calls, ['k1', 'k2', 'k3']);
        assert.equal(env.rotatedCalls.length, 2);
        assert.ok(bodyText.includes('สวัสดีจากคีย์ 3'));
        assert.ok(!bodyText.includes('[API Error]'));
        assert.equal(env.extensionSettings.key_relay.diagnostics[0].recovered, true);
        assert.equal(env.extensionSettings.key_relay.diagnostics[0].attempts.length, 3);
        mod.onDisable();
    });

    it('recovers from TauriTavern HTTP 200 non-streaming [API Error] JSON on OpenRouter', async () => {
        const calls = [];
        createMockBrowser({
            isTauri: true,
            initialSecrets: {
                api_key_openrouter: [
                    { id: 'or1', label: 'OR 1', value: 'sk-or-...1', active: true },
                    { id: 'or2', label: 'OR 2', value: 'sk-or-...2', active: false },
                ],
            },
            onGenerate: ({ activeKey }) => {
                calls.push(activeKey.id);
                if (activeKey.id === 'or1') {
                    return new Response(JSON.stringify({
                        id: 'tauritavern-error-1734000001',
                        object: 'chat.completion',
                        choices: [{
                            index: 0,
                            message: { role: 'assistant', content: '[API Error]\nOpenRouter endpoint failed with status 402: Insufficient credits' },
                            finish_reason: 'stop',
                        }],
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                return new Response(JSON.stringify({
                    id: 'chatcmpl-ok',
                    choices: [{ index: 0, message: { role: 'assistant', content: 'ตอบสำเร็จแล้ว' } }],
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            },
        });

        const mod = await import(`../index.js?case=${++moduleCounter}`);
        await new Promise(r => setTimeout(r, 20));

        const res = await window.fetch('/api/backends/chat-completions/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_completion_source: 'openrouter',
                model: 'anthropic/claude-sonnet-4',
                stream: false,
            }),
        });

        const json = await res.json();
        assert.deepEqual(calls, ['or1', 'or2']);
        assert.equal(json.choices[0].message.content, 'ตอบสำเร็จแล้ว');
        mod.onDisable();
    });

    it('also recovers from native SillyTavern HTTP 429 error on Custom provider', async () => {
        const calls = [];
        createMockBrowser({
            isTauri: false,
            initialSecrets: {
                api_key_custom: [
                    { id: 'c1', label: 'Custom 1', value: 'key...1', active: true },
                    { id: 'c2', label: 'Custom 2', value: 'key...2', active: false },
                ],
            },
            onGenerate: ({ activeKey }) => {
                calls.push(activeKey.id);
                if (activeKey.id === 'c1') {
                    return new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }), {
                        status: 429,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                return new Response(JSON.stringify({
                    choices: [{ message: { content: 'OK from c2' } }],
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            },
        });

        const mod = await import(`../index.js?case=${++moduleCounter}`);
        await new Promise(r => setTimeout(r, 20));

        const res = await window.fetch('/api/backends/chat-completions/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_completion_source: 'custom',
                model: 'my-model',
                stream: false,
            }),
        });

        const json = await res.json();
        assert.deepEqual(calls, ['c1', 'c2']);
        assert.equal(json.choices[0].message.content, 'OK from c2');
        mod.onDisable();
    });
});
