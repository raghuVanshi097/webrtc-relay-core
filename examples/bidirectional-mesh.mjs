import { planBidirectionalMesh, validateBidirectionalMesh } from '../src/mesh-planner.mjs';

const input = {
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
  // One measured connection per pair; traffic can flow in both directions,
  // with independent capacity and RTT observations for each direction.
  links: [
    {
      a: 'alice', b: 'bob',
      aToB: { capacityBps: 1_000_000, rttMs: 30 },
      bToA: { capacityBps: 900_000, rttMs: 32 },
    },
    {
      a: 'alice', b: 'cara',
      aToB: { capacityBps: 1_000_000, rttMs: 50 },
      bToA: { capacityBps: 1_000_000, rttMs: 48 },
    },
    {
      a: 'bob', b: 'cara',
      aToB: { capacityBps: 1_000_000, rttMs: 35 },
      bToA: { capacityBps: 1_000_000, rttMs: 36 },
    },
  ],
  options: { mode: 'full', safetyShare: 0.75, maxDepth: 3 },
};

const plan = planBidirectionalMesh(input);
const validation = validateBidirectionalMesh(input, plan);
console.log(JSON.stringify({ plan, validation }, null, 2));
if (!validation.valid) process.exitCode = 1;
