# Research review: peer-assisted multicast and WebRTC relaying

This note records what the cited papers contribute to the relay-core design and, just as importantly, what they do **not** establish for this project. The references were selected from `watch-party/docs/ADAPTIVE-RELAY-ARCHITECTURE.md`. The fybrrStream preprint was available as full HTML. The older Narada, NICE, and SplitStream papers were reviewed using searchable paper text/abstracts and bibliographic records because several publisher/university PDF mirrors were inaccessible from this environment; their summaries below are deliberately limited to the reported protocol concepts. Check the original paper before using a detail as a design requirement or reproducing a numerical result.

## 1. fybrrStream (2021): closest WebRTC precedent

**Paper:** Debajyoti Halder, Prashant Kumar, Saksham Bhushan, and Anand M. Baswade, “fybrrStream: A WebRTC based Efficient and Scalable P2P Live Streaming Platform,” arXiv:2105.07558; also published at ICCCN 2021. [arXiv abstract and full HTML](https://arxiv.org/abs/2105.07558) · [HTML full text](https://ar5iv.labs.arxiv.org/html/2105.07558) · [project source](https://github.com/RotonEvan/fybrrstream).

### Mechanism described in the paper

- It separates a **logical full-mesh overlay** used for control/recovery from a **physical tree of WebRTC media paths** used to push audio/video.
- It assigns each peer a score combining estimated upload-to-stream-rate ratio, inverse latency, and active duration divided by failure count. The weights are application-selected and sum to one. The upload ratio also yields a child-slot estimate.
- On joins, the centralized signaling/server-side protocol places strong-capacity peers closer to the source, can promote a stronger joining peer to replace a weaker source child, and otherwise selects a suitable peer with free slots.
- On departure/failure, a best child can replace a departing parent. Auxiliary connections from nearby peers are intended to bridge delivery while the regular tree is repaired.
- The paper describes heartbeat-based failure detection and uses `getStats()` for measurements.

### Evaluation reported by the paper

The paper reports a real-field experiment with 56 students plus the source (57 nodes total) at homes across India, streaming a 1080p, 20-fps video. It compares fybrrStream with fixed binary and quaternary trees. The paper reports mean latency/jitter/PDR of 11 ms / 15 ms / 0.99986 for fybrrStream, 18 ms / 24 ms / 0.99999 for binary, and 4 ms / 46 ms / 0.99923 for quaternary. The authors report average startup delay around 1.56 seconds. These are the paper's results in its test setup, not predictions for this project.

### Critical reading and implications

- It is the strongest direct precedent for a WebRTC media tree and gives concrete join/leave/recovery mechanisms. Our app's explicit peer forwarding is closer to its **physical tree** than to its full hybrid design.
- A score that adds bandwidth ratio, inverse latency, and uptime/failure ratio needs careful normalization and calibration. The expression `active_duration / num_of_failures` is undefined when failures are zero unless the implementation defines a special case. We should not copy the score uncritically.
- The slot equation is a useful first-order model, but upload is variable and the paper's formula alone is not a hard throughput guarantee. Our core should distinguish configured ceilings, measured estimates, safety headroom, and unknown capacity.
- A full logical mesh can have quadratic link/state cost if realized as pairwise peer connections. A recovery mesh should be justified by measured recovery benefit against ICE/CPU/bandwidth/control overhead, rather than adopted by name.
- The field comparison is useful but bounded: one reported group/test setting and two fixed-tree baselines do not establish robustness under arbitrary churn, all NAT types, or broad browser/device conditions. The paper gives a real-world precedent, not a proof of scalability.
- Its centralized signaling entity remains important to topology membership and repair. “P2P media” does not mean “no coordination service.”

**What we adopt as hypotheses:** capacity-aware relay placement, treating join/leave and recovery as first-class algorithms, and measuring startup delay, latency, jitter, delivery ratio, and churn recovery. **What we do not adopt yet:** a full mesh, the paper's uncalibrated scalar score, or its tree policy as a ready-made production algorithm.

## 2. Narada: mesh-first control/topology optimization

**Paper:** Yang-hua Chu, Sanjay G. Rao, and Hui Zhang, “A Case for End System Multicast,” ACM SIGMETRICS 2000; expanded journal treatment in IEEE JSAC 2002. [IEEE JSAC DOI](https://doi.org/10.1109/JSAC.2002.803066) · [title search / paper record](https://scholar.google.com/scholar?q=%22A+Case+for+End+System+Multicast%22).

### Mechanism and evidence

Narada moves multicast group management and forwarding onto end systems. Participants form a connected, redundant overlay mesh and adapt its links using measured end-to-end network behavior. A source-specific distribution tree is then constructed over that mesh; data is not simply flooded through all mesh edges. The paper evaluates overlay quality using metrics such as **relative delay penalty** (overlay path delay relative to direct unicast) and **link stress** (duplicate traffic traversing a physical link).

### Relevance and limits

- The valuable idea is a distinction between a **control/recovery graph** and the **active media tree**, plus explicit measurement of route stretch and redundant transport cost.
- A mesh can offer alternate parents after failure, but every standby edge costs signaling, ICE/DTLS state, browser resources, and potentially bandwidth. The overhead must be part of the objective.
- Narada is not a ready-made WebRTC relay controller: it predates browser WebRTC and its topology maintenance and routing assumptions need translation and fresh testing.
- For our likely small rooms, a full Narada-style overlay could be more expensive than a sparse set of warm backup links. We should test the smallest redundancy that achieves a target recovery time.

## 3. NICE: hierarchical application-layer multicast

**Paper:** Suman Banerjee, Bobby Bhattacharjee, and Christopher Kommareddy, “Scalable Application Layer Multicast,” ACM SIGCOMM 2002 (NICE). [ACM DOI](https://doi.org/10.1145/633025.633045) · [paper record/search](https://scholar.google.com/scholar?q=%22Scalable+Application+Layer+Multicast%22+NICE).

### Mechanism and evidence

NICE organizes members into recursively layered clusters. Cluster sizes are bounded around a parameter `k` (commonly described as `k` through `3k−1`); cluster leaders participate in the next layer. This hierarchy limits how much membership state each node needs and yields a multicast structure with logarithmic hierarchy height under the paper's assumptions. Cluster organization uses network proximity, and membership is maintained through local cluster operations rather than a flat global mesh.

### Relevance and limits

- NICE offers a control-plane scaling pattern if the project grows beyond small groups: hierarchical membership can reduce global state and coordination traffic.
- It does not by itself solve the media-specific problem of heterogeneous sender capacity, one-copy-per-child RTP egress, congestion control, or browser connection limits.
- More layers and leaders can add media-path stretch and create high-impact leader failure points. Its hierarchy should not be equated with “more scalable media” without measuring end-to-end QoE and recovery.
- It is likely future research for membership/control scaling, not the first algorithm to implement for the existing eight-person prototype.

## 4. SplitStream: multiple trees for striped content

**Paper:** Miguel Castro, Peter Druschel, Anne-Marie Kermarrec, Animesh Nandi, Antony Rowstron, and Atul Singh, “SplitStream: High-Bandwidth Multicast in Cooperative Environments,” ACM SOSP 2003. [ACM DOI](https://doi.org/10.1145/945445.945474) · [paper record/search](https://scholar.google.com/scholar?q=%22SplitStream%3A+High-Bandwidth+Multicast+in+Cooperative+Environments%22).

### Mechanism and evidence

SplitStream divides a high-bandwidth content stream into `k` stripes and distributes them over `k` multicast trees built on a structured overlay (Pastry/Scribe). A peer is an interior forwarder in at most one tree and a leaf in the others, spreading forwarding load. Degree limits, push-down/attachment behavior, and a spare-capacity mechanism help place peers and repair orphans. Its evaluation includes large simulation and wide-area PlanetLab experiments as reported by the paper.

### Relevance and limits

- The central lesson is that distributing forwarding burden can require changing the media representation, not just changing a single-stream tree.
- It is not directly applicable to a single encoded screen-share track. To use the idea, we would need independently useful layers/stripes (for example, suitable scalable coding), a receiver reconstruction policy, and tests for synchronization, latency, and partial loss.
- Screen sharing often prioritizes crisp text and low interaction delay; introducing coding/reassembly buffers could offset the bandwidth and resilience benefits.
- This is a later experimental branch, not a requirement for the first relay-core milestone.

## Cross-paper synthesis for this project

| Research idea | Candidate use here | Do not assume |
| --- | --- | --- |
| Capacity-aware tree placement (fybrrStream) | Model upload budgets and bounded child slots; compare depth/quality tradeoffs | Advertised or sampled upload equals enforceable spare capacity |
| Redundant control graph (Narada, fybrrStream) | Maintain a small number of tested backup candidates; measure repair time | A full mesh is cheap or necessary |
| Hierarchical clustering (NICE) | Future control/membership scaling experiments | Control hierarchy automatically improves media QoE |
| Multiple striped trees (SplitStream) | Future option if the media becomes layered/splittable | A single WebRTC track can be load-balanced across trees without codec changes |
| Field/testbed evaluation | Repeatable direct-vs-relay experiments over heterogeneous networks | A successful local browser test proves WAN quality or general scalability |

## Research-derived experiment targets

The initial testbed should report, at minimum:

- feasibility rate and count of viewers left unassigned;
- source and relay RTP egress by interval, plus configured/estimated budgets;
- end-to-end media delay, jitter, packet loss/delivery ratio, decoded-frame rate, and freeze duration;
- join/startup time, time-to-repair after peer failure, and handoff interruption;
- number of peer connections, setup failures, CPU pressure, and route changes;
- direct-route baseline versus relay route under the **same source, encoded rate, participant set, and network profile**.

Report distributions and repetitions (median and tail percentiles, confidence intervals where appropriate), not only a single average. Separate controlled emulation results from real-network observations and state the limitations of each.
