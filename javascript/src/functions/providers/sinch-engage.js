'use strict';

const { buildVoiceMessage } = require('../voiceMessage');
const {
    buildAttributionHeaders,
    buildOriginMetadata,
    buildBasicAuthHeader,
    assertValidRecipient,
    assertValidMessage,
    assertOptionalE164,
    resolveCorrelationId,
    resolveAllowlistedRegionUrl,
    mapSinchResponse,
} = require('./sinch');

// Sinch Engage Messages API: POST /v1/messages, HTTP Basic (API key : API secret).
// https://developers.app.sinch.com/ ("Send messages"). A new message is always `queued`.
const ACCEPTED_STATUSES = new Set(['queued']);
const REJECTED_STATUSES = new Set(['failed', 'rejected', 'expired', 'cancelled']);
const MAX_CONTENT_LENGTH = 5000;

// The region is chosen per deployment (SINCH_ENGAGE_REGION, asked for at setup, no default) and the
// URL is built from this fixed allow-list: data is never sent to a host that is not listed here.
// https://developers.app.sinch.com/ : "us.app.api.sinch.com", "eu.app.api.sinch.com", "au.app.api.sinch.com".
const ENGAGE_HOSTS = Object.freeze({
    us: 'us.app.api.sinch.com',
    eu: 'eu.app.api.sinch.com',
    au: 'au.app.api.sinch.com',
});
const REGION_SETTING = 'SINCH_ENGAGE_REGION';
// Optional sender (E.164, registered to the Engage account). Unset or empty: Engage uses the account's default number.
const SOURCE_NUMBER_SETTING = 'SINCH_ENGAGE_SOURCE_NUMBER';
// Setup needs a public HTTPS URL in each profile route and cannot derive it from the region input.
// This marker (the public API reference page, never called) means "use SINCH_ENGAGE_REGION".
const REGION_MARKER_ENDPOINT = 'https://developers.app.sinch.com/docs/api/messages/send-messages';

function extractEngageMessage(json) {
    const root = json && typeof json === 'object' && !Array.isArray(json) ? json : {};
    const entry = Array.isArray(root.messages)
        && root.messages.length === 1
        && root.messages[0]
        && typeof root.messages[0] === 'object'
        && !Array.isArray(root.messages[0])
        ? root.messages[0]
        : null;
    return {
        status: typeof entry?.status === 'string' ? entry.status : null,
        messageId: typeof entry?.message_id === 'string' ? entry.message_id : null,
    };
}

const provider = Object.freeze({
    name: 'sinch-engage',
    authenticationMode: 'apiKey',
    regionHosts: ENGAGE_HOSTS,
    regionMarkerEndpoint: REGION_MARKER_ENDPOINT,
    credentialSpec: Object.freeze({
        mode: 'apiKey',
        identityKeyVaultSecretName: 'sinch-engage-api-key',
        keyVaultSecretName: 'sinch-engage-api-secret',
    }),

    createRequest({ channel, endpoint, delivery, credential, env }) {
        // SMS is the primary production channel; Voice (TTS) is retained for POC testing.
        if (!['sms', 'voice'].includes(channel)) {
            throw new Error('unsupported channel');
        }
        const destinationNumber = assertValidRecipient(delivery.phoneNumber);
        assertValidMessage(delivery.message);
        const authorization = buildBasicAuthHeader(credential);
        const url = resolveAllowlistedRegionUrl({
            env,
            envVar: REGION_SETTING,
            allowedHosts: ENGAGE_HOSTS,
            path: '/v1/messages',
            endpoint,
            allowedMarkers: [REGION_MARKER_ENDPOINT],
        });

        const voice = channel === 'voice';
        const content = assertValidMessage(
            voice ? buildVoiceMessage(delivery.message, delivery.otp) : delivery.message,
            MAX_CONTENT_LENGTH,
        );
        const message = {
            destination_number: destinationNumber,
            format: voice ? 'TTS' : 'SMS',
            content,
        };
        const sourceNumber = assertOptionalE164(env?.[SOURCE_NUMBER_SETTING], 'sender number');
        if (sourceNumber) {
            // The reference infers the type "which may be inaccurate"; an E.164 number is INTERNATIONAL.
            message.source_number = sourceNumber;
            message.source_number_type = 'INTERNATIONAL';
        }
        const correlationId = resolveCorrelationId(delivery);
        message.metadata = buildOriginMetadata(correlationId);

        return {
            url,
            method: 'POST',
            headers: {
                Authorization: authorization,
                'Content-Type': 'application/json',
                Accept: 'application/json',
                ...buildAttributionHeaders(correlationId),
            },
            body: JSON.stringify({ messages: [message] }),
        };
    },

    interpretResponse(response) {
        return mapSinchResponse({
            response,
            acceptedStatuses: ACCEPTED_STATUSES,
            rejectedStatuses: REJECTED_STATUSES,
            extractMessage: extractEngageMessage,
        });
    },
});

module.exports = provider;
