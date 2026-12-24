'use strict';

const { OUTCOME, ProviderResult, classifyFailure } = require('../../providerResult');

// Shared Sinch response mapper.
// Maps provider responses strictly to Continue (200) or Fail (400/429/502).
// Never returns Block (422).
function mapSinchResponse({ response, acceptedStatuses, rejectedStatuses = new Set(), extractMessage }) {
    const validJson = Boolean(response?.validJson);
    const httpStatus = typeof response?.providerHttpStatus === 'number' ? response.providerHttpStatus : 502;
    const ok = Boolean(response?.ok);

    let extracted = { status: null, messageId: null };
    if (validJson && typeof extractMessage === 'function') {
        const candidate = extractMessage(response.json);
        if (candidate && typeof candidate === 'object') {
            extracted = candidate;
        }
    }

    const status = typeof extracted.status === 'string' && extracted.status.trim()
        ? extracted.status.trim().toLowerCase()
        : null;
    const messageId = typeof extracted.messageId === 'string' && extracted.messageId.trim()
        ? extracted.messageId.trim()
        : null;

    const accepted = validJson
        && ok
        && messageId !== null
        && (acceptedStatuses === null
            ? true
            : (status !== null && acceptedStatuses.has(status)));

    const recognized = accepted || (status !== null && rejectedStatuses.has(status));
    const outcome = accepted ? OUTCOME.CONTINUE : OUTCOME.FAIL;

    return new ProviderResult({
        outcome,
        statusRecognized: recognized,
        providerHttpStatus: httpStatus,
        providerMessageId: messageId,
        providerStatusName: recognized && status ? status.toUpperCase() : null,
        failureReason: classifyFailure({
            providerHttpStatus: httpStatus,
            outcome,
            statusRecognized: recognized,
            validJson,
        }),
    });
}

module.exports = Object.freeze({
    mapSinchResponse,
});
