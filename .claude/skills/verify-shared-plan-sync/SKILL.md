---
name: verify-shared-plan-sync
description: Model-check the Shared Plan sync membership fence (a removed or reinstated member's edits) with TLA+/TLC. Use when a change touches Shared Plan membership revoke or reinstate, the PlanSyncObject frame path (webSocketMessage, validateCandidateForAuthority, the actor_registry binding), preparePlanActorAuthorities, plan-sync authority reads, the sync upgrade or bootstrap routes, or the iOS offline-edit authority and reinstatement rebuild; or when asked whether removed members can still get edits into a plan.
---

# Verify the Shared Plan membership fence

A TLA+ model, `verification/shared-plan-sync/MembershipFence.tla`, checks every
order of steps between the plan owner, D1, the plan's Durable Object
(`PlanSyncObject`), and one member's iPhone, within the bounds below. Run it
whenever a change touches the covered code in the table at the end.

## The property

- **Property.** An edit reaches the server's canonical plan document only if
  the member was active when the edit was authored, and only under the
  membership generation whose hello gave the replica the authority that the
  edit was made under.
- **Harm when it breaks.** Edits that a removed member makes while removed
  become part of everyone's plan and fan out as notifications, which defeats
  the owner's removal.

Two invariants state it:

- `RevokedEditsNeverAdmitted`: no edit authored while D1 said the member was
  revoked is ever in `plan_document`.
- `ReplicaGenerationBinding`: the rule in the umbrella repo's `AGENTS.md`
  (Shared Plans): "Bind every Automerge actor/replica to the member's current
  membership generation. Revocation permanently tombstones that actor
  generation; reinstatement uses a fresh actor binding". An edit is admitted
  only under the `notification_epoch` of the hello that granted the authority
  it was made under.

`NoEditEverAdmitted` is a sanity check that must fail. It proves that the
model can admit edits, so a pass is not vacuous.

### Why this property

The candidates were: no loss of a committed local edit across response loss,
reconnect, and retry; ack only after a durable commit; receipt replay never
re-applies; and this fence. The first three rest on local, ordered code with
direct tests: the ack is sent after `transactionSync` in the same function,
pending operation IDs clear only after `acknowledgedHeadProof` shows that the
server heads contain the local heads, and Automerge never applies a change
twice. The fence depends on two databases that change independently (D1 and
the Durable Object), on an `await` between every D1 read, on a device that
edits offline without knowing D1's state, and on a revoke and a reinstate
that can land between any two of those steps. Tests reach only single
interleavings of it (`tests/plan-sync-membership-fence.test.ts` replays the
paths that this model found, one each). A break is a privacy and authority
failure that users cannot see or undo.

### Tool

TLA+ with TLC `v1.7.4` (`tla2tools.jar`, SHA-256
`936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`), Java 11
or later. The question is whether events can happen in a bad order across
three parties, which is a model checker's question. `run.sh` downloads the jar
to `~/.cache/cominavi-tla/v1.7.4/` (outside git) and checks its SHA-256 on
every run.

## Finding F1 (fixed for clients that present the generation)

Before commit `68deee8b09fbb93fa54de271ec33bd1b75a286bb` (session generation
fence), `preparePlanActorAuthorities` bound any actor and replica with no
`actor_registry` row to the member's **current** `notificationEpoch`, and a
row was written only when a frame committed a content change. The hello
granted iOS `offlineMutationAuthority` before any row existed. So a replica
that never committed an edit looked like a fresh one after a revoke and a
reinstate, and it could upload edits made while the member was removed.

TLC found three routes with that cause:

1. Offline. The device misses the revoke and the reinstate, edits offline
   while removed, then uploads.
2. Open socket. `fencePlanMember` did not run before the reinstate (it can
   fail with `plan_sync_unavailable` after D1 commits), and the old socket
   uploads the edit.
3. Queued frame. A frame waits in `runSerialized` across the revoke and the
   reinstate.

`68deee8b09fb` closes routes 2 and 3:

- `/connect` records the member's `notification_epoch` in the
  `SocketAttachment` (`membershipEpoch`). `hasPlanSyncAuthority` also
  requires that generation. The per-frame check, every send gate, and
  `/fence-member` end the session after a revoke and a reinstate, with
  `membership_revoked`.
- `preparePlanActorAuthorities` requires `frameMember.notificationEpoch` to
  equal the session generation.

The server alone cannot close route 1. Edits made while active, after a
hello whose frames never arrived, and edits made while removed come from the
same kind of replica: one with no row that holds changes the server lacks.
cominavi/cominavi#69 changes the protocol. `9e59eb82509a` (bootstrap) and
`abda3424e71d` (the rest) implement the server half:

- The bootstrap snapshot (`membershipGeneration`) and the hello
  (`membershipGeneration`) send the member's generation. iOS stores the
  bootstrap generation with the replica and never changes it.
- iOS presents it on every upgrade: `X-ComiNavi-Membership-Generation` on
  `GET /api/v2/plans/:planID/sync`. The route refuses a value that is not a
  canonical positive safe integer (400 `invalid_membership_generation`) and
  forwards it. `/connect` stores it as `SocketAttachment.presentedGeneration`.
- `registerPlanActorForSession` runs on every frame. It binds a replica with
  no row only when the presented generation is the session's generation, in
  the frame's `transactionSync`. It rejects a known replica from another
  generation or with another presented generation.
  `preparePlanActorAuthorities` also requires a presented generation to
  equal `frameMember.notificationEpoch`. A failure is
  `unregistered_plan_actor` (non-retryable).
- iOS rotates to a fresh replica on `unregistered_plan_actor`, as on
  `membership_revoked`, and archives the old edits for export.

`e575491818e2` had a stricter server-only rule: it rejected a new replica
that held changes the server lacked. That rule also rejected valid offline
edits made while active, and iOS kept the same replica after the rejection,
so the device could not sync again. `abda3424e71d` replaces it.

Status:

- **Fixed** for clients that present the generation: `code/*` passes, and
  `code+break-presented/*` reproduces route 1.
- **Open** for clients that present no generation (iOS builds from before
  #69). While `COMINAVI_SYNC_REQUIRE_MEMBERSHIP_GENERATION` is `"false"`
  (`wrangler.jsonc`), the server binds their new replicas to the current
  generation. `legacy/*` is the finding. Set the variable to `"true"` after
  the iOS release that presents the generation is out (#69 step 5). Then a
  legacy client binds no new replica (`legacy+switch/*` passes), and only
  replicas that legacy sessions bound before the flip still sync.

`tests/plan-sync-membership-fence.test.ts` drives the real `PlanSyncObject`
through each route, the valid offline edit that must still sync, and the
legacy client with the switch off and on.

Costs that the model does not check (liveness):

- A replica whose bootstrap generation is older than the session's
  generation is rejected, also when it holds no edit made while removed (for
  example edits made before the removal). iOS archives them for export and
  starts a fresh replica.
- iOS must never store a later hello's generation with an existing replica.
  `code+break-ios-overwrite/*` shows why: after a revoke and a reinstate, the
  first session presents the old generation and fails. If the hello of that
  session overwrote the stored generation, the next session would present the
  new one, and the old replica would upload its edits made while removed.
- A replica that an iOS build from before #69 created has no stored
  generation. An upgraded build must present none for it (the legacy path) or
  rotate to a fresh replica. It must not present a hello's generation.

## Run it

```sh
verification/shared-plan-sync/run.sh [OUT_DIR]
```

About 40 seconds. It writes each run's config and `tlc.out` under OUT_DIR
(a new temp folder by default), prints one row per run, and ends with
`RESULT:`. Exit 0 means every run matched its expectation. Exit 1 means a
mismatch. Exit 2 means the tool could not run.

The constants `Client` (`presents` or `legacy`) and `RequireGeneration`
(`COMINAVI_SYNC_REQUIRE_MEMBERSHIP_GENERATION`) select the client and the
rollout switch.

| Run                           | Configuration                                                                                                                                 | Expected                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `code/*`                      | current code, a client that presents the generation, switch off                                                                               | `pass`; `reachable` must fail  |
| `code+switch/*`               | the same with the switch on                                                                                                                   | `pass`                         |
| `legacy/*`                    | a client that presents no generation, switch off                                                                                              | `finding` (F1 offline is open) |
| `legacy+switch/*`             | a client that presents no generation, switch on; the device starts with a replica that a legacy session bound in generation 1 before the flip | `pass`; `reachable` must fail  |
| `code+break-frame/*`          | without the D1 membership reads on the frame path (`hasAuthority`, the snapshot and its epoch comparisons)                                    | must fail                      |
| `legacy+switch+break-epoch/*` | `legacy+switch` without the comparisons of `actor_registry.membership_epoch`                                                                  | must fail                      |
| `code+break-presented/*`      | without the comparisons of the presented generation (`registerPlanActorForSession`, `preparePlanActorAuthorities`); reproduces F1 offline     | must fail                      |
| `code+break-ios-overwrite/*`  | iOS stores each hello's generation with the replica, instead of only the bootstrap's                                                          | must fail                      |
| `pre-fix/*`                   | the code before `68deee8b09fb`: no session or presented generation, a row only on a content commit, F1                                        | must fail                      |

For a client that presents the generation, the comparison of
`actor_registry.membership_epoch` is redundant in the model: the row stores
the presented generation, which iOS never changes. So the break of it runs
in `legacy+switch`, where it protects the replicas bound before the flip.

Read every TLC result with the pstack `/statechart` skill. Give it
`MembershipFence.tla`, the config of the run (OUT_DIR/RUN/MembershipFence.cfg,
or the small `verification/shared-plan-sync/MembershipFence.cfg`), and the view
module `verification/shared-plan-sync/statechart-view.mjs`. It tells each
violation as its shortest path in plain words, and charts the states for a
pass.

`run.sh` also prints the covered files that changed since the sync commits
below. A listed file means the model may no longer describe the code. Check it
before you trust a pass.

## Real bug or modeling error

When a run does not match:

1. Read the path with `/statechart`, then open `tlc.out` for the full states.
2. Replay the path against the code, one action at a time. Each action in
   `MembershipFence.tla` names the function it models.
3. If a step cannot happen in the code (a check the model skips, two steps
   that the code does without an `await` between them, an iOS step that the
   app cannot take), the model is wrong. Fix the model, and say what was
   wrong.
4. If every step can happen, it is a bug. Tell it as steps in the code's
   words, state the harm in one sentence, and name the commit that caused it.
   Do not weaken an invariant or a bound to make it pass, and do not change
   product code unless the user asks.

Special cases:

- A `code/*` run now fails: replay the path. A new break of the fence is a
  real bug until the replay shows a modeling error.
- A `must fail` run now passes: the model lost the ability to fail, or the
  change made that guard redundant. Find out which before you trust any pass.
- `RESULT` shows `error`: TLC could not parse or evaluate the spec. Read
  `tlc.out`.

## Update the verification

For an intended change to covered code:

1. Decide what the change does to the model: no effect; the model must
   change (a check moved, a step split, a new path writes `actor_registry` or
   grants edit authority); or the promise changed on purpose (cite the doc,
   test, or commit that says so).
2. Change the model from the code, not from the result. One action is one
   indivisible step in the code: Durable Object work between two `await`s on
   D1 inside `runSerialized`, one D1 batch, or one iOS store transaction. Cite
   the file and function in a comment on the action.
3. Run `run.sh`. For each new guard, add a `Break` value and a run that must
   fail. Keep the bounds unless the change makes them wrong.
4. Update the coverage table and move the sync commits forward only after you
   confirm that the model describes the code at the new commit. The iOS sync
   commit is in the `cominavi/ios` repository.

For drift across many commits that skipped this skill, use the pstack
`/maintain-formal-verification-skill`.

## Bounds and assumptions

- One plan, one editor member, one iPhone of that member, the owner as the
  environment. Up to 4 edits, 5 membership changes (revoke, reinstate, revoke,
  reinstate, revoke), 4 replicas. A `code/*` run has about 780,000 distinct
  states.
- The iPhone is the honest iOS app with the #69 contract: it stores the
  bootstrap generation with the replica, presents it (or nothing, for
  `Client = "legacy"`), and rotates on `unregistered_plan_actor`. A client
  that forges frames or presents a generation it did not store is out of
  scope. To be conservative, `DeviceConnects` grants authority on any hello,
  also on one in a later generation than the replica's.
- Automerge sync is abstract: a frame carries exactly the local edits the
  server lacks, by the current replica's actor. A frame with no edit is sent
  only for a replica with no `actor_registry` row (the first frame of a
  session); other negotiation frames change nothing here.
- The Durable Object handles one frame at a time (`runSerialized`). A later
  frame waits behind it and gets the same checks.
- `ServerConfirmsAndCommits` is one step: there is no `await` between the
  confirmation read and `transactionSync`, and a D1 change in that gap looks
  to the Durable Object the same as a change just after the commit.
- `DeviceConnects` grants authority in one step. A revoke between the 101
  response and the hello only removes behaviors.
- `ServerChecksFrameAuthority` is one step: after the `hasAuthority` read,
  `registerPlanActorForSession` reads only Durable Object storage, and a frame
  with no new change commits with no `await` on D1 in between.

## Not covered

- Two devices of one member, or two members. Owner-side role changes,
  ownership transfer, archive, auth-epoch fences (sign-out, account deletion),
  and the mutation feature flag.
- Exactly-once delivery: frame receipts, acks, pending operation IDs,
  `acknowledgedHeadProof`, reconnect retries.
- The notification outbox and audience. The confirmation re-read in
  `validateCandidateForAuthority` guards that audience; for this property it is
  not load-bearing in the model.
- Semantic validation of change content (`exact_change_proof` and the rest of
  `validatePlanMutation`), limits, and liveness (for example a device stuck in
  quarantine, or the rejected replicas listed under F1).
- A replica that a legacy iOS build created and an upgraded build then uses
  (see F1). The model keeps one client kind per run.
- The explicit "discard and rebuild" recovery from `.unavailable`.

## Coverage record

Server sync commit: `abda3424e71df5fc95f0d9704b9bf27cd2aa8932` (cominavi/server)

iOS sync commit: `4febf3631a717b6b595e47d2687da2474cee01bf` (cominavi/ios)

The model describes these files and functions at those commits. The iOS
steps that #69 adds (store the bootstrap generation with the replica, present
it on the upgrade, rotate on `unregistered_plan_actor`) are the contract, not
yet code at the iOS sync commit. When the iOS change lands, check that it
matches `NewReplica`, `DeviceConnects`, and `DeviceRotatesAfterUnregistered`,
then move the iOS sync commit forward. The rollout switch is
`COMINAVI_SYNC_REQUIRE_MEMBERSHIP_GENERATION` in `wrangler.jsonc`
(`RequireGeneration`). iOS paths
start with `ios/` and are relative to the `cominavi/ios` checkout (`run.sh`
looks for it at `../ios` beside this repository, or `COMINAVI_IOS_REPO`).

| Path                                                                   | Functions                                                                                                                                                                                                                                                  | Model actions                                                                                                                                                  |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/server/plan-sync-object.ts`                                   | `PlanSyncObject.fetch` (`/connect`, `/snapshot`, `/fence-member`), `webSocketMessage`, `validateCandidateForAuthority`, `actorAuthorities`, `storedActorsFor`, `attachmentFor`, `webSocketClose`, `sendIfAuthorized`, `closeProtocol`, `runSerialized`     | `DeviceConnects`, `DeviceBootstraps`, `WorkerFencesMember`, `ServerChecksFrameAuthority`, `ServerTakesAuthoritySnapshot`, `ServerConfirmsAndCommits`, `Reject` |
| `src/lib/server/plan-actor-authority.ts`                               | `preparePlanActorAuthorities`, `registerPlanActorForSession` (presented generation, `requirePresentedGeneration`)                                                                                                                                          | `ServerChecksFrameAuthority`, `ServerTakesAuthoritySnapshot`                                                                                                   |
| `src/lib/server/sync-protocol.ts`                                      | `SocketAttachment.membershipEpoch`, `SocketAttachment.presentedGeneration`, `parsePresentedMembershipGeneration`                                                                                                                                           | `DeviceConnects`, `DeviceSendsFrame` (`frame.sess`, `frame.pres`)                                                                                              |
| `src/lib/server/plan-sync-authority.ts`                                | `hasPlanSyncAuthority` (with `membershipEpoch`), `loadPlanSyncMembershipEpoch`, `loadPlanSyncAuthoritySnapshot`                                                                                                                                            | `DeviceConnects`, `WorkerFencesMember`, `ServerChecksFrameAuthority`, `ServerTakesAuthoritySnapshot`, `ServerConfirmsAndCommits`                               |
| `src/lib/server/plan-document.ts`                                      | `validatePlanMutation` (actor checks only)                                                                                                                                                                                                                 | `ServerTakesAuthoritySnapshot`                                                                                                                                 |
| `src/lib/server/serialized-operation-queue.ts`                         | `SerializedOperationQueue.run`                                                                                                                                                                                                                             | one frame at a time; `WorkerFencesMember` needs `pc = "idle"`                                                                                                  |
| `src/lib/server/plan-sync-send-gate.ts`                                | `sendPlanSyncFrameIfAuthorized`                                                                                                                                                                                                                            | `DeviceConnects` (hello)                                                                                                                                       |
| `src/lib/server/shared-plans.ts`                                       | `setPlanMemberRevoked`                                                                                                                                                                                                                                     | `OwnerRevokesMember`, `OwnerReinstatesMember`                                                                                                                  |
| `src/api/shared-plans.ts`                                              | `loadPlanSyncSnapshot` (`membershipGeneration`), `fencePlanMember`                                                                                                                                                                                         | `DeviceBootstraps` (`NewReplica`), `WorkerFencesMember`                                                                                                        |
| `src/api/routers/plans-control.ts`                                     | `revokeSharedPlanMember`, `reinstateSharedPlanMember`                                                                                                                                                                                                      | `OwnerRevokesMember`, `OwnerReinstatesMember`                                                                                                                  |
| `src/api/app.ts`                                                       | `GET /api/v2/plans/:planID/sync` upgrade route (validates and forwards `X-ComiNavi-Membership-Generation`)                                                                                                                                                 | `DeviceConnects`                                                                                                                                               |
| `ios/ComiNavi/Features/SharedPlans/SharedPlanStore.swift`              | `refresh()` (removed plans, reinstatement rebuild), `updateSyncStatus`, `hasContentMutationAuthority`, sync error mapping (`membership_revoked`, other codes to `.unavailable`); #69: the stored replica generation, rotation on `unregistered_plan_actor` | `DeviceSeesRemoval`, `DeviceRebuildsAfterReinstatement`, `DeviceRotatesAfterUnregistered`, `DeviceConnects`, `DeviceAuthorsEdit`, `Reject`                     |
| `ios/ComiNavi/Features/SharedPlans/SharedPlanSync.swift`               | `SharedPlanSyncSession.nextOutboundFrame`, `disconnect`                                                                                                                                                                                                    | `DeviceSendsFrame`, `DeviceDisconnects`                                                                                                                        |
| `ios/ComiNavi/Features/SharedPlans/SharedPlanWebSocketTransport.swift` | `runLiveSession` (`.connected` before the first frame; error frames are terminal), `didCloseWith` (close is a lost connection)                                                                                                                             | `DeviceConnects`, `Reject`, `WorkerFencesMember`                                                                                                               |
