import assert from 'assert';
import { planTopology, validateTopology } from '../src/planner.mjs';

let passed = 0;
function test(name, run) {
  run();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function baseInput(overrides = {}) {
  return {
    source: { id: 'source', uploadBps: 4_000_000 },
    peers: [
      { id: 'relay-a', uploadBps: 4_000_000, relayEligible: true, stability: 0.9, rttMs: 30 },
      { id: 'relay-b', uploadBps: 2_000_000, relayEligible: true, stability: 0.8, rttMs: 40 },
      { id: 'viewer-a', uploadBps: 0, relayEligible: false },
      { id: 'viewer-b', uploadBps: 0, relayEligible: false },
    ],
    streamBps: 1_000_000,
    options: { safetyShare: 0.75, maxFanOut: 8, maxDepth: 3 },
    ...overrides,
  };
}

test('builds a feasible tree within conservative per-node upload slots', () => {
  const input = baseInput();
  const plan = planTopology(input);
  assert.strictEqual(plan.status, 'feasible');
  assert.deepStrictEqual(plan.unassigned, []);
  assert.strictEqual(plan.capacities.source, 3);
  assert.ok(plan.relayPeerIds.includes('relay-a'));
  assert.ok(validateTopology(input, plan).valid);
  assert.ok(plan.metrics.maxDepthUsed <= input.options.maxDepth);
  for (const [peerId, sentBps] of Object.entries(plan.outgoingBps)) {
    assert.ok(sentBps <= plan.capacities[peerId] * input.streamBps);
  }
});

test('relay consent is a hard constraint, not a planner preference', () => {
  const input = baseInput({
    source: { id: 'source', uploadBps: 2_000_000 },
    peers: [
      { id: 'not-consenting', uploadBps: 20_000_000, relayEligible: false },
      { id: 'viewer', uploadBps: 0, relayEligible: false },
    ],
  });
  const plan = planTopology(input);
  assert.strictEqual(plan.status, 'infeasible');
  assert.deepStrictEqual(plan.relayPeerIds, []);
  assert.deepStrictEqual(plan.unassigned, ['viewer']);
  assert.strictEqual(plan.parents['not-consenting'], 'source');
  assert.strictEqual(plan.capacities['not-consenting'], 0);
});

test('maximum depth one produces direct-only routes', () => {
  const input = baseInput({
    source: { id: 'source', uploadBps: 8_000_000 },
    options: { safetyShare: 0.75, maxFanOut: 8, maxDepth: 1 },
  });
  const plan = planTopology(input);
  assert.strictEqual(plan.status, 'feasible');
  assert.ok(Object.values(plan.parents).every((parentId) => parentId === 'source'));
  assert.strictEqual(plan.metrics.maxDepthUsed, 1);
  assert.deepStrictEqual(plan.relayPeerIds, []);
});

test('reports infeasible capacity instead of oversubscribing a node', () => {
  const input = baseInput({
    source: { id: 'source', uploadBps: 2_000_000 },
    peers: [
      { id: 'viewer-a', uploadBps: 0, relayEligible: false },
      { id: 'viewer-b', uploadBps: 0, relayEligible: false },
    ],
  });
  const plan = planTopology(input);
  assert.strictEqual(plan.status, 'infeasible');
  assert.deepStrictEqual(plan.unassigned, ['viewer-b']);
  assert.strictEqual(plan.metrics.rootBranches, 1);
  assert.ok(plan.outgoingBps.source <= input.source.uploadBps * input.options.safetyShare);
});

test('validator rejects cycles, disconnected nodes, and non-consenting forwarders', () => {
  const input = baseInput({
    source: { id: 'source', uploadBps: 20_000_000 },
    peers: [
      { id: 'a', uploadBps: 20_000_000, relayEligible: true },
      { id: 'b', uploadBps: 20_000_000, relayEligible: false },
    ],
  });
  const cycle = validateTopology(input, { rootPeerId: 'source', parents: { a: 'b', b: 'a' } });
  assert.strictEqual(cycle.valid, false);
  assert.ok(cycle.errors.some((error) => error.includes('cycle')));
  const disconnected = validateTopology(input, {
    rootPeerId: 'source', parents: { a: 'missing-parent', b: 'a' },
  });
  assert.ok(disconnected.errors.some((error) => error.includes('unknown parent')));
  assert.ok(disconnected.errors.some((error) => error.includes('not connected')));

  const unauthorizedInput = baseInput({
    source: { id: 'source', uploadBps: 20_000_000 },
    peers: [
      { id: 'a', uploadBps: 20_000_000, relayEligible: false },
      { id: 'b', uploadBps: 20_000_000, relayEligible: true },
    ],
  });
  const unauthorized = validateTopology(unauthorizedInput, {
    rootPeerId: 'source', parents: { a: 'source', b: 'a' },
  });
  assert.strictEqual(unauthorized.valid, false);
  assert.ok(unauthorized.errors.some((error) => error.includes('without relay eligibility')));
  const wrongRoot = validateTopology(unauthorizedInput, {
    rootPeerId: 'other', parents: { a: 'source', b: 'a' },
  });
  assert.ok(wrongRoot.errors.some((error) => error.includes('root does not match')));
});

test('rejects malformed or ambiguous planner inputs', () => {
  assert.throws(() => planTopology(baseInput({ streamBps: 0 })), /streamBps/);
  assert.throws(() => planTopology(baseInput({
    peers: [{ id: 'source', uploadBps: 1, relayEligible: true }],
  })), /duplicate peer id/);
  assert.throws(() => planTopology(baseInput({ options: { safetyShare: 0 } })), /safetyShare/);
});

test('deterministic generated cases preserve all feasibility invariants', () => {
  let seed = 0x5eed1234;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  for (let trial = 0; trial < 250; trial += 1) {
    const count = Math.floor(random() * 18);
    const peers = Array.from({ length: count }, (_unused, index) => ({
      id: `p-${index}`,
      uploadBps: Math.floor(random() * 8_000_000),
      relayEligible: random() > 0.25,
      stability: random(),
      rttMs: Math.floor(random() * 250),
    }));
    const input = {
      source: { id: 'root', uploadBps: Math.floor(random() * 12_000_000) },
      peers,
      streamBps: 300_000 + Math.floor(random() * 1_700_000),
      options: {
        safetyShare: 0.65 + random() * 0.25,
        maxFanOut: 1 + Math.floor(random() * 6),
        maxDepth: 1 + Math.floor(random() * 5),
      },
    };
    const first = planTopology(input);
    const second = planTopology(input);
    assert.deepStrictEqual(first, second, `trial ${trial} must be deterministic`);
    if (first.status === 'feasible') {
      assert.deepStrictEqual(first.unassigned, []);
      assert.deepStrictEqual(validateTopology(input, first), { valid: true, errors: [] });
      for (const [peerId, outgoingBps] of Object.entries(first.outgoingBps)) {
        assert.ok(outgoingBps <= first.capacities[peerId] * input.streamBps, `capacity exceeded for ${peerId}`);
      }
    } else {
      assert.ok(first.unassigned.length > 0);
    }
  }
});

console.log(`${passed} test groups passed`);
