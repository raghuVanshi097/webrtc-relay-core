# WebRTC Relay Core

An app-independent research and testbed project for capacity-aware peer-relay topology algorithms. This repository intentionally contains **no screen-sharing product, call UI, signaling service, or media application**. The first implementation is a deterministic bounded-fan-out tree-planning baseline; it is not yet a production WebRTC controller.

## Why this repository exists

The `watch-party` prototype mixes browser UI, Trystero/WebRTC integration, telemetry, adaptive-capacity heuristics, and route application in one application. This project gives the routing logic a pure input/output boundary so we can reason about it, test invariants, simulate difficult conditions, and compare algorithm versions independently of the app.

## Current baseline

`planTopology(input)` in [`src/planner.mjs`](src/planner.mjs) builds a rooted tree from:

- a source's estimated available upload budget;
- each peer's relay consent and estimated available upload budget;
- an explicitly supplied stream bitrate estimate;
- a safety share, maximum fan-out, and maximum depth.

It returns parent assignments, forwarding peers, estimated egress, and peers that could not be placed. Capacity is conservatively converted to child slots as `floor(safetyShare × uploadBps / streamBps)`. Relay-capable peers are placed before leaves, using deterministic greedy selection. `validateTopology()` independently checks membership, connectivity, cycles, consent, fan-out/capacity, and depth constraints. Run [`examples/small-room.mjs`](examples/small-room.mjs) to see a complete input/output example.

This is a **baseline heuristic**, not an optimal planner. It does not yet model per-edge loss/RTT, bitrate adaptation, churn probability, fairness, stale/noisy telemetry, route-change cost, or WebRTC setup/ICE behavior. A feasible result is only feasible under the supplied capacity and bitrate assumptions; browser congestion control and other household traffic can invalidate those assumptions.

## Run

Requires Node.js 14.4 or newer; there are no runtime or development dependencies.

```sh
npm test
npm run check
node examples/small-room.mjs
```

## Design principles

1. Keep the algorithm pure and deterministic: no DOM, timers, WebRTC objects, signaling SDKs, or network calls in `src/`.
2. Separate hard constraints (consent, bounded degree/depth, connectivity) from soft preferences (latency, stability, fairness).
3. Treat peer capacity as uncertain and time-varying. A configured cap is a placement ceiling, not a rate limiter.
4. Return explicit infeasibility instead of silently exceeding a budget or pretending every viewer is served.
5. Measure quality from delivery outcomes, not just route shape or controller status.
6. State every experimental assumption and retain the direct-delivery baseline.

## Planned work

- Add deterministic, seeded time-series simulations for bandwidth changes, stale reports, joining/leaving peers, relay loss, and route transitions.
- Compare direct delivery, the current app heuristic, and this planner under identical traffic/network profiles.
- Add property-based topology tests and independent safety-invariant checks.
- Introduce time-aware capacity estimation and a quality-aware objective only after defining measurable metrics and baselines.
- Add a headless WebRTC test adapter after the pure model is validated. It will be a test harness, not a user-facing app.
- Validate the resulting design on separate physical networks before claiming real-world improvement.

## Research review

See [`docs/research-review.md`](docs/research-review.md) for paper notes, source links, limitations, and design implications. The project keeps summaries and citations rather than redistributing copyrighted papers.
