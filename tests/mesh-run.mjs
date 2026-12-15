import assert from 'assert';
import { planBidirectionalMesh, validateBidirectionalMesh } from '../src/mesh-planner.mjs';

let passed = 0;
function test(name, run) {
  run();
  passed += 1;
  console.log(`ok mesh ${passed} - ${name}`);
}

function link(a, b, options = {}) {
  const { aToB = {}, bToA = {} } = options;
  return {
    a,
    b,
    aToB: { capacityBps: 1_000_000, rttMs: 40, ...aToB },
    bToA: { capacityBps: 1_000_000, rttMs: 40, ...bToA },
  };
}

function fullThreePeerInput() {
  return {
    peers: [
      { id: 'alice', uploadBps: 1_200_000, relayEligible: true },
      { id: 'bob', uploadBps: 1_200_000, relayEligible: true },
      { id: 'cara', uploadBps: 1_200_000, relayEligible: true },
    ],
    publishers: [
      { id: 'alice', streamBps: 400_000 },
      { id: 'bob', streamBps: 400_000 },
      { id: 'cara', streamBps: 400_000 },
    ],
    links: [
      link('alice', 'bob', { aToB: { rttMs: 30 }, bToA: { rttMs: 32 } }),
      link('alice', 'cara', { aToB: { rttMs: 50 }, bToA: { rttMs: 48 } }),
      link('bob', 'cara', { aToB: { rttMs: 35 }, bToA: { rttMs: 36 } }),
    ],
    options: { mode: 'full', safetyShare: 0.75, maxDepth: 3 },
  };
}

test('creates a complete bidirectional connection graph and per-publisher routes', () => {
  const input = fullThreePeerInput();
  const plan = planBidirectionalMesh(input);
  assert.equal(plan.status, 'feasible');
  assert.equal(plan.activeLinks.length, 3);
  assert.deepEqual(plan.connectionCounts, { alice: 2, bob: 2, cara: 2 });
  for (const publisher of input.publishers) {
    const route = plan.routesByPublisher[publisher.id];
    assert.equal(Object.keys(route.parents).length, 2);
    assert.deepEqual(route.unassigned, []);
    assert.ok(Object.values(route.parents).every((parentId) => parentId === publisher.id));
  }
  assert.deepEqual(validateBidirectionalMesh(input, plan), { valid: true, errors: [] });
});

test('adaptive mesh relays a stream over a low-hop measured path', () => {
  const input = {
    peers: [
      { id: 'source', uploadBps: 600_000, relayEligible: false, maxConnections: 1 },
      { id: 'relay', uploadBps: 600_000, relayEligible: true, maxConnections: 2 },
      { id: 'viewer', uploadBps: 0, relayEligible: false, maxConnections: 1 },
    ],
    publishers: [{ id: 'source', streamBps: 400_000 }],
    links: [link('source', 'relay'), link('relay', 'viewer')],
    options: { mode: 'adaptive', safetyShare: 0.75, maxDepth: 2 },
  };
  const plan = planBidirectionalMesh(input);
  assert.equal(plan.status, 'feasible');
  assert.deepEqual(plan.routesByPublisher.source.parents, { relay: 'source', viewer: 'relay' });
  assert.deepEqual(plan.activeLinks.map(({ a, b }) => [a, b]), [['source', 'relay'], ['relay', 'viewer']]);
  assert.deepEqual(validateBidirectionalMesh(input, plan), { valid: true, errors: [] });
});

test('does not forward another peer’s stream without relay consent', () => {
  const input = {
    peers: [
      { id: 'source', uploadBps: 1_000_000 },
      { id: 'no-consent', uploadBps: 1_000_000, relayEligible: false },
      { id: 'viewer', uploadBps: 0 },
    ],
    publishers: [{ id: 'source', streamBps: 300_000 }],
    links: [link('source', 'no-consent'), link('no-consent', 'viewer')],
    options: { mode: 'adaptive' },
  };
  const plan = planBidirectionalMesh(input);
  assert.equal(plan.status, 'infeasible');
  assert.deepEqual(plan.unassignedByPublisher.source, ['viewer']);
  assert.deepEqual(validateBidirectionalMesh(input, plan).valid, false);
});

test('respects direction-specific link capacity and connection limits', () => {
  const input = {
    peers: [
      { id: 'a', uploadBps: 1_000_000, relayEligible: true, maxConnections: 1 },
      { id: 'b', uploadBps: 1_000_000, relayEligible: true, maxConnections: 1 },
      { id: 'c', uploadBps: 1_000_000, relayEligible: true, maxConnections: 1 },
    ],
    publishers: [{ id: 'a', streamBps: 400_000 }],
    links: [
      link('a', 'b', { aToB: { capacityBps: 100_000 } }),
      link('a', 'c'),
      link('b', 'c'),
    ],
    options: { mode: 'full', safetyShare: 0.75 },
  };
  const plan = planBidirectionalMesh(input);
  assert.equal(plan.status, 'infeasible');
  assert.ok(plan.unassignedByPublisher.a.length > 0);
  assert.ok(plan.issues.some((issue) => issue.includes('connection limit')));
});

test('respects aggregate receiver download capacity across publishers', () => {
  const input = {
    peers: [
      { id: 'a', uploadBps: 1_000_000, downloadBps: 400_000, relayEligible: true },
      { id: 'b', uploadBps: 1_000_000, downloadBps: 400_000, relayEligible: true },
    ],
    publishers: [
      { id: 'a', streamBps: 400_000 },
      { id: 'b', streamBps: 400_000 },
    ],
    links: [link('a', 'b')],
    options: { mode: 'full', safetyShare: 0.75 },
  };
  const plan = planBidirectionalMesh(input);
  assert.equal(plan.status, 'infeasible');
  assert.deepEqual(plan.unassignedByPublisher.a, ['b']);
  assert.deepEqual(plan.unassignedByPublisher.b, ['a']);
  assert.deepEqual(validateBidirectionalMesh(input, plan).valid, false);
});

test('validator rejects a route that uses an inactive edge', () => {
  const input = fullThreePeerInput();
  const plan = planBidirectionalMesh(input);
  plan.activeLinks = [];
  const validation = validateBidirectionalMesh(input, plan);
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some((error) => error.includes('inactive link')));
});

test('rejects malformed peer, stream, and link inputs', () => {
  const input = fullThreePeerInput();
  assert.throws(() => planBidirectionalMesh({ ...input, peers: [] }), /at least two peers/);
  assert.throws(() => planBidirectionalMesh({ ...input, publishers: [{ id: 'missing', streamBps: 1 }] }), /must identify a peer/);
  assert.throws(() => planBidirectionalMesh({ ...input, links: [input.links[0], input.links[0]] }), /duplicate peer link/);
});

console.log(`${passed} mesh test groups passed`);
