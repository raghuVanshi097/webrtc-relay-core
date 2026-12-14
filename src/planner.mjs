const DEFAULT_SAFETY_SHARE = 0.75;
const DEFAULT_MAX_FAN_OUT = 8;
const DEFAULT_MAX_DEPTH = 3;

function setRecordValue(record, key, value) {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function assertInput(input) {
  if (!input || typeof input !== 'object') throw new TypeError('input must be an object');
  if (!input.source || typeof input.source.id !== 'string' || !input.source.id) {
    throw new TypeError('source.id must be a non-empty string');
  }
  if (input.source.uploadBps != null
    && (!Number.isFinite(input.source.uploadBps) || input.source.uploadBps < 0)) {
    throw new TypeError('source.uploadBps must be non-negative or null');
  }
  if (!Number.isFinite(input.streamBps) || input.streamBps <= 0) {
    throw new TypeError('streamBps must be a finite positive number');
  }
  if (!Array.isArray(input.peers)) throw new TypeError('peers must be an array');

  const ids = new Set([input.source.id]);
  for (const peer of input.peers) {
    if (!peer || typeof peer.id !== 'string' || !peer.id) {
      throw new TypeError('every peer must have a non-empty id');
    }
    if (ids.has(peer.id)) throw new TypeError(`duplicate peer id: ${peer.id}`);
    ids.add(peer.id);
    if (peer.uploadBps != null && (!Number.isFinite(peer.uploadBps) || peer.uploadBps < 0)) {
      throw new TypeError(`peer ${peer.id} uploadBps must be non-negative or null`);
    }
    if (peer.stability != null && (!Number.isFinite(peer.stability) || peer.stability < 0 || peer.stability > 1)) {
      throw new TypeError(`peer ${peer.id} stability must be between 0 and 1`);
    }
    if (peer.rttMs != null && (!Number.isFinite(peer.rttMs) || peer.rttMs < 0)) {
      throw new TypeError(`peer ${peer.id} rttMs must be non-negative or null`);
    }
  }

  const options = input.options || {};
  const safetyShare = options.safetyShare ?? DEFAULT_SAFETY_SHARE;
  const maxFanOut = options.maxFanOut ?? DEFAULT_MAX_FAN_OUT;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  if (!Number.isFinite(safetyShare) || safetyShare <= 0 || safetyShare > 1) {
    throw new TypeError('options.safetyShare must be in (0, 1]');
  }
  if (!Number.isInteger(maxFanOut) || maxFanOut < 1) {
    throw new TypeError('options.maxFanOut must be a positive integer');
  }
  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new TypeError('options.maxDepth must be a positive integer');
  }
}

function safeSlots(uploadBps, streamBps, safetyShare, maxFanOut) {
  if (!Number.isFinite(uploadBps) || uploadBps <= 0) return 0;
  return Math.min(maxFanOut, Math.floor((uploadBps * safetyShare) / streamBps));
}

function peerOrder(a, b, slots) {
  return slots.get(b.id) - slots.get(a.id)
    || (b.stability ?? 0.5) - (a.stability ?? 0.5)
    || (a.rttMs ?? Infinity) - (b.rttMs ?? Infinity)
    || a.id.localeCompare(b.id);
}

function candidateParentOrder(a, b, childCounts, slots, depths) {
  return depths.get(a) - depths.get(b)
    || (childCounts.get(a) / slots.get(a)) - (childCounts.get(b) / slots.get(b))
    || (a === b ? 0 : a.localeCompare(b));
}

/**
 * Build a deterministic, bounded-fan-out relay tree using a greedy first-fit
 * strategy. The function is deliberately transport- and UI-independent.
 *
 * uploadBps is the estimated *available* upload budget for forwarding, not a
 * claim that WebRTC can enforce that rate. streamBps should be a conservative
 * estimate (ideally an upper quantile or configured ceiling), not a momentary
 * single sample.
 */
export function planTopology(input) {
  assertInput(input);
  const options = input.options || {};
  const safetyShare = options.safetyShare ?? DEFAULT_SAFETY_SHARE;
  const maxFanOut = options.maxFanOut ?? DEFAULT_MAX_FAN_OUT;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const rootId = input.source.id;
  const peers = input.peers.slice();
  const slots = new Map();
  const capacities = {};
  const depths = new Map([[rootId, 0]]);
  const childCounts = new Map([[rootId, 0]]);
  const parents = {};
  const unassigned = [];

  const sourceSlots = safeSlots(input.source.uploadBps, input.streamBps, safetyShare, maxFanOut);
  slots.set(rootId, sourceSlots);
  setRecordValue(capacities, rootId, sourceSlots);

  for (const peer of peers) {
    const peerSlots = peer.relayEligible === true
      ? safeSlots(peer.uploadBps, input.streamBps, safetyShare, maxFanOut)
      : 0;
    slots.set(peer.id, peerSlots);
    setRecordValue(capacities, peer.id, peerSlots);
    childCounts.set(peer.id, 0);
  }

  // Put the best forwarding candidates into the tree before leaves so they
  // can provide downstream capacity. Consent/eligibility is an explicit gate.
  const relayCandidates = peers
    .filter((peer) => peer.relayEligible === true && slots.get(peer.id) > 0)
    .sort((a, b) => peerOrder(a, b, slots));
  const otherPeers = peers
    .filter((peer) => !relayCandidates.includes(peer))
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const peer of [...relayCandidates, ...otherPeers]) {
    const candidates = [rootId, ...peers
      .filter((candidate) => Object.prototype.hasOwnProperty.call(parents, candidate.id)
        && slots.get(candidate.id) > 0)
      .map((candidate) => candidate.id)];
    const available = candidates.filter((candidateId) =>
      depths.get(candidateId) < maxDepth && childCounts.get(candidateId) < slots.get(candidateId));

    if (!available.length) {
      unassigned.push(peer.id);
      continue;
    }

    available.sort((a, b) => candidateParentOrder(a, b, childCounts, slots, depths));
    const parentId = available[0];
    setRecordValue(parents, peer.id, parentId);
    depths.set(peer.id, depths.get(parentId) + 1);
    childCounts.set(parentId, childCounts.get(parentId) + 1);
  }

  const relayPeerIds = peers
    .filter((peer) => childCounts.get(peer.id) > 0)
    .map((peer) => peer.id)
    .sort();
  const outgoingBps = {};
  setRecordValue(outgoingBps, rootId, childCounts.get(rootId) * input.streamBps);
  for (const peer of peers) setRecordValue(outgoingBps, peer.id, childCounts.get(peer.id) * input.streamBps);
  const depthByPeer = {};
  setRecordValue(depthByPeer, rootId, 0);
  for (const peer of peers) {
    if (depths.has(peer.id)) setRecordValue(depthByPeer, peer.id, depths.get(peer.id));
  }

  return {
    status: unassigned.length === 0 ? 'feasible' : 'infeasible',
    rootPeerId: rootId,
    parents,
    relayPeerIds,
    unassigned,
    capacities,
    outgoingBps,
    depthByPeer,
    metrics: {
      rootBranches: childCounts.get(rootId),
      maxDepthUsed: Math.max(0, ...Object.values(depthByPeer)),
      totalEgressBps: Object.values(outgoingBps).reduce((sum, value) => sum + value, 0),
    },
    assumptions: { safetyShare, maxFanOut, maxDepth, streamBps: input.streamBps },
  };
}

/**
 * Independently check whether a proposed parent map respects the input's
 * membership, relay-consent, capacity, and depth constraints.
 */
export function validateTopology(input, plan) {
  const errors = [];
  try {
    assertInput(input);
  } catch (error) {
    return { valid: false, errors: [error.message] };
  }
  const rootId = input.source.id;
  if (!plan || typeof plan !== 'object' || !plan.parents || typeof plan.parents !== 'object') {
    return { valid: false, errors: ['plan.parents must be an object'] };
  }
  if (plan.rootPeerId !== rootId) errors.push('plan root does not match input source');

  const options = input.options || {};
  const safetyShare = options.safetyShare ?? DEFAULT_SAFETY_SHARE;
  const maxFanOut = options.maxFanOut ?? DEFAULT_MAX_FAN_OUT;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const peerIds = input.peers.map((peer) => peer.id);
  const peerById = new Map(input.peers.map((peer) => [peer.id, peer]));
  const childCounts = new Map([[rootId, 0]]);
  for (const peerId of peerIds) childCounts.set(peerId, 0);
  const slots = new Map([[rootId, safeSlots(input.source.uploadBps, input.streamBps, safetyShare, maxFanOut)]]);
  for (const peer of input.peers) {
    slots.set(peer.id, peer.relayEligible === true
      ? safeSlots(peer.uploadBps, input.streamBps, safetyShare, maxFanOut) : 0);
  }

  for (const peerId of peerIds) {
    const hasParent = Object.prototype.hasOwnProperty.call(plan.parents, peerId);
    const parentId = hasParent ? plan.parents[peerId] : undefined;
    if (typeof parentId !== 'string') {
      errors.push(`missing parent for ${peerId}`);
      continue;
    }
    if (parentId !== rootId && !peerById.has(parentId)) {
      errors.push(`unknown parent ${parentId} for ${peerId}`);
      continue;
    }
    childCounts.set(parentId, childCounts.get(parentId) + 1);
  }
  for (const parentId of Object.keys(plan.parents)) {
    if (!peerById.has(parentId)) errors.push(`unknown child ${parentId}`);
  }

  for (const [peerId, count] of childCounts) {
    if (count > slots.get(peerId)) errors.push(`${peerId} exceeds its safe child capacity`);
    if (peerId !== rootId && count > 0 && peerById.get(peerId).relayEligible !== true) {
      errors.push(`${peerId} forwards without relay eligibility`);
    }
  }

  for (const peerId of peerIds) {
    const seen = new Set();
    let cursor = peerId;
    let depth = 0;
    while (cursor !== rootId) {
      if (seen.has(cursor)) {
        errors.push(`cycle detected from ${peerId}`);
        break;
      }
      seen.add(cursor);
      const hasParent = Object.prototype.hasOwnProperty.call(plan.parents, cursor);
      const parentId = hasParent ? plan.parents[cursor] : undefined;
      if (typeof parentId !== 'string') break;
      cursor = parentId;
      depth += 1;
      if (depth > maxDepth) {
        errors.push(`${peerId} exceeds maximum depth`);
        break;
      }
      if (cursor !== rootId && !peerById.has(cursor)) break;
    }
    if (cursor !== rootId && !errors.some((error) => error.includes(`from ${peerId}`))) {
      errors.push(`${peerId} is not connected to the root`);
    }
  }

  return { valid: errors.length === 0, errors };
}
