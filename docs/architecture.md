# Architecture and first algorithm contract

## Boundary

The core is an ordinary deterministic function over a snapshot of peer metadata:

```text
normalized observations + policy constraints -> proposed connection/route plan + feasibility report
```

The core must not read browser state, own timers, open WebRTC connections, send signaling messages, or apply a route. Those responsibilities belong to future adapters/harnesses. This keeps planner tests reproducible and makes algorithm outputs reviewable before any media edge changes.

## Data contract (v0)

- `source.id`: unique source identifier.
- `source.uploadBps`: estimated available source upload budget; unknown is represented as `null` and therefore has zero safe slots.
- `peers[]`: unique `id`, `relayEligible` consent gate, optional estimated `uploadBps`, `stability` in `[0,1]`, and `rttMs` for deterministic tie-breaking.
- `streamBps`: positive conservative rate estimate for one forwarded stream copy.
- `options.safetyShare`: placement headroom fraction, default `0.75`.
- `options.maxFanOut`: per-node maximum child count, default `8`.
- `options.maxDepth`: maximum source-to-peer edge count, default `3`.

`uploadBps` and `streamBps` are model inputs, not transport guarantees. For a changing screen stream, `streamBps` should be chosen from an explicit estimator (for example a moving upper percentile) rather than one arbitrary stats sample. Input provenance/freshness will become explicit in a later telemetry contract.

## v0 planner

1. Compute conservative child slots `min(maxFanOut, floor(safetyShare × availableUploadBps / streamBps))`.
2. Give no forwarding slots to peers that did not opt in.
3. Place eligible peers with positive capacity before leaves, deterministically ordered by slots, stability, RTT, then id.
4. For each peer, choose an already placed parent with remaining slots and remaining depth. Prefer shallower parents, then lower utilization, then stable ID ordering.
5. Return explicit `feasible`/`infeasible`, parent assignments, capacity estimates, per-node expected egress, depth, and unassigned peers.
6. Run independent validation against the constraints; tests exercise both produced and deliberately invalid topologies.

This policy is intentionally a **greedy baseline**. It is not claimed to minimize source upload, end-to-end delay, churn risk, or fairness globally. In particular, feasibility under this model is not proof of achievable WebRTC throughput. The next planner experiments should compare alternative objectives against the same seeded scenarios rather than quietly changing the baseline.

## Invariants

For a feasible plan:

- every participant appears exactly once as a child;
- every path terminates at the source, with no cycle;
- a non-consenting participant never forwards;
- each node's child count is at most its conservative slot count and configured fan-out;
- no path exceeds `maxDepth`;
- the planner never labels an incomplete placement as feasible.

For an infeasible plan, the core reports unassigned participants rather than exceeding modeled capacity. A future adapter may choose an explicit product-level fallback; the algorithm core will not hide it.

## Bidirectional mesh extension

`src/mesh-planner.mjs` adds `planBidirectionalMesh()` and `validateBidirectionalMesh()` without changing the original single-source tree API. Its input contains peers, per-publisher stream rates, and measured pair links. Each pair is a bidirectional connection with separately modeled A-to-B and B-to-A capacity and RTT. `mode: "full"` requests every peer pair; `mode: "adaptive"` activates the links needed by the selected per-publisher trees while honoring connection limits.

The planner reserves each peer's upload, modeled download, and each directed link's capacity across publishers. A publisher originates its own stream; an intermediate peer forwards it only with explicit relay consent. Delay ranking uses directional `oneWayMs` when supplied and otherwise `rttMs / 2` as a rough ranking proxy. The placement is greedy and publisher reservations are sequential, so `infeasible` means this heuristic could not fit the snapshot—not necessarily that no possible routing exists.

`src/telemetry-model.mjs` defines a versioned observation boundary and marks stale upload data unknown while omitting stale or disconnected links. `src/simulator.mjs` generates seeded snapshot series (joins/leaves, metric phases, failures, stale samples, optional measurement noise) and compares planner feasibility and route changes. It does not simulate packet delivery, congestion control, browser media pipelines, or ICE behavior.

This is still a plan, not a WebRTC implementation. A future adapter must gather real measurements, negotiate the full-duplex peer connections, and apply route changes safely. No planner can promise near-zero network latency.

## Planned modules

```text
src/
  planner.mjs             pure single-source placement baseline and validator
  mesh-planner.mjs        pure bidirectional link and per-publisher route planner
  telemetry-model.mjs     versioned snapshot validation and freshness normalization
  simulator.mjs           seeded observation-series and planner comparison harness
  capacity-estimator.mjs  future time-aware capacity estimate
  controller.mjs          future pressure/recovery state machine
  transition-model.mjs    future make-before-break and ack/timeout policy
  simulator/               future deterministic event-driven network model
tests/
  run.mjs                  dependency-free contract/property-style tests
```

Keep planner, estimator, controller, transition policy, and WebRTC adapter separate. An estimator answers “what capacity is plausible?”; the planner answers “what topology fits this snapshot?”; the controller answers “should we change now?”; the transition policy answers “how do we avoid a media gap while applying it?”
