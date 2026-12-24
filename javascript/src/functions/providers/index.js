'use strict';

const infobip = require('./infobip');
const sinchEngage = require('./sinch-engage');
const soprano = require('./soprano');
const telesign = require('./telesign');

function selectProvider(name) {
    switch (String(name || '').trim().toLowerCase()) {
        case 'infobip': return infobip;
        case 'sinch-engage': return sinchEngage;
        case 'soprano': return soprano;
        case 'telesign': return telesign;
        default: return null;
    }
}

module.exports = { selectProvider, infobip, sinchEngage, soprano, telesign };
