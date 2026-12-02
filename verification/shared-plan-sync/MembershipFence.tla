-------------------------- MODULE MembershipFence --------------------------
(***************************************************************************)
(* ComiNavi Shared Plan sync: the membership fence on edits.               *)
(*                                                                         *)
(* Property. An edit reaches the server's canonical plan document only if  *)
(* it was authored while its member was active, and only under the        *)
(* membership generation that the authoring replica was created in.        *)
(*                                                                         *)
(* Harm when it breaks. Edits that a removed member makes while removed    *)
(* become part of everyone's plan and fan out as notifications, which      *)
(* defeats the owner's removal.                                            *)
(*                                                                         *)
(* One plan, one editor member, one iOS device of that member, the owner   *)
(* as the environment. Every action names the code it models. What one     *)
(* action does is one indivisible step in the code: Durable Object work    *)
(* between two awaits on D1, one D1 batch, or one iOS store transaction.   *)
(* Read the project skill .claude/skills/verify-shared-plan-sync/SKILL.md  *)
(* before you change this file.                                            *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    MaxEdits,              \* edits the device may author in one behavior
    MaxMembershipChanges,  \* owner revoke + reinstate actions in one behavior
    MaxReplicas,           \* replicas the device may create (bootstrap + rebuilds)
    ServerBindsReplicaAtBootstrap,
        \* FALSE models the current code. TRUE is a HYPOTHETICAL fix (not in
        \* the code): the server records the replica's generation when it
        \* serves the bootstrap, so actor_registry has a row before any edit.
    AssumeRegisteredReplica,
        \* Environment assumption, not code. TRUE: the owner removes or
        \* reinstates the member only while the device's current replica has
        \* an actor_registry row. It excludes finding F1, so the remaining
        \* guards of the current code are checked with reinstatement.
    Break
        \* "none" models the code. Any other value removes one guard, to
        \* show that the invariants can fail (see the SKILL.md run table).

Breaks == {"none", "no_frame_membership", "no_epoch_check"}
ASSUME Break \in Breaks
ASSUME ServerBindsReplicaAtBootstrap \in BOOLEAN
ASSUME AssumeRegisteredReplica \in BOOLEAN
ASSUME MaxEdits \in Nat /\ MaxMembershipChanges \in Nat /\ MaxReplicas \in Nat

Edits == 1..MaxEdits
Replicas == 1..MaxReplicas
NoReplica == 0
NoFrame == [edits |-> {}, replica |-> NoReplica]
Issues == {"none", "revoked", "unavailable"}

VARIABLES
    \* --- D1: shared_plan_members row of the editor (src/lib/server/shared-plans.ts)
    memberActive,       \* revoked_at IS NULL
    memberGen,          \* notification_epoch, +1 on every revoke and reinstate
    membershipChanges,  \* bound counter, not in the code
    fenceDue,           \* revoke committed, fencePlanMember not yet handled
    \* --- PlanSyncObject durable storage (src/lib/server/plan-sync-object.ts)
    serverDoc,          \* edits in plan_document
    registry,           \* actor_registry.membership_epoch per replica, 0 = no row
    \* --- the one WebSocket between the device and the Durable Object
    conn,               \* "connected" | "offline"
    \* --- PlanSyncObject.webSocketMessage for the one frame it handles
    pc,                 \* "idle" | "received" | "snapshot" | "confirm"
    frame,              \* [edits, replica] that the frame carries
    snapGen,            \* notificationEpoch in the first authority snapshot
    attempt,            \* validateCandidateForAuthority loop counter (0..2)
    \* --- iOS device (ios/ComiNavi/Features/SharedPlans)
    replica,            \* replicaID of the local document, 0 = none yet
    replicasUsed,
    authority,          \* SharedPlanDocumentSnapshot.offlineMutationAuthority
    issue,              \* syncIssue: "none" | "revoked" (.membershipRevoked)
                        \*            | "unavailable" (terminal quarantine)
    localEdits,         \* edits in the local document of the current replica
    nextEdit,
    \* --- ghost history, not in the code: facts that the invariants read
    authoredActive,     \* edit -> D1 said the member was active at authoring
    editReplica,        \* edit -> replica that authored it
    replicaGen,         \* replica -> notification_epoch when it was bootstrapped
    admittedGen         \* edit -> generation of the authority read that admitted it

d1Vars     == <<memberActive, memberGen, membershipChanges, fenceDue>>
storeVars  == <<serverDoc, registry>>
frameVars  == <<pc, frame, snapGen, attempt>>
deviceVars == <<replica, replicasUsed, authority, issue, localEdits, nextEdit>>
ghostVars  == <<authoredActive, editReplica, replicaGen, admittedGen>>
vars == <<d1Vars, storeVars, conn, frameVars, deviceVars, ghostVars>>

TypeOK ==
    /\ memberActive \in BOOLEAN
    /\ memberGen \in Nat
    /\ fenceDue \in BOOLEAN
    /\ serverDoc \subseteq Edits
    /\ registry \in [Replicas -> Nat]
    /\ conn \in {"connected", "offline"}
    /\ pc \in {"idle", "received", "snapshot", "confirm"}
    /\ frame.edits \subseteq Edits
    /\ frame.replica \in Replicas \cup {NoReplica}
    /\ attempt \in 0..2
    /\ replica \in Replicas \cup {NoReplica}
    /\ authority \in BOOLEAN
    /\ issue \in Issues
    /\ localEdits \subseteq Edits
    /\ authoredActive \in [Edits -> BOOLEAN]
    /\ editReplica \in [Edits -> Replicas \cup {NoReplica}]
    /\ replicaGen \in [Replicas -> Nat]
    /\ admittedGen \in [Edits -> Nat]

Init ==
    /\ memberActive = TRUE
    /\ memberGen = 1
    /\ membershipChanges = 0
    /\ fenceDue = FALSE
    /\ serverDoc = {}
    /\ registry = [r \in Replicas |-> 0]
    /\ conn = "offline"
    /\ pc = "idle"
    /\ frame = NoFrame
    /\ snapGen = 0
    /\ attempt = 0
    /\ replica = NoReplica
    /\ replicasUsed = 0
    /\ authority = FALSE
    /\ issue = "none"
    /\ localEdits = {}
    /\ nextEdit = 1
    /\ authoredActive = [e \in Edits |-> TRUE]
    /\ editReplica = [e \in Edits |-> NoReplica]
    /\ replicaGen = [r \in Replicas |-> 0]
    /\ admittedGen = [e \in Edits |-> 0]

-----------------------------------------------------------------------------
(* Owner and D1                                                            *)

\* The environment assumption AssumeRegisteredReplica (see CONSTANTS).
OwnerMayChangeMembership ==
    IF AssumeRegisteredReplica /\ replica # NoReplica
      THEN registry[replica] # 0
      ELSE TRUE

\* src/lib/server/shared-plans.ts setPlanMemberRevoked(..., revoked = true),
\* called by revokeSharedPlanMember (src/api/routers/plans-control.ts). One D1
\* batch sets revoked_at and notification_epoch + 1. The route then awaits
\* fencePlanMember, modeled as WorkerFencesMember.
OwnerRevokesMember ==
    /\ memberActive
    /\ membershipChanges < MaxMembershipChanges
    /\ OwnerMayChangeMembership
    /\ memberActive' = FALSE
    /\ memberGen' = memberGen + 1
    /\ membershipChanges' = membershipChanges + 1
    /\ fenceDue' = TRUE
    /\ UNCHANGED <<storeVars, conn, frameVars, deviceVars, ghostVars>>

\* PlanSyncObject.fetch "/fence-member" (src/api/shared-plans.ts
\* fencePlanMember). It runs inside runSerialized, so it never interleaves
\* with webSocketMessage: pc = "idle". It closes the member's sockets that fail
\* hasAuthority. iOS sees the close as a lost connection
\* (SharedPlanWebSocketTransport didCloseWith -> networkConnectionLost).
WorkerFencesMember ==
    /\ fenceDue
    /\ pc = "idle"
    /\ fenceDue' = FALSE
    /\ conn' = IF memberActive THEN conn ELSE "offline"
    /\ UNCHANGED <<memberActive, memberGen, membershipChanges, storeVars,
                   frameVars, deviceVars, ghostVars>>

\* setPlanMemberRevoked(..., revoked = false), called by
\* reinstateSharedPlanMember: one D1 batch clears revoked_at and sets
\* notification_epoch + 1. No fence call.
OwnerReinstatesMember ==
    /\ ~memberActive
    /\ membershipChanges < MaxMembershipChanges
    /\ OwnerMayChangeMembership
    /\ memberActive' = TRUE
    /\ memberGen' = memberGen + 1
    /\ membershipChanges' = membershipChanges + 1
    /\ UNCHANGED <<fenceDue, storeVars, conn, frameVars, deviceVars, ghostVars>>

-----------------------------------------------------------------------------
(* iOS device                                                              *)

\* A new local document with replica r. The bootstrap snapshot comes from
\* GET /api/v2/plans/{id}/sync: loadPlanSyncSnapshot (assertPlanMember) ->
\* PlanSyncObject.fetch "/snapshot" (hasAuthority). The current code records
\* nothing about r on the server here. offlineMutationAuthority starts FALSE.
NewReplica(r) ==
    /\ replica' = r
    /\ replicasUsed' = r
    /\ replicaGen' = [replicaGen EXCEPT ![r] = memberGen]
    /\ registry' = IF ServerBindsReplicaAtBootstrap
                     THEN [registry EXCEPT ![r] = memberGen]
                     ELSE registry
    /\ authority' = FALSE
    /\ issue' = "none"
    /\ localEdits' = {}

\* First open of the plan on this device (SharedPlanStore bootstrap with a
\* fresh replica ID; validatedBootstrapDocument).
DeviceBootstraps ==
    /\ replica = NoReplica
    /\ replicasUsed < MaxReplicas
    /\ memberActive
    /\ NewReplica(replicasUsed + 1)
    /\ UNCHANGED <<d1Vars, serverDoc, conn, frameVars, nextEdit,
                   authoredActive, editReplica, admittedGen>>

\* SharedPlanStore.refresh(): the plan is listed again and the stored
\* syncIssue is .membershipRevoked, so it fetches a new bootstrap with
\* freshReplicaID = UUID() and archives the old snapshot
\* (persistence.replaceReinstatedPlan). Archived edits are never sent.
DeviceRebuildsAfterReinstatement ==
    /\ replica # NoReplica
    /\ issue = "revoked"
    /\ memberActive
    /\ replicasUsed < MaxReplicas
    /\ NewReplica(replicasUsed + 1)
    /\ UNCHANGED <<d1Vars, serverDoc, conn, frameVars, nextEdit,
                   authoredActive, editReplica, admittedGen>>

\* The device learns of the removal: SharedPlanStore.refresh() does not find
\* the plan (removedPlanIDs -> .membershipRevoked, coordinator.stop()). A
\* device that stays offline may never take this step.
DeviceSeesRemoval ==
    /\ replica # NoReplica
    /\ issue = "none"
    /\ ~memberActive
    /\ issue' = "revoked"
    /\ conn' = "offline"
    /\ UNCHANGED <<d1Vars, storeVars, frameVars, replica, replicasUsed,
                   authority, localEdits, nextEdit, ghostVars>>

\* SharedPlanSyncCoordinator connects: src/api/app.ts upgrade route
\* (assertPlanMember) -> PlanSyncObject.fetch "/connect" (hasAuthority,
\* sync_sessions row) -> hello via sendIfAuthorized with
\* mutationsEnabled = true -> SharedPlanStore.updateSyncStatus persists
\* offlineMutationAuthority = true. No replica or actor is sent or recorded.
DeviceConnects ==
    /\ replica # NoReplica
    /\ issue = "none"
    /\ conn = "offline"
    /\ memberActive
    /\ conn' = "connected"
    /\ authority' = TRUE
    /\ UNCHANGED <<d1Vars, storeVars, frameVars, replica, replicasUsed, issue,
                   localEdits, nextEdit, ghostVars>>

\* Network loss, editor close, Retry Sync: SharedPlanSyncSession.disconnect();
\* PlanSyncObject.webSocketClose. A frame that the Durable Object already
\* received is still handled (pc unchanged).
DeviceDisconnects ==
    /\ conn = "connected"
    /\ conn' = "offline"
    /\ UNCHANGED <<d1Vars, storeVars, frameVars, deviceVars, ghostVars>>

\* A content edit: SharedPlanStore.hasContentMutationAuthority (connected ->
\* mutationsEnabled, offline -> offlineMutationAuthority, quarantined ->
\* false), then the Automerge change and its pending operation ID commit to
\* SQLite. The device cannot see D1, so it may author while removed.
DeviceAuthorsEdit ==
    /\ replica # NoReplica
    /\ issue = "none"
    /\ authority
    /\ nextEdit \in Edits
    /\ localEdits' = localEdits \cup {nextEdit}
    /\ nextEdit' = nextEdit + 1
    /\ authoredActive' = [authoredActive EXCEPT ![nextEdit] = memberActive]
    /\ editReplica' = [editReplica EXCEPT ![nextEdit] = replica]
    /\ UNCHANGED <<d1Vars, storeVars, conn, frameVars, replica, replicasUsed,
                   authority, issue, replicaGen, admittedGen>>

\* SharedPlanSyncSession.nextOutboundFrame: Automerge sync carries the local
\* changes that the server lacks, with this replicaID and actorID. The
\* Durable Object receives it, and webSocketMessage enters runSerialized.
\* Assumption: the Durable Object handles one frame at a time; a later frame
\* waits behind it and gets the same checks.
DeviceSendsFrame ==
    /\ conn = "connected"
    /\ pc = "idle"
    /\ localEdits \ serverDoc # {}
    /\ frame' = [edits |-> localEdits \ serverDoc, replica |-> replica]
    /\ pc' = "received"
    /\ UNCHANGED <<d1Vars, storeVars, conn, snapGen, attempt, deviceVars,
                   ghostVars>>

-----------------------------------------------------------------------------
(* PlanSyncObject.webSocketMessage, src/lib/server/plan-sync-object.ts     *)

\* closeProtocol: error frame, then close. iOS maps membership_revoked to
\* .membershipRevoked and any other non-retryable code (here
\* unregistered_plan_actor) to .unavailable (SharedPlanStore sync error
\* handler). A device that already disconnected gets no error frame.
Reject(newIssue) ==
    /\ pc' = "idle"
    /\ frame' = NoFrame
    /\ snapGen' = 0
    /\ attempt' = 0
    /\ issue' = IF conn = "connected" THEN newIssue ELSE issue
    /\ conn' = "offline"

\* `if (!attachment || !(await this.hasAuthority(attachment, true)))
\*    return this.closeProtocol(socket, "membership_revoked", 4403)`.
\* Break "no_frame_membership" drops this check.
ServerChecksFrameAuthority ==
    /\ pc = "received"
    /\ IF memberActive \/ Break = "no_frame_membership"
         THEN /\ pc' = "snapshot"
              /\ attempt' = 0
              /\ UNCHANGED <<frame, snapGen, issue, conn>>
         ELSE Reject("revoked")
    /\ UNCHANGED <<d1Vars, storeVars, replica, replicasUsed, authority,
                   localEdits, nextEdit, ghostVars>>

\* validateCandidateForAuthority, one attempt: loadPlanSyncAuthoritySnapshot
\* (null when the member is revoked) -> actorAuthorities ->
\* preparePlanActorAuthorities in src/lib/server/plan-actor-authority.ts (an
\* existing actor or replica row must carry the member's current
\* notificationEpoch; no row means a fresh binding at the current epoch) ->
\* validatePlanMutation (every new change is by the frame actor) ->
\* prepareNotificationOutbox -> setAlarm. A failure throws
\* PlanDocumentError("unregistered_plan_actor"), closed with 4422.
\* Break "no_frame_membership" lets a revoked member through the snapshot.
\* Break "no_epoch_check" drops the membership_epoch comparison.
ServerTakesAuthoritySnapshot ==
    /\ pc = "snapshot"
    /\ LET memberListed == memberActive \/ Break = "no_frame_membership"
           epochOK == \/ registry[frame.replica] = 0
                      \/ registry[frame.replica] = memberGen
                      \/ Break = "no_epoch_check"
       IN IF memberListed /\ epochOK
            THEN /\ snapGen' = memberGen
                 /\ pc' = "confirm"
                 /\ UNCHANGED <<frame, attempt, issue, conn>>
            ELSE Reject("unavailable")
    /\ UNCHANGED <<d1Vars, storeVars, replica, replicasUsed, authority,
                   localEdits, nextEdit, ghostVars>>

\* validateCandidateForAuthority: the `confirmation` re-read. An equal
\* authoritySnapshotDigest returns, and webSocketMessage commits in one
\* ctx.storage.transactionSync with no await in between: plan_document,
\* actor_registry upsert at actorBinding.membershipEpoch, ledgers, outbox,
\* sync_sessions, frame_receipts. A different digest retries (3 attempts in
\* all), then throws unregistered_plan_actor. A D1 change after this read
\* and before the commit is the same, for the Durable Object, as a D1 change
\* just after this step, so the read and the commit are one step here.
ServerConfirmsAndCommits ==
    /\ pc = "confirm"
    /\ LET confirmed == /\ memberActive \/ Break = "no_frame_membership"
                        /\ memberGen = snapGen
       IN IF confirmed
            THEN /\ serverDoc' = serverDoc \cup frame.edits
                 /\ registry' = [registry EXCEPT ![frame.replica] = snapGen]
                 /\ admittedGen' = [e \in Edits |->
                        IF e \in frame.edits \ serverDoc THEN snapGen
                                                         ELSE admittedGen[e]]
                 /\ pc' = "idle"
                 /\ frame' = NoFrame
                 /\ snapGen' = 0
                 /\ attempt' = 0
                 /\ UNCHANGED <<issue, conn>>
            ELSE IF attempt < 2
              THEN /\ attempt' = attempt + 1
                   /\ pc' = "snapshot"
                   /\ UNCHANGED <<frame, snapGen, issue, conn, storeVars,
                                  admittedGen>>
              ELSE /\ Reject("unavailable")
                   /\ UNCHANGED <<storeVars, admittedGen>>
    /\ UNCHANGED <<d1Vars, replica, replicasUsed, authority, localEdits,
                   nextEdit, authoredActive, editReplica, replicaGen>>

-----------------------------------------------------------------------------

Next ==
    \/ OwnerRevokesMember
    \/ WorkerFencesMember
    \/ OwnerReinstatesMember
    \/ DeviceBootstraps
    \/ DeviceRebuildsAfterReinstatement
    \/ DeviceSeesRemoval
    \/ DeviceConnects
    \/ DeviceDisconnects
    \/ DeviceAuthorsEdit
    \/ DeviceSendsFrame
    \/ ServerChecksFrameAuthority
    \/ ServerTakesAuthoritySnapshot
    \/ ServerConfirmsAndCommits

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Invariants                                                              *)

\* An edit that a member made while removed from the plan never becomes
\* part of the server's plan document, not even after reinstatement.
RevokedEditsNeverAdmitted ==
    \A e \in serverDoc : authoredActive[e]

\* AGENTS.md (Shared Plans): "Bind every Automerge actor/replica to the
\* member's current membership generation. Revocation permanently
\* tombstones that actor generation". The server admits an edit only under
\* the generation that its replica was created in.
ReplicaGenerationBinding ==
    \A e \in serverDoc : admittedGen[e] = replicaGen[editReplica[e]]

\* Expected to FAIL: proves that the model can admit edits at all, so a
\* pass of the two invariants above is not vacuous.
NoEditEverAdmitted ==
    serverDoc = {}

=============================================================================
