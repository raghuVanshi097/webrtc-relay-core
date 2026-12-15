const DEFAULT_SAFETY_SHARE = 0.75;
const DEFAULT_MAX_DEPTH = 8;

function setRecordValue(record, key, value) {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function pairKey(a, b) {
  return JSON.stringify(a < b ? [a, b] : [b, a]);
}

function directedLinkKey(from, to) {
  return JSON.stringify([from, to]);
}

function directionFor(link, from, to) {
  if (link.a === from && link.b === to) return link.aToB;
  if (link.b === from && link.a === to) return link.bToA;
  return null;
}

function assertMeshInput(input) {
  if (!input || typeof input !== 'object') throw new TypeError('input must be an object');
  if (!Array.isArray(input.peers) || input.peers.length < 2) {
    throw new TypeError('peers must contain at least two peers');
  }
  if (!Array.isArray(input.publishers) || input.publishers.length < 1) {
    throw new TypeError('publishers must contain at least one stream');
  }
  if (!Array.isArray(input.links)) throw new TypeError('links must be an array');

  const peerById = new Map();
  for (const peer of input.peers) {
    if (!peer || typeof peer.id !== 'string' || !peer.id) {
      throw new TypeError('every peer must have a non-empty id');
    }
    if (peerById.has(peer.id)) throw new TypeError(`duplicate peer id: ${peer.id}`);
    if (peer.uploadBps != null && (!Number.isFinite(peer.uploadBps) || peer.uploadBps < 0)) {
      throw new TypeError(`peer ${peer.id} uploadBps must be non-negative or null`);
    }
    if (peer.downloadBps != null && (!Number.isFinite(peer.downloadBps) || peer.downloadBps < 0)) {
      throw new TypeError(`peer ${peer.id} downloadBps must be non-negative or null`);
    }
    if (peer.maxConnections != null
      && (!Number.isInteger(peer.maxConnections) || peer.maxConnections < 0)) {
      throw new TypeError(`peer ${peer.id} maxConnections must be a non-negative integer`);
    }
    peerById.set(peer.id, peer);
  }

  const publisherIds = new Set();
  for (const publisher of input.publishers) {
    if (!publisher || typeof publisher.id !== 'string' || !peerById.has(publisher.id)) {
      throw new TypeError('every publisher id must identify a peer');
    }
    if (publisherIds.has(publisher.id)) throw new TypeError(`duplicate publisher id: ${publisher.id}`);
    if (!Number.isFinite(publisher.streamBps) || publisher.streamBps <= 0) {
      throw new TypeError(`publisher ${publisher.id} streamBps must be finite and positive`);
    }
    publisherIds.add(publisher.id);
  }

  const linkKeys = new Set();
  for (const link of input.links) {
    if (!link || typeof link.a !== 'string' || typeof link.b !== 'string'
      || !peerById.has(link.a) || !peerById.has(link.b) || link.a === link.b) {
      throw new TypeError('each link must connect two different known peers');
    }
    const key = pairKey(link.a, link.b);
    if (linkKeys.has(key)) throw new TypeError(`duplicate peer link: ${link.a}, ${link.b}`);
    linkKeys.add(key);
    for (const [name, direction] of [['aToB', link.aToB], ['bToA', link.bToA]]) {
      if (!direction || (direction.capacityBps != null
        && (!Number.isFinite(direction.capacityBps) || direction.capacityBps < 0))) {
        throw new TypeError(`link ${link.a}-${link.b} ${name}.capacityBps must be non-negative or null`);
      }
      if (!Number.isFinite(direction.rttMs) || direction.rttMs < 0) {
        throw new TypeError(`link ${link.a}-${link.b} ${name}.rttMs must be non-negative`);
      }
      if (direction.oneWayMs != null
        && (!Number.isFinite(direction.oneWayMs) || direction.oneWayMs < 0)) {
        throw new TypeError(`link ${link.a}-${link.b} ${name}.oneWayMs must be non-negative or null`);
      }
      if (direction.lossRate != null
        && (!Number.isFinite(direction.lossRate) || direction.lossRate < 0 || direction.lossRate > 1)) {
        throw new TypeError(`link ${link.a}-${link.b} ${name}.lossRate must be between 0 and 1`);
      }
    }
  }

  const options = input.options || {};
  const safetyShare = options.safetyShare ?? DEFAULT_SAFETY_SHARE;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const mode = options.mode ?? 'adaptive';
  if (!Number.isFinite(safetyShare) || safetyShare <= 0 || safetyShare > 1) {
    throw new TypeError('options.safetyShare must be in (0, 1]');
  }
  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new TypeError('options.maxDepth must be a positive integer');
  }
  if (mode !== 'adaptive' && mode !== 'full') {
    throw new TypeError('options.mode must be "adaptive" or "full"');
  }
}

function edgeCost(direction) {
  // RTT / 2 is only a ranking proxy when one-way delay is unavailable.
  return direction.oneWayMs ?? direction.rttMs / 2;
}

function sortedLinks(links) {
  return links.slice().sort((x, y) => {
    const xPair = [x.a, x.b].sort().join('\u0000');
    const yPair = [y.a, y.b].sort().join('\u0000');
    return xPair.localeCompare(yPair);
  });
}

/**
 * Plan bidirectional peer connections and one forwarding tree per publisher.
 * This is a deterministic model only: it does not perform WebRTC signaling,
 * measure links, or apply connections.
 *
 * Each physical link can carry traffic in both directions, with independent
 * capacity and delay observations. `relayEligible` is a consent gate for
 * forwarding another peer's stream; a publisher may always send its own.
 */
export function planBidirectionalMesh(input) {
  assertMeshInput(input);
  const options = input.options || {};
  const safetyShare = options.safetyShare ?? DEFAULT_SAFETY_SHARE;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const mode = options.mode ?? 'adaptive';
  const peers = input.peers.slice().sort((a, b) => a.id.localeCompare(b.id));
  const peerById = new Map(peers.map((peer) => [peer.id, peer]));
  const links = sortedLinks(input.links);
  const linkByKey = new Map(links.map((link) => [pairKey(link.a, link.b), link]));
  const safeUploadBps = new Map(peers.map((peer) => [
    peer.id,
    (peer.uploadBps ?? 0) * safetyShare,
  ]));
  const remainingUploadBps = new Map(safeUploadBps);
  const safeDownloadBps = new Map(peers.map((peer) => [
    peer.id,
    peer.downloadBps === undefined ? Infinity : (peer.downloadBps ?? 0) * safetyShare,
  ]));
  const remainingDownloadBps = new Map(safeDownloadBps);
  const incomingBps = new Map(peers.map((peer) => [peer.id, 0]));
  const remainingLinkBps = new Map();
  for (const link of links) {
    remainingLinkBps.set(directedLinkKey(link.a, link.b),
      (link.aToB.capacityBps ?? 0) * safetyShare);
    remainingLinkBps.set(directedLinkKey(link.b, link.a),
      (link.bToA.capacityBps ?? 0) * safetyShare);
  }

  const active = new Map();
  const activeDegree = new Map(peers.map((peer) => [peer.id, 0]));
  const maxConnections = new Map(peers.map((peer) => [
    peer.id,
    peer.maxConnections ?? peers.length - 1,
  ]));
  const issues = [];
  const usedBy = new Map(links.map((link) => [pairKey(link.a, link.b), new Set()]));

  function activate(link) {
    const key = pairKey(link.a, link.b);
    if (active.has(key)) return true;
    if (activeDegree.get(link.a) >= maxConnections.get(link.a)
      || activeDegree.get(link.b) >= maxConnections.get(link.b)) return false;
    active.set(key, link);
    activeDegree.set(link.a, activeDegree.get(link.a) + 1);
    activeDegree.set(link.b, activeDegree.get(link.b) + 1);
    return true;
  }

  if (mode === 'full') {
    for (let i = 0; i < peers.length; i += 1) {
      for (let j = i + 1; j < peers.length; j += 1) {
        const a = peers[i].id;
        const b = peers[j].id;
        const link = linkByKey.get(pairKey(a, b));
        if (!link) {
          issues.push(`full mesh is missing link ${a}-${b}`);
        } else if (!activate(link)) {
          issues.push(`full mesh exceeds a connection limit at ${a} or ${b}`);
        }
      }
    }
  }

  const publishers = input.publishers.slice().sort((a, b) =>
    b.streamBps - a.streamBps || a.id.localeCompare(b.id));
  const routesByPublisher = {};
  const unassignedByPublisher = {};

  for (const publisher of publishers) {
    const rootId = publisher.id;
    const streamBps = publisher.streamBps;
    const parents = {};
    const depths = new Map([[rootId, 0]]);
    const pathCostMs = new Map([[rootId, 0]]);
    const placed = new Set([rootId]);
    const unassigned = [];

    while (placed.size < peers.length) {
      const candidates = [];
      for (const link of links) {
        for (const [parentId, childId] of [[link.a, link.b], [link.b, link.a]]) {
          if (!placed.has(parentId) || placed.has(childId)) continue;
          if (parentId !== rootId && peerById.get(parentId).relayEligible !== true) continue;
          if (depths.get(parentId) >= maxDepth) continue;
          if ((remainingUploadBps.get(parentId) ?? 0) < streamBps) continue;
          if ((remainingDownloadBps.get(childId) ?? 0) < streamBps) continue;
          const direction = directionFor(link, parentId, childId);
          const directionKey = directedLinkKey(parentId, childId);
          if ((remainingLinkBps.get(directionKey) ?? 0) < streamBps) continue;
          const alreadyActive = active.has(pairKey(link.a, link.b));
          if (!alreadyActive && (activeDegree.get(parentId) >= maxConnections.get(parentId)
            || activeDegree.get(childId) >= maxConnections.get(childId))) continue;
          const delay = pathCostMs.get(parentId) + edgeCost(direction);
          candidates.push({
            link,
            parentId,
            childId,
            direction,
            directionKey,
            delay,
            lossRate: direction.lossRate ?? 0,
            utilization: 1 - (remainingUploadBps.get(parentId) / (safeUploadBps.get(parentId) || 1)),
          });
        }
      }

      candidates.sort((a, b) => a.delay - b.delay
        || a.lossRate - b.lossRate
        || a.utilization - b.utilization
        || a.parentId.localeCompare(b.parentId)
        || a.childId.localeCompare(b.childId));
      const chosen = candidates.find((candidate) =>
        active.has(pairKey(candidate.link.a, candidate.link.b)) || activate(candidate.link));

      if (!chosen) break;
      setRecordValue(parents, chosen.childId, chosen.parentId);
      depths.set(chosen.childId, depths.get(chosen.parentId) + 1);
      pathCostMs.set(chosen.childId, chosen.delay);
      placed.add(chosen.childId);
      remainingUploadBps.set(chosen.parentId,
        remainingUploadBps.get(chosen.parentId) - streamBps);
      remainingDownloadBps.set(chosen.childId,
        remainingDownloadBps.get(chosen.childId) - streamBps);
      incomingBps.set(chosen.childId, incomingBps.get(chosen.childId) + streamBps);
      remainingLinkBps.set(chosen.directionKey,
        remainingLinkBps.get(chosen.directionKey) - streamBps);
      usedBy.get(pairKey(chosen.link.a, chosen.link.b)).add(rootId);
    }

    for (const peer of peers) {
      if (peer.id !== rootId && !placed.has(peer.id)) unassigned.push(peer.id);
    }
    setRecordValue(routesByPublisher, rootId, {
      streamBps,
      parents,
      depthByPeer: Object.fromEntries([...depths.entries()].sort(([a], [b]) => a.localeCompare(b))),
      estimatedPathCostMs: Object.fromEntries([...pathCostMs.entries()].sort(([a], [b]) => a.localeCompare(b))),
      unassigned,
    });
    setRecordValue(unassignedByPublisher, rootId, unassigned);
  }

  const activeLinks = [...active.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, link]) => ({
      a: link.a,
      b: link.b,
      usedByPublishers: [...(usedBy.get(key) || [])].sort(),
    }));
  const outgoingBps = {};
  const downloadCapacityBps = {};
  const connectionCounts = {};
  for (const peer of peers) {
    setRecordValue(outgoingBps, peer.id, safeUploadBps.get(peer.id) - remainingUploadBps.get(peer.id));
    setRecordValue(downloadCapacityBps, peer.id,
      Number.isFinite(safeDownloadBps.get(peer.id)) ? safeDownloadBps.get(peer.id) : null);
    setRecordValue(connectionCounts, peer.id, activeDegree.get(peer.id));
  }
  const directionalLinkUsageBps = [];
  for (const link of links) {
    for (const [from, to] of [[link.a, link.b], [link.b, link.a]]) {
      const key = directedLinkKey(from, to);
      const capacity = (directionFor(link, from, to).capacityBps ?? 0) * safetyShare;
      directionalLinkUsageBps.push({ from, to, usedBps: capacity - remainingLinkBps.get(key), safeCapacityBps: capacity });
    }
  }
  const unassignedCount = Object.values(unassignedByPublisher).reduce((sum, ids) => sum + ids.length, 0);
  const status = issues.length === 0 && unassignedCount === 0 ? 'feasible' : 'infeasible';

  return {
    status,
    mode,
    activeLinks,
    routesByPublisher,
    unassignedByPublisher,
    safeUploadBps: Object.fromEntries(safeUploadBps),
    downloadCapacityBps,
    incomingBps: Object.fromEntries(incomingBps),
    outgoingBps,
    connectionCounts,
    directionalLinkUsageBps,
    issues,
    assumptions: { safetyShare, maxDepth },
  };
}

/** Independently validate a proposed bidirectional mesh and its stream trees. */
export function validateBidirectionalMesh(input, plan) {
  try {
    assertMeshInput(input);
  } catch (error) {
    return { valid: false, errors: [error.message] };
  }
  const errors = [];
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.activeLinks)
    || !plan.routesByPublisher || typeof plan.routesByPublisher !== 'object') {
    return { valid: false, errors: ['plan must include activeLinks and routesByPublisher'] };
  }

  const options = input.options || {};
  const safetyShare = options.safetyShare ?? DEFAULT_SAFETY_SHARE;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const mode = options.mode ?? 'adaptive';
  const peers = new Map(input.peers.map((peer) => [peer.id, peer]));
  const candidateLinks = new Map(input.links.map((link) => [pairKey(link.a, link.b), link]));
  const activeLinks = new Map();
  const connectionCounts = new Map(input.peers.map((peer) => [peer.id, 0]));
  const maxConnections = new Map(input.peers.map((peer) => [peer.id, peer.maxConnections ?? input.peers.length - 1]));

  for (const entry of plan.activeLinks) {
    if (!entry || typeof entry.a !== 'string' || typeof entry.b !== 'string'
      || !peers.has(entry.a) || !peers.has(entry.b) || entry.a === entry.b) {
      errors.push('activeLinks contains an invalid peer pair');
      continue;
    }
    const key = pairKey(entry.a, entry.b);
    if (activeLinks.has(key)) {
      errors.push(`duplicate active link ${entry.a}-${entry.b}`);
      continue;
    }
    if (!candidateLinks.has(key)) {
      errors.push(`active link ${entry.a}-${entry.b} was not measured/provided`);
      continue;
    }
    activeLinks.set(key, candidateLinks.get(key));
    connectionCounts.set(entry.a, connectionCounts.get(entry.a) + 1);
    connectionCounts.set(entry.b, connectionCounts.get(entry.b) + 1);
  }

  for (const [peerId, count] of connectionCounts) {
    if (count > maxConnections.get(peerId)) errors.push(`${peerId} exceeds its connection limit`);
  }
  if (mode === 'full') {
    for (let i = 0; i < input.peers.length; i += 1) {
      for (let j = i + 1; j < input.peers.length; j += 1) {
        const a = input.peers[i].id;
        const b = input.peers[j].id;
        if (!activeLinks.has(pairKey(a, b))) errors.push(`full mesh is missing active link ${a}-${b}`);
      }
    }
  }

  const expectedPublishers = new Map(input.publishers.map((publisher) => [publisher.id, publisher]));
  const nodeEgress = new Map(input.peers.map((peer) => [peer.id, 0]));
  const nodeIngress = new Map(input.peers.map((peer) => [peer.id, 0]));
  const linkUsage = new Map();
  for (const publisher of input.publishers) {
    const route = plan.routesByPublisher[publisher.id];
    if (!route || !route.parents || typeof route.parents !== 'object') {
      errors.push(`missing route for publisher ${publisher.id}`);
      continue;
    }
    if (route.streamBps !== publisher.streamBps) errors.push(`stream rate mismatch for ${publisher.id}`);
    const parentMap = route.parents;
    const expectedPeers = input.peers.filter((peer) => peer.id !== publisher.id);
    for (const peer of expectedPeers) {
      if (!Object.prototype.hasOwnProperty.call(parentMap, peer.id)) {
        errors.push(`${publisher.id} route is missing ${peer.id}`);
      }
    }
    for (const childId of Object.keys(parentMap)) {
      if (!peers.has(childId) || childId === publisher.id) errors.push(`${publisher.id} route has invalid child ${childId}`);
      const parentId = parentMap[childId];
      if (typeof parentId !== 'string' || (!peers.has(parentId) && parentId !== publisher.id)) {
        errors.push(`${publisher.id} route has invalid parent for ${childId}`);
        continue;
      }
      if (parentId !== publisher.id && peers.get(parentId).relayEligible !== true) {
        errors.push(`${parentId} forwards without relay eligibility`);
      }
      nodeEgress.set(parentId, nodeEgress.get(parentId) + publisher.streamBps);
      nodeIngress.set(childId, nodeIngress.get(childId) + publisher.streamBps);
      const key = pairKey(parentId, childId);
      const link = activeLinks.get(key);
      if (!link) {
        errors.push(`${publisher.id} route uses inactive link ${parentId}-${childId}`);
      } else {
        const direction = directionFor(link, parentId, childId);
        const directionKey = directedLinkKey(parentId, childId);
        linkUsage.set(directionKey, (linkUsage.get(directionKey) || 0) + publisher.streamBps);
      }
    }

    for (const peer of expectedPeers) {
      const seen = new Set();
      let cursor = peer.id;
      let depth = 0;
      while (cursor !== publisher.id) {
        if (seen.has(cursor)) {
          errors.push(`${publisher.id} route has a cycle from ${peer.id}`);
          break;
        }
        seen.add(cursor);
        const parentId = parentMap[cursor];
        if (typeof parentId !== 'string') break;
        cursor = parentId;
        depth += 1;
        if (depth > maxDepth) {
          errors.push(`${publisher.id} route exceeds maximum depth for ${peer.id}`);
          break;
        }
        if (!peers.has(cursor) && cursor !== publisher.id) break;
      }
      if (cursor !== publisher.id && !errors.some((error) => error.includes(`cycle from ${peer.id}`))) {
        errors.push(`${publisher.id} route does not connect ${peer.id} to publisher`);
      }
    }
  }

  for (const publisherId of Object.keys(plan.routesByPublisher)) {
    if (!expectedPublishers.has(publisherId)) errors.push(`unexpected publisher route ${publisherId}`);
  }
  for (const [peerId, usedBps] of nodeEgress) {
    const safeCapacity = (peers.get(peerId).uploadBps ?? 0) * safetyShare;
    if (usedBps > safeCapacity) errors.push(`${peerId} exceeds safe upload capacity`);
  }
  for (const [peerId, usedBps] of nodeIngress) {
    const peer = peers.get(peerId);
    if (peer.downloadBps !== undefined && usedBps > (peer.downloadBps ?? 0) * safetyShare) {
      errors.push(`${peerId} exceeds safe download capacity`);
    }
  }
  for (const [directionKey, usedBps] of linkUsage) {
    const [from, to] = JSON.parse(directionKey);
    const link = activeLinks.get(pairKey(from, to));
    const capacity = (directionFor(link, from, to).capacityBps ?? 0) * safetyShare;
    if (usedBps > capacity) errors.push(`${from}->${to} exceeds safe link capacity`);
  }

  if (plan.status === 'feasible' && (errors.length > 0 || plan.issues?.length > 0)) {
    errors.push('plan claims feasible but violates constraints');
  }
  return { valid: errors.length === 0, errors };
}
