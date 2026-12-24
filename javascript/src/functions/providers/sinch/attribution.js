'use strict';

const { ORIGIN_TAG, MAX_INTERFACE_HEADER_LENGTH } = require('./constants');

// Origin attribution headers for Sinch analytics pipelines (Engage API and Conversation API).
function buildAttributionHeaders(correlationId) {
    const headers = {
        'X-Interface-Platform': ORIGIN_TAG,
        'X-Interface-Via': ORIGIN_TAG,
    };
    if (typeof correlationId === 'string' && correlationId) {
        headers['X-Interface-Trace-Id'] = correlationId.slice(0, MAX_INTERFACE_HEADER_LENGTH);
    }
    return headers;
}

// Origin attribution metadata for Redshift and downstream reporting.
function buildOriginMetadata(correlationId) {
    const metadata = { source: ORIGIN_TAG };
    if (typeof correlationId === 'string' && correlationId) {
        metadata.correlation_id = correlationId;
    }
    return metadata;
}

module.exports = Object.freeze({
    buildAttributionHeaders,
    buildOriginMetadata,
});
