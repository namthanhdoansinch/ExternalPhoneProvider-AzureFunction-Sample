'use strict';

const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const { CompactEncrypt } = require('jose');
const { SecretClient } = require('@azure/keyvault-secrets');
const providers = require('../src/functions/providers');
const jwe = require('../src/functions/jwe');
const { OtpDelivery } = require('../src/functions/delivery');
const { CredentialTokenService, credentialTokenService } = require('../src/functions/credentials');

const engage = providers.selectProvider('sinch-engage');
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ENDPOINT = engage.regionMarkerEndpoint;
const AU_URL = 'https://au.app.api.sinch.com/v1/messages';
const API_KEY = 'PRIVATE-ENGAGE-KEY';
const API_SECRET = 'PRIVATE-ENGAGE-SECRET';

let handler;
const originalLoad = Module._load;
const registration = mock.method(Module, '_load', function (name, ...args) {
    if (name === './providers') return { selectProvider: (...a) => providers.selectProvider(...a) };
    if (name === './jwe') return { decryptDeliveryContext: (...a) => jwe.decryptDeliveryContext(...a) };
    if (name === '@azure/functions') {
        return { app: { hook: { appTerminate() {} }, http: (_n, options) => { handler = options.handler; } } };
    }
    return originalLoad.call(this, name, ...args);
});
try {
    require('../src/functions/SendOtp');
} finally {
    registration.mock.restore();
}

const envKeys = [
    'SINCH_ENGAGE_REGION', 'SINCH_ENGAGE_SOURCE_NUMBER', 'EPP_PROVIDER_NAME', 'EPP_PROVIDER_SMS_ENDPOINT', 'EPP_PROVIDER_VOICE_ENDPOINT',
    'EPP_PROVIDER_AUTH_MODE', 'EPP_PROVIDER_TIMEOUT_MS', 'EPP_DECRYPTION_KEY_PEM', 'KEY_VAULT_URL',
];
const baseDelivery = {
    nonce: 'PRIVATE-NONCE',
    phoneNumber: '+15551234567',
    message: 'PRIVATE-MESSAGE use 007391 to sign in.',
    otp: '007391',
    locale: 'en-US',
};
const acceptedBody = { messages: [{ message_id: 'a1b2c3d4-0000-4000-8000-000000000001', status: 'queued' }] };
let savedEnv;
let service;
let fetchMock;
let getSecret;
let records;

const reply = (status, body, text) => async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => text ?? JSON.stringify(body),
});

beforeEach(() => {
    savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    Object.assign(process.env, {
        EPP_DECRYPTION_KEY_PEM: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        KEY_VAULT_URL: 'https://unit-test.vault.azure.net',
        EPP_PROVIDER_NAME: 'sinch-engage',
        SINCH_ENGAGE_REGION: 'au',
        EPP_PROVIDER_AUTH_MODE: 'apiKey',
        EPP_PROVIDER_SMS_ENDPOINT: ENDPOINT,
        EPP_PROVIDER_VOICE_ENDPOINT: ENDPOINT,
    });
    delete process.env.EPP_PROVIDER_TIMEOUT_MS;
    service = new CredentialTokenService();
    mock.method(credentialTokenService, 'getCredentials', (...args) => service.getCredentials(...args));
    getSecret = mock.method(SecretClient.prototype, 'getSecret', async (name) => ({
        value: name === 'sinch-engage-api-key' ? API_KEY : API_SECRET,
    }));
    fetchMock = mock.method(global, 'fetch', reply(202, acceptedBody));
});

afterEach(() => {
    service.close();
    mock.restoreAll();
    for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

async function envelope(overrides = {}, delivery = baseDelivery) {
    const encryptedDeliveryContext = await new CompactEncrypt(Buffer.from(JSON.stringify(delivery)))
        .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: 'PRIVATE-KID' })
        .encrypt(publicKey);
    return {
        type: 'microsoft.mfa.otpDeliver.v1', channel: 1, mode: 1, ttlSeconds: 60,
        correlationId: 'correlation-id', encryptedDeliveryContext, ...overrides,
    };
}

async function invoke(body) {
    records = [];
    const capture = (value) => records.push(JSON.parse(value));
    const result = await handler({
        headers: { get: () => null },
        text: async () => JSON.stringify(body),
    }, { invocationId: 'invocation-id', log: capture, warn: capture, error: capture });
    // Logs carry none of the sensitive values; the response carries only the nonce Entra expects back.
    const logs = JSON.stringify(records);
    const credentialB64 = Buffer.from(`${API_KEY}:${API_SECRET}`).toString('base64');
    assert.doesNotMatch(logs, /PRIVATE|007391|15551234567/);
    assert.ok(!logs.includes(credentialB64));
    const response = JSON.stringify(result);
    assert.doesNotMatch(response, /PRIVATE-(?!NONCE)|007391|15551234567/);
    assert.ok(!response.includes(credentialB64));
    if (result.status !== 200) assert.equal(result.jsonBody.nonce, undefined);
    return result;
}

function sent() {
    assert.equal(fetchMock.mock.callCount(), 1);
    const [url, init] = fetchMock.mock.calls[0].arguments;
    return { url, init, body: JSON.parse(init.body) };
}

test('selection: sinch-engage is registered, uses apiKey and the two documented secret names', () => {
    assert.equal(engage.name, 'sinch-engage');
    assert.equal(engage.authenticationMode, 'apiKey');
    assert.deepEqual({ ...engage.credentialSpec }, {
        mode: 'apiKey',
        identityKeyVaultSecretName: 'sinch-engage-api-key',
        keyVaultSecretName: 'sinch-engage-api-secret',
    });
    assert.equal(providers.selectProvider(' Sinch-Engage '), engage);
});

for (const channel of ['sms', 'voice']) {
    test(`${channel}: delivers the exact OTP (leading zeros kept) with Basic auth, one attempt`, async () => {
        const result = await invoke(await envelope({ channel }));
        assert.equal(result.status, 200);
        assert.deepEqual(result.jsonBody, {
            nonce: 'PRIVATE-NONCE', correlationId: 'correlation-id', providerStatus: 'accepted',
        });
        const { url, init, body } = sent();
        assert.equal(url, AU_URL);
        assert.equal(init.method, 'POST');
        assert.equal(init.redirect, 'manual');
        assert.equal(init.headers.Authorization,
            `Basic ${Buffer.from(`${API_KEY}:${API_SECRET}`).toString('base64')}`);
        assert.equal(init.headers['X-Interface-Platform'], 'microsoft-byot');
        assert.equal(init.headers['X-Interface-Via'], 'microsoft-byot');
        assert.equal(init.headers['X-Interface-Trace-Id'], 'correlation-id');
        assert.equal(body.messages.length, 1);
        const [message] = body.messages;
        assert.equal(message.destination_number, '+15551234567');
        assert.deepEqual(message.metadata, { source: 'microsoft-byot', correlation_id: 'correlation-id' });
        assert.deepEqual(getSecret.mock.calls.map((c) => c.arguments[0]).sort(),
            ['sinch-engage-api-key', 'sinch-engage-api-secret']);
        if (channel === 'sms') {
            assert.equal(message.format, 'SMS');
            assert.equal(message.content, baseDelivery.message);
            assert.ok(message.content.includes('007391'));
        } else {
            assert.equal(message.format, 'TTS');
            // Voice reads digits one by one, repeated, with the leading zeros intact.
            const spoken = baseDelivery.message.replace('007391', '0, 0, 7, 3, 9, 1');
            assert.equal(message.content, `${spoken} ${spoken}`);
        }
        assert.deepEqual(Object.keys(message).sort(),
            ['content', 'destination_number', 'format', 'metadata']);
    });
}

test('evaluation returns without reading credentials or calling the provider', async () => {
    const result = await invoke(await envelope({ mode: 2 }));
    assert.equal(result.status, 200);
    assert.equal(result.jsonBody.providerStatus, 'accepted');
    assert.equal(getSecret.mock.callCount(), 0);
    assert.equal(fetchMock.mock.callCount(), 0);
});

for (const status of ['queued', ' Queued ']) {
    test(`accepted status ${JSON.stringify(status)} maps to 200`, async () => {
        fetchMock.mock.mockImplementation(reply(202, { messages: [{ message_id: 'id-1', status }] }));
        assert.equal((await invoke(await envelope())).status, 200);
    });
}

for (const [name, status, body] of [
    ['rejected message status', 202, { messages: [{ message_id: 'id-1', status: 'rejected' }] }],
    ['failed message status', 202, { messages: [{ message_id: 'id-1', status: 'failed' }] }],
    ['a later-lifecycle status at submission', 202, { messages: [{ message_id: 'id-1', status: 'delivered' }] }],
    ['unknown message status', 202, { messages: [{ message_id: 'id-1', status: 'mystery' }] }],
    ['accepted status without a message id', 202, { messages: [{ status: 'queued' }] }],
    ['empty message id', 202, { messages: [{ message_id: '', status: 'queued' }] }],
    ['numeric status', 202, { messages: [{ message_id: 'id-1', status: 1 }] }],
    ['empty messages array', 202, { messages: [] }],
    ['two messages for one request', 202, { messages: [
        { message_id: 'a', status: 'queued' }, { message_id: 'b', status: 'queued' }] }],
    ['messages not an array', 202, { messages: { status: 'queued', message_id: 'a' } }],
    ['array root', 202, [{ message_id: 'a', status: 'queued' }]],
    ['null root', 202, null],
    ['empty object', 202, {}],
]) {
    test(`${name} is a failure (502), never an acceptance`, async () => {
        fetchMock.mock.mockImplementation(reply(status, body));
        const result = await invoke(await envelope());
        assert.equal(result.status, 502);
        assert.equal(result.jsonBody.error, 'provider_delivery_failed');
        assert.equal(result.jsonBody.nonce, undefined);
    });
}

test('accepted-looking body on a non-2xx status is still a failure', async () => {
    fetchMock.mock.mockImplementation(reply(500, acceptedBody));
    assert.equal((await invoke(await envelope())).status, 502);
});

test('malformed JSON from a 2xx response is a 502', async () => {
    fetchMock.mock.mockImplementation(reply(202, null, '<html>PRIVATE</html>'));
    assert.equal((await invoke(await envelope())).status, 502);
    assert.equal(records.find((r) => r.eventName === 'provider_response_invalid_json')?.eventName,
        'provider_response_invalid_json');
});

for (const [http, expected] of [
    [400, 400], [401, 400], [402, 400], [403, 400], [404, 400], [422, 400], [429, 429],
    [500, 502], [502, 502], [503, 502],
]) {
    test(`provider HTTP ${http} maps to ${expected}`, async () => {
        fetchMock.mock.mockImplementation(reply(http, { message: 'PRIVATE provider detail', details: ['PRIVATE'] }));
        const result = await invoke(await envelope());
        assert.equal(result.status, expected);
        assert.equal(result.jsonBody.error, 'provider_delivery_failed');
        assert.equal(result.jsonBody.nonce, undefined);
    });
}

test('Engage defines no synchronous policy block, so nothing maps to 422', async () => {
    for (const body of [
        { messages: [{ message_id: 'id-1', status: 'blocked' }] },
        { messages: [{ message_id: 'id-1', status: 'held' }] },
    ]) {
        fetchMock.mock.mockImplementation(reply(202, body));
        const result = await invoke(await envelope());
        assert.notEqual(result.status, 422);
        assert.equal(result.status, 502);
    }
});

test('network failure is a 502 and a timeout is a 504', async () => {
    fetchMock.mock.mockImplementation(async () => { throw new Error('connect ECONNREFUSED PRIVATE'); });
    assert.equal((await invoke(await envelope())).status, 502);

    process.env.EPP_PROVIDER_TIMEOUT_MS = '20';
    fetchMock.mock.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    assert.equal((await invoke(await envelope())).status, 504);
});

for (const [name, impl] of [
    ['a Key Vault error', async () => { throw new Error('PRIVATE vault failure'); }],
    ['an empty secret', async () => ({ value: '  ' })],
    ['a disabled secret', async () => ({ value: 'x', properties: { enabled: false } })],
    ['an expired secret', async () => ({ value: 'x', properties: { expiresOn: new Date(Date.now() - 1000) } })],
    ['a missing value', async () => ({})],
]) {
    test(`${name} fails closed with 502 and no provider call`, async () => {
        getSecret.mock.mockImplementation(impl);
        const result = await invoke(await envelope());
        assert.equal(result.status, 502);
        assert.equal(fetchMock.mock.callCount(), 0);
    });
}

test('only one of the two secrets missing fails closed', async () => {
    getSecret.mock.mockImplementation(async (name) => (name === 'sinch-engage-api-key' ? { value: API_KEY } : { value: '' }));
    assert.equal((await invoke(await envelope())).status, 502);
    assert.equal(fetchMock.mock.callCount(), 0);
});

test('configuration: wrong auth mode or a non-HTTPS endpoint is refused before any secret read', async () => {
    process.env.EPP_PROVIDER_AUTH_MODE = 'oauth';
    assert.equal((await invoke(await envelope())).status, 502);
    process.env.EPP_PROVIDER_AUTH_MODE = 'apiKey';
    process.env.EPP_PROVIDER_SMS_ENDPOINT = 'http://engage.example/v1/messages';
    assert.equal((await invoke(await envelope())).status, 502);
    delete process.env.EPP_PROVIDER_SMS_ENDPOINT;
    assert.equal((await invoke(await envelope())).status, 502);
    assert.equal(getSecret.mock.callCount(), 0);
    assert.equal(fetchMock.mock.callCount(), 0);
});

for (const [region, host] of [['us', 'us.app.api.sinch.com'], ['eu', 'eu.app.api.sinch.com'], ['au', 'au.app.api.sinch.com']]) {
    for (const channel of ['sms', 'voice']) {
        test(`region ${region} (${channel}) sends to ${host} and nothing else about the request changes`, async () => {
            process.env.SINCH_ENGAGE_REGION = region;
            assert.equal((await invoke(await envelope({ channel }))).status, 200);
            const { url, body } = sent();
            assert.equal(url, `https://${host}/v1/messages`);
            assert.equal(body.messages[0].format, channel === 'sms' ? 'SMS' : 'TTS');
            assert.equal(body.messages[0].destination_number, '+15551234567');
        });
    }
}

for (const [name, region] of [
    ['missing', undefined], ['empty', ''], ['unknown', 'xx'], ['uppercase', 'AU'], ['mixed case', 'Eu'],
    ['padded', ' au'], ['a host name', 'au.app.api.sinch.com'], ['an inherited property name', 'constructor'],
    ['a prototype key', '__proto__'], ['a list', 'us,eu'],
]) {
    test(`${name} region fails closed (502) and Engage is never called`, async () => {
        if (region === undefined) delete process.env.SINCH_ENGAGE_REGION;
        else process.env.SINCH_ENGAGE_REGION = region;
        const result = await invoke(await envelope());
        assert.equal(result.status, 502);
        assert.equal(result.jsonBody.error, 'provider_delivery_failed');
        assert.equal(fetchMock.mock.callCount(), 0);
        assert.equal(records.find((r) => r.eventName === 'request_failed')?.failureReason, 'request_build_failed');
    });
}

test('a configured endpoint that disagrees with the region fails closed; the region URL itself is accepted', async () => {
    process.env.SINCH_ENGAGE_REGION = 'eu';
    for (const endpoint of [
        'https://us.app.api.sinch.com/v1/messages', AU_URL, 'https://evil.example/v1/messages',
        'https://eu.app.api.sinch.com/v1/messages/extra', 'https://eu.app.api.sinch.com/v1/messages?x=1',
        'https://eu.app.api.sinch.com:444/v1/messages',
    ]) {
        process.env.EPP_PROVIDER_SMS_ENDPOINT = endpoint;
        const result = await invoke(await envelope());
        assert.equal(result.status, 502, endpoint);
    }
    assert.equal(fetchMock.mock.callCount(), 0);
    process.env.EPP_PROVIDER_SMS_ENDPOINT = 'https://eu.app.api.sinch.com/v1/messages';
    assert.equal((await invoke(await envelope())).status, 200);
    assert.equal(sent().url, 'https://eu.app.api.sinch.com/v1/messages');
});

for (const channel of ['sms', 'voice']) {
    test(`sender number set (${channel}): sent as source_number with type INTERNATIONAL`, async () => {
        process.env.SINCH_ENGAGE_SOURCE_NUMBER = '+61400000000';
        assert.equal((await invoke(await envelope({ channel }))).status, 200);
        const [message] = sent().body.messages;
        assert.equal(message.source_number, '+61400000000');
        assert.equal(message.source_number_type, 'INTERNATIONAL');
    });
    for (const [name, value] of [['unset', undefined], ['empty', '']]) {
        test(`sender number ${name} (${channel}): neither source field is sent`, async () => {
            if (value === undefined) delete process.env.SINCH_ENGAGE_SOURCE_NUMBER;
            else process.env.SINCH_ENGAGE_SOURCE_NUMBER = value;
            assert.equal((await invoke(await envelope({ channel }))).status, 200);
            const [message] = sent().body.messages;
            assert.ok(!('source_number' in message) && !('source_number_type' in message));
        });
    }
}

test('an invalid sender number fails closed (502) and Engage is never called', async () => {
    for (const value of ['61400000000', '+0400000000', '+61 400 000 000', 'abc', ' +61400000000', '+61400000000\n', '+1234567890123456', '+']) {
        process.env.SINCH_ENGAGE_SOURCE_NUMBER = value;
        assert.equal((await invoke(await envelope())).status, 502, JSON.stringify(value));
    }
    assert.equal(fetchMock.mock.callCount(), 0);
});

test('the host allow-list is exactly the three official regional hosts', () => {
    assert.deepEqual({ ...engage.regionHosts }, {
        us: 'us.app.api.sinch.com', eu: 'eu.app.api.sinch.com', au: 'au.app.api.sinch.com',
    });
    assert.ok(Object.isFrozen(engage.regionHosts));
});

test('request build rejects bad recipients, empty or oversized messages and unusable credentials', () => {
    const make = (fields, credential = { mode: 'apiKey', identity: API_KEY, secret: API_SECRET }, channel = 'sms') => engage.createRequest({
        channel,
        endpoint: ENDPOINT,
        delivery: new OtpDelivery({
            phoneNumber: '+15551234567', message: 'code 000123', otp: '000123', channel,
            messageId: 'm', correlationId: 'c', ...fields,
        }),
        credential,
        env: { SINCH_ENGAGE_REGION: 'au' },
    });
    assert.doesNotThrow(() => make({}));
    for (const phoneNumber of ['15551234567', '+0123', '+1', 'abc', '+1555123456789012', '']) {
        assert.throws(() => make({ phoneNumber }), /invalid recipient/);
    }
    assert.throws(() => make({ message: '   ' }), /missing message/);
    assert.throws(() => make({ message: 'x'.repeat(5001) }), /too long/);
    assert.throws(() => make({}, { mode: 'apiKey', identity: '', secret: 's' }), /invalid credential/);
    assert.throws(() => make({}, { mode: 'apiKey', identity: 'a:b', secret: 's' }), /invalid credential/);
    assert.throws(() => make({}, { mode: 'apiKey', identity: 'a', secret: '' }), /invalid credential/);
    assert.throws(() => make({}, undefined, 'whatsapp'), /unsupported channel/);
    const padded = make({}, { mode: 'apiKey', identity: ` ${API_KEY}\n`, secret: `${API_SECRET} \n` });
    assert.equal(padded.headers.Authorization, `Basic ${Buffer.from(`${API_KEY}:${API_SECRET}`).toString('base64')}`);
    // Voice repeats the message and spaces the digits, so the limit applies to the longer paced text.
    assert.throws(() => make({ message: `${'x'.repeat(2500)} 000123` }, undefined, 'voice'), /too long/);
});

test('interpretResponse never exposes raw provider text', () => {
    const result = engage.interpretResponse({
        json: { messages: [{ message_id: 'id-1', status: 'queued', content: 'PRIVATE' }], message: 'PRIVATE' },
        providerHttpStatus: 202, ok: true, validJson: true, elapsedMs: 1,
    });
    assert.equal(result.httpStatus, 200);
    assert.equal(result.providerStatusDescription, null);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});
