'use strict';

const { SAFE_PATH_IDENTIFIER_PATTERN } = require('./constants');

function assertSafePathIdentifier(value, label = 'identifier') {
    if (typeof value !== 'string' || !SAFE_PATH_IDENTIFIER_PATTERN.test(value)) {
        throw new Error(`invalid ${label}`);
    }
    return value;
}

function assertSafePath(path) {
    if (typeof path !== 'string' || !path.startsWith('/')) {
        throw new Error('invalid request path');
    }
    if (path.includes('..') || path.includes('?') || path.includes('#') || path.includes('@') || path.includes('\\')) {
        throw new Error('invalid request path');
    }
    for (const ch of path) {
        if (ch.charCodeAt(0) <= 32) {
            throw new Error('invalid request path');
        }
    }
    return path;
}

// Builds an HTTPS URL strictly from an allowlisted region->host map and validated path.
// Rejects unapproved regions, arbitrary hosts, and endpoint/region mismatches before any HTTP call.
function resolveAllowlistedRegionUrl({ env, envVar, allowedHosts, path, endpoint, allowedMarkers = [] }) {
    if (!allowedHosts || typeof allowedHosts !== 'object') {
        throw new Error('invalid host allowlist');
    }
    const region = typeof env?.[envVar] === 'string' ? env[envVar] : '';
    if (!Object.hasOwn(allowedHosts, region)) {
        throw new Error('invalid or missing region');
    }
    const host = allowedHosts[region];
    if (typeof host !== 'string' || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host)) {
        throw new Error('invalid allowlisted host');
    }
    const safePath = assertSafePath(path);
    const url = `https://${host}${safePath}`;
    if (endpoint !== undefined && endpoint !== url && !allowedMarkers.includes(endpoint)) {
        throw new Error('endpoint disagrees with region');
    }
    return url;
}

module.exports = Object.freeze({
    assertSafePathIdentifier,
    resolveAllowlistedRegionUrl,
});
