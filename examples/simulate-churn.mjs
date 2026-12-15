import { simulateScenario } from '../src/simulator.mjs';

const result = simulateScenario({
  seed: 2025,
  ticks: 6,
  intervalMs: 1_000,
  maxAgeMs: 2_000,
  noise: { capacityFraction: 0.05, rttMs: 2, lossRate: 0.005 },
  peers: [
    { id: 'host', uploadBps: 2_000_000, relayEligible: false },
    { id: 'relay', uploadBps: 1_500_000, relayEligible: true },
    { id: 'viewer', uploadBps: 0, relayEligible: false, joinTick: 1 },
    { id: 'late-viewer', uploadBps: 0, relayEligible: false, joinTick: 3 },
  ],
  publishers: [{ id: 'host', streamBps: 500_000 }],
  links: [
    {
      a: 'host', b: 'relay', transport: 'direct',
      aToB: { capacityBps: 1_500_000, rttMs: 32, lossRate: 0.001 },
      bToA: { capacityBps: 1_000_000, rttMs: 35, lossRate: 0.001 },
    },
    {
      a: 'relay', b: 'viewer', transport: 'direct',
      aToB: { capacityBps: 1_000_000, rttMs: 24, lossRate: 0.002 },
      bToA: { capacityBps: 800_000, rttMs: 27, lossRate: 0.002 },
      phases: [{ startTick: 4, endTick: 5, state: 'failed' }],
    },
    {
      a: 'relay', b: 'late-viewer', transport: 'turn',
      aToB: { capacityBps: 700_000, rttMs: 90, lossRate: 0.01 },
      bToA: { capacityBps: 600_000, rttMs: 94, lossRate: 0.01 },
    },
    {
      a: 'host', b: 'viewer', transport: 'direct',
      aToB: { capacityBps: 900_000, rttMs: 48, lossRate: 0.003 },
      bToA: { capacityBps: 700_000, rttMs: 50, lossRate: 0.003 },
    },
    {
      a: 'host', b: 'late-viewer', transport: 'unknown',
      aToB: { capacityBps: 700_000, rttMs: 65, lossRate: 0.005 },
      bToA: { capacityBps: 600_000, rttMs: 70, lossRate: 0.005 },
    },
    {
      a: 'viewer', b: 'late-viewer', transport: 'direct',
      aToB: { capacityBps: 500_000, rttMs: 30, lossRate: 0.004 },
      bToA: { capacityBps: 500_000, rttMs: 31, lossRate: 0.004 },
    },
  ],
});

console.log(JSON.stringify({
  summary: result.summary,
  ticks: result.frames.map((frame) => ({
    tick: frame.tick,
    peers: frame.telemetry.peers.length,
    adaptive: frame.plans.adaptiveMesh?.status,
    direct: frame.plans.direct?.status,
    legacyTree: frame.plans.legacyTree?.status,
    routeChanged: frame.routeChanged,
    warnings: frame.telemetry.warnings,
  })),
}, null, 2));
