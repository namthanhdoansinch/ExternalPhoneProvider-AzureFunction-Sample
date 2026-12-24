'use strict';

// Shared HTTP Basic authentication helper for Sinch API-key providers (Engage and Build).
// Never includes credential values in thrown error messages.
function buildBasicAuthHeader(credential) {
    const identity = typeof credential?.identity === 'string' ? credential.identity.trim() : '';
    const secret = typeof credential?.secret === 'string' ? credential.secret.trim() : '';
    if (!identity || identity.includes(':') || !secret) {
        throw new Error('invalid credential');
    }
    const encoded = Buffer.from(`${identity}:${secret}`, 'utf8').toString('base64');
    return `Basic ${encoded}`;
}

module.exports = Object.freeze({
    buildBasicAuthHeader,
});
