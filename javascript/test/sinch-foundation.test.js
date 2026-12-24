'use strict';

const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const { CompactEncrypt } = require('jose');
const { SecretClient } = require('@azure/keyvault-secrets');

const sinch = require('../src/functions/providers/sinch');
const { OUTCOME } = require('../src/functions/providerResult');
const jwe = require('../src/functions/jwe');
const { CredentialTokenService, credentialTokenService } = require('../src/functions/credentials');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ALLOWED_HOSTS = Object.freeze({
    us: 'us.sinch.example',
    eu: 'eu.sinch.example',
    au: 'au.sinch.example',
});
const MARKER_ENDPOINT = 'https://developers.app.sinch.com/docs/api/messages/send-messages';
const SECRET_KEY = 'PRIVATE-SINCH-KEY-98765';
const SECRET_VALUE = 'PRIVATE-SINCH-SECRET-43210';

// Synthetic Sinch provider built solely on the shared foundation so SendOtp tests
// verify the shared contract end to end without coupling to a specific adapter.
const syntheticProvider = Object.freeze({
    name: 'sinch-synthetic',
    authenticationMode: 'apiKey',
    credentialSpec: Object.freeze({
        mode: 'apiKey',
        identityKeyVaultSecretName: 'sinch-test-key',
        keyVaultSecretName: 'sinch-test-secret',
    }),
    createRequest({ channel, endpoint, delivery, credential, env }) {
        sinch.assertSmsOnlyChannel(channel);
        const to = sinch.assertValidRecipient(delivery.phoneNumber);
        const bodyText = sinch.assertValidMessage(delivery.message, 5000);
        const authHeader = sinch.buildBasicAuthHeader(credential);
        const url = sinch.resolveAllowlistedRegionUrl({
            env,
            envVar: 'SINCH_TEST_REGION',
            allowedHosts: ALLOWED_HOSTS,
            path: '/v1/messages',
            endpoint,
            allowedMarkers: [MARKER_ENDPOINT],
        });
        const correlationId = sinch.resolveCorrelationId(delivery);
        const from = sinch.assertOptionalE164(env?.SINCH_TEST_SOURCE_NUMBER, 'sender number');
        return {
            url,
            method: 'POST',
            headers: {
                Authorization: authHeader,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify({ to, bodyText, from, correlationId }),
        };
    },
    interpretResponse(response) {
        return sinch.mapSinchResponse({
            response,
            acceptedStatuses: new Set(['queued', 'accepted']),
            rejectedStatuses: new Set(['failed', 'rejected', 'blocked']),
            extractMessage: (json) => ({
                status: json?.status ?? null,
                messageId: json?.id ?? null,
            }),
        });
    },
});

let handler;
const originalLoad = Module._load;
const registration = mock.method(Module, '_load', function (name, ...args) {
    if (name === './providers') {
        return {
            selectProvider: (providerName) => (providerName === 'sinch-synthetic' ? syntheticProvider : null),
        };
    }
    if (name === './jwe') {
        return { decryptDeliveryContext: (...a) => jwe.decryptDeliveryContext(...a) };
    }
    if (name === '@azure/functions') {
        return {
            app: {
                hook: { appTerminate() {} },
                http: (_n, options) => { handler = options.handler; },
            },
        };
    }
    return originalLoad.call(this, name, ...args);
});
try {
    // Load a fresh SendOtp instance wired to our synthetic shared-foundation provider.
    delete require.cache[require.resolve('../src/functions/SendOtp')];
    require('../src/functions/SendOtp');
} finally {
    registration.mock.restore();
    delete require.cache[require.resolve('../src/functions/SendOtp')];
}

const envKeys = [
    'SINCH_TEST_REGION', 'SINCH_TEST_SOURCE_NUMBER', 'EPP_PROVIDER_NAME',
    'EPP_PROVIDER_SMS_ENDPOINT', 'EPP_PROVIDER_VOICE_ENDPOINT', 'EPP_PROVIDER_AUTH_MODE',
    'EPP_PROVIDER_TIMEOUT_MS', 'EPP_DECRYPTION_KEY_PEM', 'KEY_VAULT_URL',
];
const baseDelivery = {
    nonce: 'PRIVATE-NONCE-1122',
    phoneNumber: '+61491570156',
    message: 'PRIVATE-MSG Your verification code is 004812.',
    otp: '004812',
    locale: 'en-AU',
};

let savedEnv;
let service;
let fetchMock;
let records;

const reply = (status, body, text) => async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => text ?? JSON.stringify(body),
});

beforeEach(() => {
    savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    Object.assign(process.env, {
        EPP_DECRYPTION_KEY_PEM: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        KEY_VAULT_URL: 'https://unit-test.vault.azure.net',
        EPP_PROVIDER_NAME: 'sinch-synthetic',
        EPP_PROVIDER_AUTH_MODE: 'apiKey',
        EPP_PROVIDER_SMS_ENDPOINT: MARKER_ENDPOINT,
        EPP_PROVIDER_VOICE_ENDPOINT: MARKER_ENDPOINT,
        EPP_PROVIDER_TIMEOUT_MS: String(sinch.SINCH_TIMEOUT_MS),
        SINCH_TEST_REGION: 'au',
    });
    delete process.env.SINCH_TEST_SOURCE_NUMBER;

    service = new CredentialTokenService();
    mock.method(credentialTokenService, 'getCredentials', (...args) => service.getCredentials(...args));
    mock.method(SecretClient.prototype, 'getSecret', async (name) => ({
        value: name === 'sinch-test-key' ? SECRET_KEY : SECRET_VALUE,
    }));
    fetchMock = mock.method(global, 'fetch', reply(202, { id: 'msg-001', status: 'queued' }));
});

afterEach(() => {
    service.close();
    mock.restoreAll();
    for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

async function makeEnvelope(overrides = {}, delivery = baseDelivery) {
    const encryptedDeliveryContext = await new CompactEncrypt(Buffer.from(JSON.stringify(delivery)))
        .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: 'PRIVATE-KID' })
        .encrypt(publicKey);
    return {
        type: 'microsoft.mfa.otpDeliver.v1',
        channel: 1,
        mode: 1,
        ttlSeconds: 60,
        correlationId: 'corr-abc-123',
        encryptedDeliveryContext,
        ...overrides,
    };
}

async function invokeHandler(body) {
    records = [];
    const capture = (value) => records.push(JSON.parse(value));
    const result = await handler({
        headers: { get: () => null },
        text: async () => JSON.stringify(body),
    }, { invocationId: 'inv-001', log: capture, warn: capture, error: capture });

    const logs = JSON.stringify(records);
    const basicB64 = Buffer.from(`${SECRET_KEY}:${SECRET_VALUE}`).toString('base64');
    assert.doesNotMatch(logs, /PRIVATE|004812|61491570156/);
    assert.ok(!logs.includes(basicB64), 'Base64 Basic credential must never appear in logs');

    const responseText = JSON.stringify(result);
    assert.doesNotMatch(responseText, /PRIVATE-(?!NONCE)|004812|61491570156/);
    assert.ok(!responseText.includes(basicB64), 'Base64 Basic credential must never appear in responses');
    return result;
}

test('constants define a 2000 ms outbound timeout within Entra limits', () => {
    assert.equal(sinch.SINCH_TIMEOUT_MS, 2000);
    assert.ok(sinch.SINCH_TIMEOUT_MS <= 2500);
    assert.equal(sinch.ORIGIN_TAG, 'microsoft-byot');
});

test('buildAttributionHeaders and buildOriginMetadata tag requests with microsoft-byot', () => {
    assert.deepEqual(sinch.buildAttributionHeaders('corr-123'), {
        'X-Interface-Platform': 'microsoft-byot',
        'X-Interface-Via': 'microsoft-byot',
        'X-Interface-Trace-Id': 'corr-123',
    });
    assert.deepEqual(sinch.buildAttributionHeaders(null), {
        'X-Interface-Platform': 'microsoft-byot',
        'X-Interface-Via': 'microsoft-byot',
    });
    assert.equal(sinch.buildAttributionHeaders('x'.repeat(150))['X-Interface-Trace-Id'].length, 100);
    assert.deepEqual(sinch.buildOriginMetadata('corr-123'), {
        source: 'microsoft-byot',
        correlation_id: 'corr-123',
    });
    assert.deepEqual(sinch.buildOriginMetadata(null), { source: 'microsoft-byot' });
});

test('buildBasicAuthHeader trims pasted secrets and rejects unusable credentials without leaking values', () => {
    const header = sinch.buildBasicAuthHeader({
        identity: `  ${SECRET_KEY}\n`,
        secret: `\r\n${SECRET_VALUE}  `,
    });
    assert.equal(
        header,
        `Basic ${Buffer.from(`${SECRET_KEY}:${SECRET_VALUE}`, 'utf8').toString('base64')}`,
    );

    for (const bad of [
        null,
        {},
        { identity: '', secret: SECRET_VALUE },
        { identity: '   ', secret: SECRET_VALUE },
        { identity: `${SECRET_KEY}:extra`, secret: SECRET_VALUE },
        { identity: SECRET_KEY, secret: '' },
        { identity: SECRET_KEY, secret: '   ' },
    ]) {
        assert.throws(() => sinch.buildBasicAuthHeader(bad), (err) => {
            assert.equal(err.message, 'invalid credential');
            assert.ok(!err.message.includes(SECRET_KEY));
            assert.ok(!err.message.includes(SECRET_VALUE));
            return true;
        });
    }
});

test('assertSmsOnlyChannel accepts sms and rejects voice or unknown channels', () => {
    assert.doesNotThrow(() => sinch.assertSmsOnlyChannel('sms'));
    for (const bad of ['voice', 'SMS', '', null, undefined, 'whatsapp']) {
        assert.throws(() => sinch.assertSmsOnlyChannel(bad), /unsupported channel/);
    }
});

test('resolveAllowlistedRegionUrl allows only allowlisted regions and safe paths', () => {
    for (const [region, host] of Object.entries(ALLOWED_HOSTS)) {
        const url = sinch.resolveAllowlistedRegionUrl({
            env: { SINCH_TEST_REGION: region },
            envVar: 'SINCH_TEST_REGION',
            allowedHosts: ALLOWED_HOSTS,
            path: '/v1/messages',
            endpoint: MARKER_ENDPOINT,
            allowedMarkers: [MARKER_ENDPOINT],
        });
        assert.equal(url, `https://${host}/v1/messages`);
    }

    for (const badRegion of [undefined, '', 'AU', 'br', 'evil.example', '__proto__', 'constructor']) {
        assert.throws(() => sinch.resolveAllowlistedRegionUrl({
            env: badRegion === undefined ? {} : { SINCH_TEST_REGION: badRegion },
            envVar: 'SINCH_TEST_REGION',
            allowedHosts: ALLOWED_HOSTS,
            path: '/v1/messages',
            endpoint: MARKER_ENDPOINT,
            allowedMarkers: [MARKER_ENDPOINT],
        }), /invalid or missing region/);
    }

    assert.throws(() => sinch.resolveAllowlistedRegionUrl({
        env: { SINCH_TEST_REGION: 'au' },
        envVar: 'SINCH_TEST_REGION',
        allowedHosts: ALLOWED_HOSTS,
        path: '/v1/messages',
        endpoint: 'https://evil.example/v1/messages',
        allowedMarkers: [MARKER_ENDPOINT],
    }), /endpoint disagrees with region/);

    for (const badPath of ['v1/messages', '/v1/../secret', '/v1/messages?x=1', '/v1/messages#frag', '/v1/messages\n']) {
        assert.throws(() => sinch.resolveAllowlistedRegionUrl({
            env: { SINCH_TEST_REGION: 'au' },
            envVar: 'SINCH_TEST_REGION',
            allowedHosts: ALLOWED_HOSTS,
            path: badPath,
            endpoint: MARKER_ENDPOINT,
            allowedMarkers: [MARKER_ENDPOINT],
        }), /invalid request path/);
    }
});

test('assertSafePathIdentifier validates project/app identifiers and blocks traversal', () => {
    assert.equal(sinch.assertSafePathIdentifier('proj_01HBZ-abc', 'projectId'), 'proj_01HBZ-abc');
    for (const bad of ['', '../x', 'a/b', 'a?b', 'a#b', ' id', 'a'.repeat(129), null]) {
        assert.throws(() => sinch.assertSafePathIdentifier(bad, 'projectId'), /invalid projectId/);
    }
});

test('mapSinchResponse maps all outcomes and never returns Block (422)', () => {
    const extract = (json) => ({ status: json?.status ?? null, messageId: json?.id ?? null });
    const accepted = new Set(['queued']);
    const rejected = new Set(['failed', 'rejected', 'blocked']);

    const ok = sinch.mapSinchResponse({
        response: { ok: true, providerHttpStatus: 202, validJson: true, json: { id: 'm-1', status: 'queued' } },
        acceptedStatuses: accepted,
        rejectedStatuses: rejected,
        extractMessage: extract,
    });
    assert.equal(ok.outcome, OUTCOME.CONTINUE);
    assert.equal(ok.httpStatus, 200);
    assert.equal(ok.providerMessageId, 'm-1');

    // Even a provider status literally called "blocked" or HTTP 422 must map to FAIL (never OUTCOME.BLOCK).
    for (const [status, json, validJson, expectedHttp] of [
        [202, { id: 'm-2', status: 'blocked' }, true, 502],
        [422, { id: 'm-3', status: 'blocked' }, true, 400],
        [429, { error: 'rate_limited' }, true, 429],
        [401, { error: 'unauthorized' }, true, 400],
        [403, { error: 'forbidden' }, true, 400],
        [400, { error: 'bad_request' }, true, 400],
        [500, { error: 'internal' }, true, 502],
        [503, { error: 'unavailable' }, true, 502],
        [202, { status: 'queued' }, true, 502], // missing message_id
        [202, { id: 'm-4', status: 'unknown_state' }, true, 502],
        [202, null, false, 502], // invalid JSON
    ]) {
        const result = sinch.mapSinchResponse({
            response: { ok: status >= 200 && status < 300, providerHttpStatus: status, validJson, json },
            acceptedStatuses: accepted,
            rejectedStatuses: rejected,
            extractMessage: extract,
        });
        assert.notEqual(result.outcome, OUTCOME.BLOCK);
        assert.notEqual(result.httpStatus, 422);
        assert.equal(result.outcome, OUTCOME.FAIL);
        assert.equal(result.httpStatus, expectedHttp);
    }
});

test('SendOtp rejects voice requests with zero outbound HTTP calls', async () => {
    const result = await invokeHandler(await makeEnvelope({ channel: 2 }));
    assert.equal(result.status, 502);
    assert.equal(fetchMock.mock.callCount(), 0);
});

test('SendOtp rejects unapproved regions with zero outbound HTTP calls', async () => {
    process.env.SINCH_TEST_REGION = 'evil.example';
    const result = await invokeHandler(await makeEnvelope({ channel: 1 }));
    assert.equal(result.status, 502);
    assert.equal(fetchMock.mock.callCount(), 0);
});

test('SendOtp handles evaluation without reading secrets or making outbound calls', async () => {
    const result = await invokeHandler(await makeEnvelope({ mode: 2 }));
    assert.equal(result.status, 200);
    assert.equal(result.jsonBody.nonce, baseDelivery.nonce);
    assert.equal(fetchMock.mock.callCount(), 0);
});

test('SendOtp maps 202 accepted, 429 throttled, 401 bad key, 500 server error, network error, and 2s timeout cleanly', async () => {
    const ok = await invokeHandler(await makeEnvelope());
    assert.equal(ok.status, 200);
    assert.equal(ok.jsonBody.nonce, baseDelivery.nonce);
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.equal(fetchMock.mock.calls[0].arguments[0], 'https://au.sinch.example/v1/messages');

    fetchMock.mock.mockImplementation(reply(429, { error: 'PRIVATE-429' }));
    assert.equal((await invokeHandler(await makeEnvelope())).status, 429);

    fetchMock.mock.mockImplementation(reply(401, { error: 'PRIVATE-401' }));
    assert.equal((await invokeHandler(await makeEnvelope())).status, 400);

    fetchMock.mock.mockImplementation(reply(422, { status: 'blocked', error: 'PRIVATE-422' }));
    assert.equal((await invokeHandler(await makeEnvelope())).status, 400);

    fetchMock.mock.mockImplementation(reply(503, { error: 'PRIVATE-503' }));
    assert.equal((await invokeHandler(await makeEnvelope())).status, 502);

    fetchMock.mock.mockImplementation(reply(202, null, 'not-json PRIVATE-RAW'));
    assert.equal((await invokeHandler(await makeEnvelope())).status, 502);

    fetchMock.mock.mockImplementation(async () => { throw new Error('ECONNRESET PRIVATE-NET'); });
    assert.equal((await invokeHandler(await makeEnvelope())).status, 502);

    process.env.EPP_PROVIDER_TIMEOUT_MS = '25';
    fetchMock.mock.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    assert.equal((await invokeHandler(await makeEnvelope())).status, 504);
});
