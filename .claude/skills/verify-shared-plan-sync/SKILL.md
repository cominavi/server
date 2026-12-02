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
  membership generation that the authoring replica was created in.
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
  only under the `notification_epoch` that its replica was bootstrapped in.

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
interleavings of it (`tests/automerge-fixture.test.ts`, "revocation
generation rejects an offline old actor ...", covers only an actor that
already has an `actor_registry` row). A break is a privacy and authority
failure that users cannot see or undo.

### Tool

TLA+ with TLC `v1.7.4` (`tla2tools.jar`, SHA-256
`936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`), Java 11
or later. The question is whether events can happen in a bad order across
three parties, which is a model checker's question. `run.sh` downloads the jar
to `~/.cache/cominavi-tla/v1.7.4/` (outside git) and checks its SHA-256 on
every run.

## Known finding F1 (current code breaks the property)

`preparePlanActorAuthorities` (`src/lib/server/plan-actor-authority.ts`)
binds any actor and replica with no `actor_registry` row to the member's
**current** `notificationEpoch`. A row is written only when a frame commits a
content change (`webSocketMessage`, the `actorBinding` upsert). Nothing records
the generation in which a replica was bootstrapped, and the hello grants iOS
`offlineMutationAuthority` before any row exists. So a replica that never
committed an edit is indistinguishable from a fresh one after a revoke and a
reinstate.

Counterexample in the code's words (the offline route):

1. The member opens the plan online. iOS bootstraps replica R with actor A,
   gets a hello with `mutationsEnabled: true`, and
   `SharedPlanStore.updateSyncStatus` saves `offlineMutationAuthority = true`.
   The member makes no edit online, so `actor_registry` has no row for A.
2. The owner removes the member: `setPlanMemberRevoked(revoked: true)` sets
   `revoked_at` and `notification_epoch` 1 to 2; `fencePlanMember` closes the
   socket.
3. The iPhone is offline and never runs `refresh()`, so `syncIssue` stays
   unset. `hasContentMutationAuthority` returns the offline authority, and the
   member edits the plan. The change by actor A is committed to SQLite.
4. The owner reinstates the member: `notification_epoch` 2 to 3.
5. The iPhone comes online. `refresh()` lists the plan, but `syncIssue` is not
   `.membershipRevoked`, so there is no rebuild. The coordinator connects with
   R and A.
6. `webSocketMessage`: `hasAuthority` is true. `validateCandidateForAuthority`
   reads epoch 3; `preparePlanActorAuthorities` finds no row and binds A at
   epoch 3; `validatePlanMutation` accepts the change by the frame actor; the
   confirmation read matches; one `transactionSync` saves the edit and the
   registry row. The edit made while removed is now in the plan and is
   broadcast and notified.

The model finds two more routes with the same cause: the socket stays open
because `fencePlanMember` has not run before the reinstate (the route TLC
prints first: `fencePlanMember` can fail with `plan_sync_unavailable` after
D1 commits), and a frame waits in `runSerialized` across the revoke and the
reinstate. `ReplicaGenerationBinding` also fails for edits made before the
removal and uploaded after reinstatement by such a replica. A replica that
already has a row is rejected correctly (`existingActor.membership_epoch`
check).

Evidence against the real code: with no registry rows and a snapshot at
epoch 3, `preparePlanActorAuthorities(attachment, oldReplicaID, oldActorID,
snapshot, [])` returns a binding at epoch 3, and `validatePlanMutation`
accepts a change by the old actor (a scratch test using the
`automerge-sync-v1.json` fixture; not committed).

The run `hypothetical-fix/*` sets `ServerBindsReplicaAtBootstrap = TRUE`: the
server records the replica's generation before the device can edit. Both
invariants then hold. That is one fix shape, not a decision. With it, an old
replica after a missed revoke and reinstate gets `unregistered_plan_actor`,
so iOS would need a rebuild path for that error as well.

F1 is expected in every run until the code changes. `run.sh` marks it
`finding`.

## Run it

```sh
verification/shared-plan-sync/run.sh [OUT_DIR]
```

About 20 seconds. It writes each run's config and `tlc.out` under OUT_DIR
(a new temp folder by default), prints one row per run, and ends with
`RESULT:`. Exit 0 means every run matched its expectation. Exit 1 means a
mismatch. Exit 2 means the tool could not run.

| Run                             | Configuration                                                                                                                                   | Expected                      |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `code/*`                        | current code, revoke and reinstate                                                                                                              | `finding` (F1)                |
| `code-registered/*`             | current code; the owner changes membership only while the device's replica has an `actor_registry` row (`AssumeRegisteredReplica`, excludes F1) | `pass`; `reachable` must fail |
| `code-registered+break-epoch/*` | as above, without the `membership_epoch` comparison in `preparePlanActorAuthorities`                                                            | must fail                     |
| `revoke-only/*`                 | current code, the owner only removes                                                                                                            | `pass`; `reachable` must fail |
| `revoke-only+break-frame/*`     | as above, without `hasAuthority` and the revoked filter on the frame path                                                                       | must fail                     |
| `hypothetical-fix/*`            | replica generation bound at bootstrap (not in the code)                                                                                         | `pass`; `reachable` must fail |

Because `code/*` already fails on F1, a new break of the current code shows
up in `code-registered/*` or `revoke-only/*`, not in `code/*`.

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

- A `code/*` run now passes: F1 may be fixed. Confirm it in the code, update
  the model to describe the fix (not by setting
  `ServerBindsReplicaAtBootstrap`, unless the fix is that), change the
  expectation to `pass`, and add a break of the new guard that must fail.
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
  reinstate, revoke), 4 replicas. `revoke-only` uses 1 change and 3 replicas.
  The largest run has about 82,000 distinct states.
- The iPhone is the honest iOS app. A client that forges frames is out of
  scope.
- Automerge sync is abstract: a frame carries exactly the local edits the
  server lacks, by the current replica's actor.
- The Durable Object handles one frame at a time (`runSerialized`). A later
  frame waits behind it and gets the same checks.
- `ServerConfirmsAndCommits` is one step: there is no `await` between the
  confirmation read and `transactionSync`, and a D1 change in that gap looks
  to the Durable Object the same as a change just after the commit.
- `DeviceConnects` grants authority in one step. A revoke between the 101
  response and the hello only removes behaviors.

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
  quarantine).
- The explicit "discard and rebuild" recovery from `.unavailable`.

## Coverage record

Server sync commit: `3a9f54501f5d858a6e4e793a3385933544d29d8d` (cominavi/server)

iOS sync commit: `4febf3631a717b6b595e47d2687da2474cee01bf` (cominavi/ios)

The model describes these files and functions at those commits. iOS paths
start with `ios/` and are relative to the `cominavi/ios` checkout (`run.sh`
looks for it at `../ios` beside this repository, or `COMINAVI_IOS_REPO`).

| Path                                                                   | Functions                                                                                                                                                                                                          | Model actions                                                                                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/server/plan-sync-object.ts`                                   | `PlanSyncObject.fetch` (`/connect`, `/snapshot`, `/fence-member`), `webSocketMessage`, `validateCandidateForAuthority`, `actorAuthorities`, `webSocketClose`, `sendIfAuthorized`, `closeProtocol`, `runSerialized` | `DeviceConnects`, `DeviceBootstraps`, `WorkerFencesMember`, `ServerChecksFrameAuthority`, `ServerTakesAuthoritySnapshot`, `ServerConfirmsAndCommits`, `Reject` |
| `src/lib/server/plan-actor-authority.ts`                               | `preparePlanActorAuthorities`                                                                                                                                                                                      | `ServerTakesAuthoritySnapshot`                                                                                                                                 |
| `src/lib/server/plan-sync-authority.ts`                                | `hasPlanSyncAuthority`, `loadPlanSyncAuthoritySnapshot`                                                                                                                                                            | `ServerChecksFrameAuthority`, `ServerTakesAuthoritySnapshot`, `ServerConfirmsAndCommits`                                                                       |
| `src/lib/server/plan-document.ts`                                      | `validatePlanMutation` (actor checks only)                                                                                                                                                                         | `ServerTakesAuthoritySnapshot`                                                                                                                                 |
| `src/lib/server/serialized-operation-queue.ts`                         | `SerializedOperationQueue.run`                                                                                                                                                                                     | one frame at a time; `WorkerFencesMember` needs `pc = "idle"`                                                                                                  |
| `src/lib/server/plan-sync-send-gate.ts`                                | `sendPlanSyncFrameIfAuthorized`                                                                                                                                                                                    | `DeviceConnects` (hello)                                                                                                                                       |
| `src/lib/server/shared-plans.ts`                                       | `setPlanMemberRevoked`                                                                                                                                                                                             | `OwnerRevokesMember`, `OwnerReinstatesMember`                                                                                                                  |
| `src/api/shared-plans.ts`                                              | `loadPlanSyncSnapshot`, `fencePlanMember`                                                                                                                                                                          | `DeviceBootstraps`, `WorkerFencesMember`                                                                                                                       |
| `src/api/routers/plans-control.ts`                                     | `revokeSharedPlanMember`, `reinstateSharedPlanMember`                                                                                                                                                              | `OwnerRevokesMember`, `OwnerReinstatesMember`                                                                                                                  |
| `src/api/app.ts`                                                       | `GET /api/v2/plans/:planID/sync` upgrade route                                                                                                                                                                     | `DeviceConnects`                                                                                                                                               |
| `ios/ComiNavi/Features/SharedPlans/SharedPlanStore.swift`              | `refresh()` (removed plans, reinstatement rebuild), `updateSyncStatus`, `hasContentMutationAuthority`, sync error mapping (`membership_revoked`, other codes to `.unavailable`)                                    | `DeviceSeesRemoval`, `DeviceRebuildsAfterReinstatement`, `DeviceConnects`, `DeviceAuthorsEdit`, `Reject`                                                       |
| `ios/ComiNavi/Features/SharedPlans/SharedPlanSync.swift`               | `SharedPlanSyncSession.nextOutboundFrame`, `disconnect`                                                                                                                                                            | `DeviceSendsFrame`, `DeviceDisconnects`                                                                                                                        |
| `ios/ComiNavi/Features/SharedPlans/SharedPlanWebSocketTransport.swift` | `didCloseWith` (close is a lost connection)                                                                                                                                                                        | `WorkerFencesMember`                                                                                                                                           |
