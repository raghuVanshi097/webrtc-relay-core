import { planTopology, validateTopology } from '../src/planner.mjs';

const input = {
  source: { id: 'host', uploadBps: 4_000_000 },
  streamBps: 900_000,
  peers: [
    { id: 'relay-east', uploadBps: 3_000_000, relayEligible: true, stability: 0.9, rttMs: 42 },
    { id: 'relay-west', uploadBps: 2_500_000, relayEligible: true, stability: 0.8, rttMs: 55 },
    { id: 'viewer-1', uploadBps: 0, relayEligible: false },
    { id: 'viewer-2', uploadBps: 0, relayEligible: false },
    { id: 'viewer-3', uploadBps: 0, relayEligible: false },
  ],
  options: { safetyShare: 0.75, maxFanOut: 4, maxDepth: 2 },
};

const plan = planTopology(input);
const validation = validateTopology(input, plan);
console.log(JSON.stringify({ plan, validation }, null, 2));
if (!validation.valid) process.exitCode = 1;
