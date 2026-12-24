'use strict';

const constants = require('./constants');
const { buildAttributionHeaders, buildOriginMetadata } = require('./attribution');
const { buildBasicAuthHeader } = require('./basicAuth');
const {
    assertSmsOnlyChannel,
    assertValidRecipient,
    assertValidMessage,
    assertOptionalE164,
    resolveCorrelationId,
} = require('./validation');
const { assertSafePathIdentifier, resolveAllowlistedRegionUrl } = require('./urlAllowlist');
const { mapSinchResponse } = require('./responseMapper');

module.exports = Object.freeze({
    ...constants,
    buildAttributionHeaders,
    buildOriginMetadata,
    buildBasicAuthHeader,
    assertSmsOnlyChannel,
    assertValidRecipient,
    assertValidMessage,
    assertOptionalE164,
    resolveCorrelationId,
    assertSafePathIdentifier,
    resolveAllowlistedRegionUrl,
    mapSinchResponse,
});
