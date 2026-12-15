import assert from 'assert';
import { normalizeTelemetrySnapshot, validateTelemetrySnapshot } from '../src/telemetry-model.mjs';
import { simulateScenario } from '../src/simulator.mjs';

let passed = 0;
function test(name, run) {
  run();
  passed += 1;
  console.log(`ok telemetry/sim ${passed} - ${name}`);
}

function sampleSnapshot() {
  return {
    schemaVersion: 1,
    capturedAtMs: 1_000,
    peers: [
      { id: 'a', uploadBps: 1_000_000, downloadBps: 2_000_000, relayEligible: true },
      { id: 'b', uploadBps: 500_000, relayEligible: false },
    ],
    links: [{
      a: 'a', b: 'b', state: 'connected', transport: 'direct', observedAtMs: 1_000,
      aToB: { capacityBps: 800_000, rttMs: 24, lossRate: 0.01, jitterMs: 2 },
      bToA: { capacityBps: 400_000, rttMs: 28, lossRate: 0.02, jitterMs: 3 },
    }],
  };
}

test('validates versioned telemetry and retains direction-specific observations', () => {
  const snapshot = sampleSnapshot();
  assert.deepEqual(validateTelemetrySnapshot(snapshot), { valid: true, errors: [] });
  const normalized = normalizeTelemetrySnapshot(snapshot);
  assert.equal(normalized.links.length, 1);
  assert.equal(normalized.links[0].aToB.capacityBps, 800_000);
  assert.equal(normalized.links[0].bToA.rttMs, 28);
  assert.equal(normalized.peers[0].downloadBps, 2_000_000);
});

test('marks stale peer capacity unknown and omits stale or disconnected links', () => {
  const snapshot = sampleSnapshot();
  snapshot.peers[0].uploadObservedAtMs = 700;
  snapshot.links[0].observedAtMs = 700;
  snapshot.links.push({
    a: 'a', b: 'b', state: 'failed', observedAtMs: 1_000,
    aToB: { capacityBps: 0, rttMs: null },
    bToA: { capacityBps: 0, rttMs: null },
  });
  // Duplicate physical pairs are invalid even if one report is failed.
  assert.throws(() => normalizeTelemetrySnapshot(snapshot, { maxAgeMs: 100 }), /duplicate link/);

  const valid = sampleSnapshot();
  valid.peers[0].uploadObservedAtMs = 700;
  valid.links[0].observedAtMs = 700;
  valid.links[0].state = 'failed';
  const normalized = normalizeTelemetrySnapshot(valid, { nowMs: 1_000, maxAgeMs: 100 });
  assert.deepEqual(normalized.stalePeers, ['a']);
  assert.equal(normalized.peers[0].uploadBps, null);
  assert.deepEqual(normalized.staleLinks, []);
  assert.equal(normalized.links.length, 0);
  assert.ok(normalized.warnings.some((warning) => warning.includes('failed link')));
});

test('rejects invalid snapshots and future observation times', () => {
  const malformed = sampleSnapshot();
  malformed.links[0].aToB.lossRate = 1.5;
  assert.equal(validateTelemetrySnapshot(malformed).valid, false);
  assert.throws(() => normalizeTelemetrySnapshot(malformed), /lossRate/);

  const future = sampleSnapshot();
  future.peers[0].uploadObservedAtMs = 1_500;
  assert.throws(() => normalizeTelemetrySnapshot(future, { nowMs: 1_000 }), /future/);
});

function sampleScenario() {
  return {
    seed: 43,
    ticks: 4,
    intervalMs: 1_000,
    startTimeMs: 10_000,
    maxAgeMs: 500,
    noise: { capacityFraction: 0.05, rttMs: 2, lossRate: 0.005 },
    peers: [
      { id: 'source', uploadBps: 1_000_000, relayEligible: false },
      { id: 'relay', uploadBps: 1_000_000, relayEligible: true },
      { id: 'viewer', uploadBps: 0, relayEligible: false, joinTick: 1 },
    ],
    publishers: [{ id: 'source', streamBps: 300_000 }],
    links: [
      {
        a: 'source', b: 'relay',
        aToB: { capacityBps: 700_000, rttMs: 30 },
        bToA: { capacityBps: 700_000, rttMs: 32 },
      },
      {
        a: 'relay', b: 'viewer',
        aToB: { capacityBps: 700_000, rttMs: 24 },
        bToA: { capacityBps: 700_000, rttMs: 25 },
        phases: [{ startTick: 2, endTick: 3, observedAgeMs: 2_000 }],
      },
    ],
  };
}

test('simulates joins, stale reports, and per-tick topology replanning deterministically', () => {
  const first = simulateScenario(sampleScenario());
  const second = simulateScenario(sampleScenario());
  assert.deepEqual(first, second);
  assert.equal(first.frames.length, 4);
  assert.equal(first.frames[0].telemetry.peers.length, 2);
  assert.equal(first.frames[1].telemetry.peers.length, 3);
  assert.equal(first.frames[1].plans.adaptiveMesh.status, 'feasible');
  assert.equal(first.frames[2].plans.adaptiveMesh.status, 'infeasible');
  assert.deepEqual(first.frames[2].telemetry.staleLinks, ['relay-viewer']);
  assert.equal(first.frames[3].plans.adaptiveMesh.status, 'feasible');
  assert.ok(first.summary.staleLinkObservations > 0);
  assert.ok(first.summary.adaptiveRouteChanges > 0);
});

test('supports relay loss and reports direct versus adaptive feasibility', () => {
  const scenario = sampleScenario();
  scenario.ticks = 3;
  scenario.peers[2].joinTick = 0;
  scenario.links[1].phases = [{ startTick: 1, endTick: 2, state: 'failed' }];
  const result = simulateScenario(scenario);
  assert.equal(result.frames[1].plans.adaptiveMesh.status, 'infeasible');
  assert.equal(result.frames[1].plans.direct.status, 'infeasible');
  assert.equal(result.frames[2].plans.adaptiveMesh.status, 'feasible');
});

console.log(`${passed} telemetry/simulator test groups passed`);
