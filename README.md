# WebRTC Relay Core

An app-independent research and testbed project for capacity-aware WebRTC peer topologies. This repository intentionally contains **no screen-sharing product, call UI, signaling service, or media application**. It contains pure planners for a one-way relay tree and a measured bidirectional connection mesh; neither planner establishes or controls real WebRTC connections.

## Why this repository exists

The `watch-party` prototype mixes browser UI, Trystero/WebRTC integration, telemetry, adaptive-capacity heuristics, and route application in one application. This project gives the routing logic a pure input/output boundary so we can reason about it, test invariants, simulate difficult conditions, and compare algorithm versions independently of the app.

## Current baseline

`planTopology(input)` in [`src/planner.mjs`](src/planner.mjs) builds a rooted tree from:

- a source's estimated available upload budget;
- each peer's relay consent and estimated available upload budget;
- an explicitly supplied stream bitrate estimate;
- a safety share, maximum fan-out, and maximum depth.

It returns parent assignments, forwarding peers, estimated egress, and peers that could not be placed. Capacity is conservatively converted to child slots as `floor(safetyShare × uploadBps / streamBps)`. Relay-capable peers are placed before leaves, using deterministic greedy selection. `validateTopology()` independently checks membership, connectivity, cycles, consent, fan-out/capacity, and depth constraints. Run [`examples/small-room.mjs`](examples/small-room.mjs) to see a complete input/output example.

This is a **baseline heuristic**, not an optimal planner. It does not model bitrate adaptation, churn probability, fairness, stale/noisy telemetry, route-change cost, or WebRTC setup/ICE behavior. A feasible result is only feasible under the supplied capacity and bitrate assumptions; browser congestion control and other household traffic can invalidate those assumptions.

## Bidirectional mesh planner

`planBidirectionalMesh(input)` in [`src/mesh-planner.mjs`](src/mesh-planner.mjs) plans bidirectional peer connections and one forwarding tree per publisher. Each measured peer-pair link has separate A-to-B and B-to-A capacity and RTT observations. Publishers may have different stream bitrates. The planner reserves peer upload, modeled peer download, and per-direction link capacity across publishers, respects relay consent and connection limits, and returns explicit unassigned peers when a stream cannot reach everyone.

- `options.mode: "full"` requests a connection for every peer pair. The input must include every measured pair and peer connection limits must accommodate the complete graph.
- `options.mode: "adaptive"` activates a subset of measured links needed by the stream trees, subject to connection limits.
- Each publisher's route is a directed tree, even though its underlying peer connections are bidirectional. Relaying another peer's stream requires `relayEligible: true`; a publisher can always send its own stream.
- For ranking route delay, the planner uses a supplied directional `oneWayMs`, or `rttMs / 2` as an explicitly approximate proxy. This is not a one-way latency guarantee.

The algorithm is a deterministic greedy planner, not a global optimizer. It does not collect measurements, signal peers, establish ICE, or apply topology changes. Run [`examples/bidirectional-mesh.mjs`](examples/bidirectional-mesh.mjs) for a complete-graph example, and [`tests/mesh-run.mjs`](tests/mesh-run.mjs) for mesh invariants.

## Telemetry contract and simulator

[`src/telemetry-model.mjs`](src/telemetry-model.mjs) validates version-1 observations and normalizes them for the planners. Snapshots include a capture time, per-peer upload/download estimates, and per-link state, transport type, age, and separate directional metrics. Stale upload estimates become `null`; stale or non-connected links are omitted with warnings. Missing download capacity is left unmodeled, while an explicit `null` is treated as unknown/zero by the mesh planner.

[`src/simulator.mjs`](src/simulator.mjs) generates seeded, repeatable time-series snapshots with peer joins/leaves, capacity/RTT changes, failed links, stale reports, and optional bounded measurement noise. It replans each tick and reports adaptive-mesh, direct-delivery, and legacy-tree feasibility plus route changes. This is a **planner/input simulator**, not packet-level network emulation: it cannot predict real congestion control, media quality, ICE success, or one-way latency. See [`examples/simulate-churn.mjs`](examples/simulate-churn.mjs) and [`tests/telemetry-sim-run.mjs`](tests/telemetry-sim-run.mjs).

## Run

Requires Node.js 14.4 or newer; there are no runtime or development dependencies.

```sh
npm test
npm run check
node examples/small-room.mjs
node examples/bidirectional-mesh.mjs
node examples/simulate-churn.mjs
```

## Design principles

1. Keep the algorithm pure and deterministic: no DOM, timers, WebRTC objects, signaling SDKs, or network calls in `src/`.
2. Separate hard constraints (consent, bounded degree/depth, connectivity) from soft preferences (latency, stability, fairness).
3. Treat peer capacity as uncertain and time-varying. A configured cap is a placement ceiling, not a rate limiter.
4. Return explicit infeasibility instead of silently exceeding a budget or pretending every viewer is served.
5. Measure quality from delivery outcomes, not just route shape or controller status.
6. State every experimental assumption and retain the direct-delivery baseline.

## Planned work

- Expand seeded time-series simulation and compare direct delivery, the current app heuristic, and this planner under identical traffic/network profiles, including realistic packet/network behavior.
- Add property-based topology tests and independent safety-invariant checks.
- Introduce time-aware capacity estimation and a quality-aware objective only after defining measurable metrics and baselines.
- Add a headless WebRTC test adapter after the pure model is validated. It will be a test harness, not a user-facing app.
- Validate the resulting design on separate physical networks before claiming real-world improvement.

## Research review

See [`docs/research-review.md`](docs/research-review.md) for paper notes, source links, limitations, and design implications. The project keeps summaries and citations rather than redistributing copyrighted papers.
