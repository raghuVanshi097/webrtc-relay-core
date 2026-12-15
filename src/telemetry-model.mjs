const SCHEMA_VERSION = 1;
const DEFAULT_MAX_AGE_MS = 5_000;

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function validateOptionalRate(value, field, errors) {
  if (value != null && (!Number.isFinite(value) || value < 0)) {
    errors.push(`${field} must be a non-negative number or null`);
  }
}

function validateDirection(direction, label, errors, requireRtt) {
  if (!direction || typeof direction !== 'object') {
    errors.push(`${label} must be an object`);
    return;
  }
  validateOptionalRate(direction.capacityBps, `${label}.capacityBps`, errors);
  if (direction.rttMs != null && (!Number.isFinite(direction.rttMs) || direction.rttMs < 0)) {
    errors.push(`${label}.rttMs must be a non-negative number or null`);
  } else if (requireRtt && direction.rttMs == null) {
    errors.push(`${label}.rttMs is required for a connected link`);
  }
  if (direction.oneWayMs != null && (!Number.isFinite(direction.oneWayMs) || direction.oneWayMs < 0)) {
    errors.push(`${label}.oneWayMs must be a non-negative number or null`);
  }
  for (const field of ['lossRate']) {
    if (direction[field] != null
      && (!Number.isFinite(direction[field]) || direction[field] < 0 || direction[field] > 1)) {
      errors.push(`${label}.${field} must be between 0 and 1`);
    }
  }
  if (direction.jitterMs != null && (!Number.isFinite(direction.jitterMs) || direction.jitterMs < 0)) {
    errors.push(`${label}.jitterMs must be a non-negative number or null`);
  }
}

/** Validate the versioned raw observation contract without transforming it. */
export function validateTelemetrySnapshot(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== 'object') {
    return { valid: false, errors: ['snapshot must be an object'] };
  }
  if (snapshot.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${SCHEMA_VERSION}`);
  }
  if (!Number.isFinite(snapshot.capturedAtMs) || snapshot.capturedAtMs < 0) {
    errors.push('capturedAtMs must be a non-negative number');
  }
  if (!Array.isArray(snapshot.peers)) errors.push('peers must be an array');
  if (!Array.isArray(snapshot.links)) errors.push('links must be an array');
  if (errors.length > 0) return { valid: false, errors };

  const peerIds = new Set();
  for (const peer of snapshot.peers) {
    if (!peer || typeof peer.id !== 'string' || !peer.id) {
      errors.push('each peer must have a non-empty id');
      continue;
    }
    if (peerIds.has(peer.id)) errors.push(`duplicate peer id: ${peer.id}`);
    peerIds.add(peer.id);
    validateOptionalRate(peer.uploadBps, `peer ${peer.id} uploadBps`, errors);
    validateOptionalRate(peer.downloadBps, `peer ${peer.id} downloadBps`, errors);
    if (peer.relayEligible != null && typeof peer.relayEligible !== 'boolean') {
      errors.push(`peer ${peer.id} relayEligible must be boolean when supplied`);
    }
    if (peer.maxConnections != null
      && (!Number.isInteger(peer.maxConnections) || peer.maxConnections < 0)) {
      errors.push(`peer ${peer.id} maxConnections must be a non-negative integer`);
    }
    for (const field of ['uploadObservedAtMs', 'downloadObservedAtMs']) {
      if (peer[field] != null && (!Number.isFinite(peer[field]) || peer[field] < 0)) {
        errors.push(`peer ${peer.id} ${field} must be a non-negative number`);
      }
    }
  }

  const linkPairs = new Set();
  for (const link of snapshot.links) {
    if (!link || typeof link.a !== 'string' || typeof link.b !== 'string'
      || !peerIds.has(link.a) || !peerIds.has(link.b) || link.a === link.b) {
      errors.push('each link must connect two different peers present in the snapshot');
      continue;
    }
    const pair = JSON.stringify(link.a < link.b ? [link.a, link.b] : [link.b, link.a]);
    if (linkPairs.has(pair)) errors.push(`duplicate link ${link.a}-${link.b}`);
    linkPairs.add(pair);
    if (link.observedAtMs != null
      && (!Number.isFinite(link.observedAtMs) || link.observedAtMs < 0)) {
      errors.push(`link ${link.a}-${link.b} observedAtMs must be a non-negative number`);
    }
    const state = link.state ?? 'connected';
    if (!['connected', 'connecting', 'failed'].includes(state)) {
      errors.push(`link ${link.a}-${link.b} has an unsupported state`);
    }
    const transport = link.transport ?? 'unknown';
    if (!['direct', 'turn', 'unknown'].includes(transport)) {
      errors.push(`link ${link.a}-${link.b} has an unsupported transport`);
    }
    const connected = state === 'connected';
    validateDirection(link.aToB, `link ${link.a}-${link.b} aToB`, errors, connected);
    validateDirection(link.bToA, `link ${link.a}-${link.b} bToA`, errors, connected);
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Convert a raw version-1 telemetry snapshot to planner-compatible peers/links.
 * Stale peer capacity becomes unknown (null); stale or non-connected links are
 * omitted. `warnings` makes omissions visible to callers rather than hiding them.
 */
export function normalizeTelemetrySnapshot(snapshot, options = {}) {
  const validation = validateTelemetrySnapshot(snapshot);
  if (!validation.valid) throw new TypeError(validation.errors.join('; '));

  const nowMs = options.nowMs ?? snapshot.capturedAtMs;
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  if (!Number.isFinite(nowMs) || nowMs < snapshot.capturedAtMs) {
    throw new TypeError('nowMs must be finite and at least capturedAtMs');
  }
  if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
    throw new TypeError('maxAgeMs must be a finite non-negative number');
  }

  const warnings = [];
  const stalePeers = [];
  const peers = snapshot.peers.map((peer) => {
    const uploadAt = peer.uploadObservedAtMs ?? snapshot.capturedAtMs;
    if (uploadAt > nowMs) throw new TypeError(`upload observation for ${peer.id} is from the future`);
    const uploadStale = nowMs - uploadAt > maxAgeMs;
    if (uploadStale) {
      stalePeers.push(peer.id);
      warnings.push(`stale upload estimate for ${peer.id}`);
    }
    const normalized = {
      id: peer.id,
      uploadBps: uploadStale ? null : (peer.uploadBps ?? null),
      relayEligible: peer.relayEligible === true,
      maxConnections: peer.maxConnections,
      uploadObservedAtMs: uploadAt,
    };
    if (hasOwn(peer, 'downloadBps')) {
      const downloadAt = peer.downloadObservedAtMs ?? snapshot.capturedAtMs;
      if (downloadAt > nowMs) throw new TypeError(`download observation for ${peer.id} is from the future`);
      const downloadStale = nowMs - downloadAt > maxAgeMs;
      normalized.downloadBps = downloadStale ? null : peer.downloadBps;
      normalized.downloadObservedAtMs = downloadAt;
      if (downloadStale) {
        warnings.push(`stale download estimate for ${peer.id}`);
      }
    }
    return normalized;
  });

  const staleLinks = [];
  const links = [];
  for (const link of snapshot.links) {
    const state = link.state ?? 'connected';
    const observedAtMs = link.observedAtMs ?? snapshot.capturedAtMs;
    if (observedAtMs > nowMs) throw new TypeError(`link ${link.a}-${link.b} observation is from the future`);
    if (state !== 'connected') {
      warnings.push(`omitted ${state} link ${link.a}-${link.b}`);
      continue;
    }
    if (nowMs - observedAtMs > maxAgeMs) {
      staleLinks.push(`${link.a}-${link.b}`);
      warnings.push(`omitted stale link ${link.a}-${link.b}`);
      continue;
    }
    links.push({
      a: link.a,
      b: link.b,
      observedAtMs,
      transport: link.transport ?? 'unknown',
      aToB: { ...link.aToB },
      bToA: { ...link.bToA },
    });
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    capturedAtMs: snapshot.capturedAtMs,
    normalizedAtMs: nowMs,
    peers,
    links,
    stalePeers: stalePeers.sort(),
    staleLinks: staleLinks.sort(),
    warnings,
  };
}
