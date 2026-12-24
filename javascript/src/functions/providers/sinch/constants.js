'use strict';

// Shared Sinch SMS BYOT constants.
// Outbound HTTP timeout stays at 2000 ms to fit within Microsoft Entra's 2.5-second window.
const SINCH_TIMEOUT_MS = 2000;
const MAX_METADATA_VALUE_LENGTH = 256;
const MAX_INTERFACE_HEADER_LENGTH = 100;
const ORIGIN_TAG = 'microsoft-byot';
const E164_PATTERN = /^\+[1-9][0-9]{1,14}$/;
const SAFE_PATH_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

module.exports = Object.freeze({
    SINCH_TIMEOUT_MS,
    MAX_METADATA_VALUE_LENGTH,
    MAX_INTERFACE_HEADER_LENGTH,
    ORIGIN_TAG,
    E164_PATTERN,
    SAFE_PATH_IDENTIFIER_PATTERN,
});
