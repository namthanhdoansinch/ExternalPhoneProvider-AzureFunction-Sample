'use strict';

const { E164_PATTERN, MAX_METADATA_VALUE_LENGTH } = require('./constants');

// Rejects non-SMS channels (including voice) before building an outbound request.
function assertSmsOnlyChannel(channel) {
    if (channel !== 'sms') {
        throw new Error('unsupported channel');
    }
}

function assertValidRecipient(phoneNumber) {
    if (typeof phoneNumber !== 'string' || !E164_PATTERN.test(phoneNumber)) {
        throw new Error('invalid recipient');
    }
    return phoneNumber;
}

function assertValidMessage(message, maxLength) {
    if (typeof message !== 'string' || !message.trim()) {
        throw new Error('missing message');
    }
    if (typeof maxLength === 'number' && message.length > maxLength) {
        throw new Error('message too long');
    }
    return message;
}

function assertOptionalE164(value, label = 'number') {
    if (value === undefined || value === null || value === '') {
        return null;
    }
    if (typeof value !== 'string' || !E164_PATTERN.test(value)) {
        throw new Error(`invalid ${label}`);
    }
    return value;
}

function resolveCorrelationId(delivery) {
    const raw = typeof delivery?.correlationId === 'string' && delivery.correlationId
        ? delivery.correlationId
        : delivery?.messageId;
    if (typeof raw !== 'string' || !raw) {
        return null;
    }
    return raw.slice(0, MAX_METADATA_VALUE_LENGTH);
}

module.exports = Object.freeze({
    assertSmsOnlyChannel,
    assertValidRecipient,
    assertValidMessage,
    assertOptionalE164,
    resolveCorrelationId,
});
