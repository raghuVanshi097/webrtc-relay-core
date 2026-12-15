import { planTopology } from './planner.mjs';
import { planBidirectionalMesh } from './mesh-planner.mjs';
import { normalizeTelemetrySnapshot } from './telemetry-model.mjs';

function pairKey(a, b) {
  return JSON.stringify(a < b ? [a, b] : [b, a]);
}

function directionFor(link, from, to) {
  if (link.a === from && link.b === to) return link.aToB;
  if (link.b === from && link.a === to) return link.bToA;
  return null;
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function activeAt(item, tick, totalTicks) {
  const joinTick = item.joinTick ?? 0;
  const leaveTick = item.leaveTick ?? totalTicks;
  return tick >= joinTick && tick < leaveTick;
}

function phaseAt(phases, tick) {
  if (!Array.isArray(phases)) return null;
  return phases.find((phase) => tick >= (phase.startTick ?? 0)
    && tick < (phase.endTick ?? Infinity)) || null;
}

function perturbedRate(value, fraction, random) {
  if (value == null || fraction === 0) return value;
  return Math.max(0, Math.round(value * (1 + (random() * 2 - 1) * fraction)));
}

function perturbedDirection(base, override, noise, random) {
  const value = { ...base, ...(override || {}) };
  value.capacityBps = perturbedRate(value.capacityBps, noise.capacityFraction, random);
  if (value.rttMs != null && noise.rttMs > 0) {
    value.rttMs = Math.max(0, value.rttMs + (random() * 2 - 1) * noise.rttMs);
  }
  if (value.oneWayMs != null && noise.rttMs > 0) {
    value.oneWayMs = Math.max(0, value.oneWayMs + (random() * 2 - 1) * noise.rttMs / 2);
  }
  if (value.lossRate != null && noise.lossRate > 0) {
    value.lossRate = Math.max(0, Math.min(1, value.lossRate + (random() * 2 - 1) * noise.lossRate));
  }
  if (value.jitterMs != null && noise.rttMs > 0) {
    value.jitterMs = Math.max(0, value.jitterMs + random() * noise.rttMs);
  }
  return value;
}

function buildSnapshot(scenario, tick, random, noise, intervalMs, startTimeMs) {
  const timeMs = startTimeMs + tick * intervalMs;
  const activePeers = scenario.peers.filter((peer) => activeAt(peer, tick, scenario.ticks));
  const peers = activePeers.map((peer) => {
    const phase = phaseAt(peer.phases, tick) || {};
    const uploadBps = phase.uploadBps ?? peer.uploadBps ?? null;
    const downloadBps = phase.downloadBps ?? peer.downloadBps;
    const uploadAgeMs = phase.uploadAgeMs ?? peer.uploadAgeMs ?? 0;
    const downloadAgeMs = phase.downloadAgeMs ?? peer.downloadAgeMs ?? 0;
    const normalized = {
      id: peer.id,
      uploadBps: perturbedRate(uploadBps, noise.capacityFraction, random),
      uploadObservedAtMs: Math.max(0, timeMs - uploadAgeMs),
      relayEligible: peer.relayEligible === true,
      maxConnections: peer.maxConnections,
    };
    if (downloadBps !== undefined) {
      normalized.downloadBps = perturbedRate(downloadBps, noise.capacityFraction, random);
      normalized.downloadObservedAtMs = Math.max(0, timeMs - downloadAgeMs);
    }
    return normalized;
  });
  const activeIds = new Set(activePeers.map((peer) => peer.id));
  const links = scenario.links
    .filter((link) => activeIds.has(link.a) && activeIds.has(link.b))
    .map((link) => {
      const phase = phaseAt(link.phases, tick) || {};
      const observedAgeMs = phase.observedAgeMs ?? link.observedAgeMs ?? 0;
      return {
        a: link.a,
        b: link.b,
        observedAtMs: Math.max(0, timeMs - observedAgeMs),
        state: phase.state ?? link.state ?? 'connected',
        transport: phase.transport ?? link.transport ?? 'unknown',
        aToB: perturbedDirection(link.aToB, phase.aToB, noise, random),
        bToA: perturbedDirection(link.bToA, phase.bToA, noise, random),
      };
    });
  return { schemaVersion: 1, capturedAtMs: timeMs, peers, links };
}

function directBaseline(input) {
  const { peers, publishers, links } = input;
  const safetyShare = input.options?.safetyShare ?? 0.75;
  const peerMap = new Map(peers.map((peer) => [peer.id, peer]));
  const linkMap = new Map(links.map((link) => [pairKey(link.a, link.b), link]));
  const outgoingBps = Object.fromEntries(peers.map((peer) => [peer.id, 0]));
  const incomingBps = Object.fromEntries(peers.map((peer) => [peer.id, 0]));
  const routesByPublisher = {};
  const unassignedByPublisher = {};
  const issues = [];
  const linkUsage = new Map();
  const connectionPairs = new Set();

  for (const publisher of publishers) {
    const parents = {};
    const unassigned = [];
    for (const receiver of peers) {
      if (receiver.id === publisher.id) continue;
      const link = linkMap.get(pairKey(publisher.id, receiver.id));
      if (!link) {
        unassigned.push(receiver.id);
        issues.push(`direct baseline missing link ${publisher.id}-${receiver.id}`);
        continue;
      }
      const direction = directionFor(link, publisher.id, receiver.id);
      const key = `${publisher.id}\u0000${receiver.id}`;
      const used = (linkUsage.get(key) || 0) + publisher.streamBps;
      const safeLinkCapacity = (direction.capacityBps ?? 0) * safetyShare;
      if (used > safeLinkCapacity) {
        unassigned.push(receiver.id);
        issues.push(`direct baseline exceeds link capacity ${publisher.id}->${receiver.id}`);
        continue;
      }
      linkUsage.set(key, used);
      connectionPairs.add(pairKey(publisher.id, receiver.id));
      parents[receiver.id] = publisher.id;
      outgoingBps[publisher.id] += publisher.streamBps;
      incomingBps[receiver.id] += publisher.streamBps;
    }
    routesByPublisher[publisher.id] = { streamBps: publisher.streamBps, parents, unassigned };
    unassignedByPublisher[publisher.id] = unassigned;
  }

  for (const peer of peers) {
    const safeUpload = (peer.uploadBps ?? 0) * safetyShare;
    if (outgoingBps[peer.id] > safeUpload) {
      issues.push(`direct baseline exceeds ${peer.id} upload capacity`);
    }
    if (peer.downloadBps !== undefined
      && incomingBps[peer.id] > (peer.downloadBps ?? 0) * safetyShare) {
      issues.push(`direct baseline exceeds ${peer.id} download capacity`);
    }
  }
  const connectionCounts = Object.fromEntries(peers.map((peer) => [peer.id, 0]));
  for (const pair of connectionPairs) {
    const [a, b] = JSON.parse(pair);
    connectionCounts[a] += 1;
    connectionCounts[b] += 1;
  }
  for (const peer of peers) {
    if (peer.maxConnections != null && connectionCounts[peer.id] > peer.maxConnections) {
      issues.push(`direct baseline exceeds ${peer.id} connection limit`);
    }
  }
  return {
    status: issues.length === 0 && Object.values(unassignedByPublisher).every((ids) => ids.length === 0)
      ? 'feasible' : 'infeasible',
    routesByPublisher,
    unassignedByPublisher,
    outgoingBps,
    incomingBps,
    connectionCounts,
    issues,
  };
}

function planLegacyTree(input, options) {
  const publisher = input.publishers[0];
  if (!publisher || input.peers.length < 2) return null;
  const source = input.peers.find((peer) => peer.id === publisher.id);
  return planTopology({
    source: { id: publisher.id, uploadBps: source.uploadBps },
    peers: input.peers.filter((peer) => peer.id !== publisher.id),
    streamBps: publisher.streamBps,
    options: {
      safetyShare: options.safetyShare,
      maxFanOut: options.maxFanOut ?? 8,
      maxDepth: options.treeMaxDepth ?? 3,
    },
  });
}

function routeSignature(plan) {
  if (!plan) return '';
  return JSON.stringify({
    activeLinks: (plan.activeLinks || []).map(({ a, b }) => pairKey(a, b)).sort(),
    routes: Object.fromEntries(Object.entries(plan.routesByPublisher || {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, route]) => [id, Object.entries(route.parents || {}).sort(([a], [b]) => a.localeCompare(b))])),
  });
}

/**
 * Run a deterministic event/time-series simulation and replan at each tick.
 * It simulates observations, joins/leaves and profile changes; it does not
 * emulate packet delivery, browser congestion control, ICE, or real latency.
 */
export function simulateScenario(scenario) {
  if (!scenario || typeof scenario !== 'object') throw new TypeError('scenario must be an object');
  if (!Array.isArray(scenario.peers) || !Array.isArray(scenario.links)
    || !Array.isArray(scenario.publishers)) {
    throw new TypeError('scenario must provide peers, links, and publishers arrays');
  }
  if (!Number.isInteger(scenario.ticks) || scenario.ticks < 1) {
    throw new TypeError('scenario.ticks must be a positive integer');
  }
  const intervalMs = scenario.intervalMs ?? 1_000;
  const startTimeMs = scenario.startTimeMs ?? 0;
  const seed = scenario.seed ?? 1;
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new TypeError('intervalMs must be positive');
  if (!Number.isFinite(startTimeMs) || startTimeMs < 0) throw new TypeError('startTimeMs must be non-negative');
  if (!Number.isFinite(seed)) throw new TypeError('seed must be finite');
  const noise = scenario.noise || {};
  const normalizedNoise = {
    capacityFraction: noise.capacityFraction ?? 0,
    rttMs: noise.rttMs ?? 0,
    lossRate: noise.lossRate ?? 0,
  };
  if (!Number.isFinite(normalizedNoise.capacityFraction) || normalizedNoise.capacityFraction < 0
    || normalizedNoise.capacityFraction > 1 || !Number.isFinite(normalizedNoise.rttMs)
    || normalizedNoise.rttMs < 0 || !Number.isFinite(normalizedNoise.lossRate)
    || normalizedNoise.lossRate < 0 || normalizedNoise.lossRate > 1) {
    throw new TypeError('noise values are outside supported ranges');
  }

  const random = seededRandom(seed);
  const plannerOptions = {
    mode: 'adaptive',
    safetyShare: scenario.options?.safetyShare ?? 0.75,
    maxDepth: scenario.options?.maxDepth ?? 8,
    maxFanOut: scenario.options?.maxFanOut ?? 8,
  };
  const frames = [];
  let previousSignature = null;

  for (let tick = 0; tick < scenario.ticks; tick += 1) {
    const snapshot = buildSnapshot(scenario, tick, random, normalizedNoise, intervalMs, startTimeMs);
    const telemetry = normalizeTelemetrySnapshot(snapshot, {
      nowMs: snapshot.capturedAtMs,
      maxAgeMs: scenario.maxAgeMs ?? 5_000,
    });
    const activeIds = new Set(telemetry.peers.map((peer) => peer.id));
    const publishers = scenario.publishers.filter((publisher) => activeIds.has(publisher.id));
    const meshInput = {
      peers: telemetry.peers,
      publishers,
      links: telemetry.links,
      options: { ...plannerOptions, mode: 'adaptive' },
    };
    let adaptiveMeshPlan = null;
    let directPlan = null;
    let legacyTreePlan = null;
    if (telemetry.peers.length >= 2 && publishers.length > 0) {
      adaptiveMeshPlan = planBidirectionalMesh(meshInput);
      directPlan = directBaseline(meshInput);
      legacyTreePlan = planLegacyTree(meshInput, {
        safetyShare: plannerOptions.safetyShare,
        maxFanOut: plannerOptions.maxFanOut,
        treeMaxDepth: scenario.options?.treeMaxDepth ?? 3,
      });
    }
    const signature = routeSignature(adaptiveMeshPlan);
    const routeChanged = previousSignature !== null && signature !== previousSignature;
    if (adaptiveMeshPlan) previousSignature = signature;
    frames.push({
      tick,
      timeMs: snapshot.capturedAtMs,
      telemetry,
      plans: {
        direct: directPlan,
        adaptiveMesh: adaptiveMeshPlan,
        legacyTree: legacyTreePlan,
      },
      routeChanged,
    });
  }

  return {
    seed: seed >>> 0,
    intervalMs,
    frames,
    summary: {
      ticks: frames.length,
      adaptiveFeasibleTicks: frames.filter((frame) => frame.plans.adaptiveMesh?.status === 'feasible').length,
      directFeasibleTicks: frames.filter((frame) => frame.plans.direct?.status === 'feasible').length,
      adaptiveRouteChanges: frames.filter((frame) => frame.routeChanged).length,
      stalePeerObservations: frames.reduce((sum, frame) => sum + frame.telemetry.stalePeers.length, 0),
      staleLinkObservations: frames.reduce((sum, frame) => sum + frame.telemetry.staleLinks.length, 0),
    },
  };
}
