-------------------------- MODULE MembershipFence --------------------------
(***************************************************************************)
(* ComiNavi Shared Plan sync: the membership fence on edits.               *)
(*                                                                         *)
(* Property. An edit reaches the server's canonical plan document only if  *)
(* it was authored while its member was active, and only under the        *)
(* membership generation whose hello gave the replica the authority that   *)
(* the edit was made under.                                                *)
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
    Break
        \* "none" models the code. Any other value removes guards, to show
        \* that the invariants can fail (see the SKILL.md run table).
        \* "pre_fix" is the code before the fix of finding F1.

Breaks == {"none", "no_frame_membership", "no_epoch_check", "no_heads_check",
           "pre_fix"}
ASSUME Break \in Breaks
ASSUME MaxEdits \in Nat /\ MaxMembershipChanges \in Nat /\ MaxReplicas \in Nat

\* The guards of the code. Each Break value turns some of them off.
\* D1 membership reads in the frame path: hasAuthority and the authority
\* snapshot (with the comparisons against frameMember.notificationEpoch).
ChecksD1Membership == Break # "no_frame_membership"
\* SocketAttachment.membershipEpoch: the session's generation is compared
\* with the member's current notification_epoch.
ChecksSessionGeneration == Break # "pre_fix"
\* actor_registry.membership_epoch is compared with the generation.
ChecksStoredEpoch == Break # "no_epoch_check"
\* registerPlanActorForSession: a replica new to the server must not hold
\* changes that the server lacks (Automerge.hasHeads of the client heads).
ChecksNewReplicaHeads == Break \notin {"no_heads_check", "pre_fix"}
\* registerPlanActorForSession runs on every frame, not only on content.
RegistersOnEveryFrame == Break # "pre_fix"

Edits == 1..MaxEdits
Replicas == 1..MaxReplicas
NoReplica == 0
NoFrame == [edits |-> {}, replica |-> NoReplica, sess |-> 0]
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
    sessGen,            \* SocketAttachment.membershipEpoch of that socket
    \* --- PlanSyncObject.webSocketMessage for the one frame it handles
    pc,                 \* "idle" | "received" | "snapshot" | "confirm"
    frame,              \* [edits, replica, sess] that the frame carries; sess
                        \* is the attachment of the socket it came on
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
    authGen,            \* notification_epoch at the hello that gave the
                        \* current replica its authority, 0 = none
    editGen,            \* edit -> authGen when it was authored
    admittedGen         \* edit -> generation the server admitted it under

d1Vars     == <<memberActive, memberGen, membershipChanges, fenceDue>>
storeVars  == <<serverDoc, registry>>
connVars   == <<conn, sessGen>>
frameVars  == <<pc, frame, snapGen, attempt>>
deviceVars == <<replica, replicasUsed, authority, issue, localEdits, nextEdit>>
ghostVars  == <<authoredActive, authGen, editGen, admittedGen>>
vars == <<d1Vars, storeVars, connVars, frameVars, deviceVars, ghostVars>>

TypeOK ==
    /\ memberActive \in BOOLEAN
    /\ memberGen \in Nat
    /\ fenceDue \in BOOLEAN
    /\ serverDoc \subseteq Edits
    /\ registry \in [Replicas -> Nat]
    /\ conn \in {"connected", "offline"}
    /\ sessGen \in Nat
    /\ pc \in {"idle", "received", "snapshot", "confirm"}
    /\ frame.edits \subseteq Edits
    /\ frame.replica \in Replicas \cup {NoReplica}
    /\ frame.sess \in Nat
    /\ attempt \in 0..2
    /\ replica \in Replicas \cup {NoReplica}
    /\ authority \in BOOLEAN
    /\ issue \in Issues
    /\ localEdits \subseteq Edits
    /\ authoredActive \in [Edits -> BOOLEAN]
    /\ authGen \in Nat
    /\ editGen \in [Edits -> Nat]
    /\ admittedGen \in [Edits -> Nat]

Init ==
    /\ memberActive = TRUE
    /\ memberGen = 1
    /\ membershipChanges = 0
    /\ fenceDue = FALSE
    /\ serverDoc = {}
    /\ registry = [r \in Replicas |-> 0]
    /\ conn = "offline"
    /\ sessGen = 0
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
    /\ authGen = 0
    /\ editGen = [e \in Edits |-> 0]
    /\ admittedGen = [e \in Edits |-> 0]

-----------------------------------------------------------------------------
(* Owner and D1                                                            *)

\* src/lib/server/shared-plans.ts setPlanMemberRevoked(..., revoked = true),
\* called by revokeSharedPlanMember (src/api/routers/plans-control.ts). One D1
\* batch sets revoked_at and notification_epoch + 1. The route then awaits
\* fencePlanMember, modeled as WorkerFencesMember.
OwnerRevokesMember ==
    /\ memberActive
    /\ membershipChanges < MaxMembershipChanges
    /\ memberActive' = FALSE
    /\ memberGen' = memberGen + 1
    /\ membershipChanges' = membershipChanges + 1
    /\ fenceDue' = TRUE
    /\ UNCHANGED <<storeVars, connVars, frameVars, deviceVars, ghostVars>>

\* PlanSyncObject.fetch "/fence-member" (src/api/shared-plans.ts
\* fencePlanMember). It runs inside runSerialized, so it never interleaves
\* with webSocketMessage: pc = "idle". It closes the member's sockets that fail
\* hasAuthority (src/lib/server/plan-sync-authority.ts hasPlanSyncAuthority:
\* active member, and still in the session's generation). iOS sees the close
\* as a lost connection (SharedPlanWebSocketTransport didCloseWith ->
\* networkConnectionLost).
WorkerFencesMember ==
    /\ fenceDue
    /\ pc = "idle"
    /\ fenceDue' = FALSE
    /\ conn' = IF memberActive /\ (~ChecksSessionGeneration \/ memberGen = sessGen)
                 THEN conn ELSE "offline"
    /\ UNCHANGED <<memberActive, memberGen, membershipChanges, storeVars,
                   sessGen, frameVars, deviceVars, ghostVars>>

\* setPlanMemberRevoked(..., revoked = false), called by
\* reinstateSharedPlanMember: one D1 batch clears revoked_at and sets
\* notification_epoch + 1. No fence call.
OwnerReinstatesMember ==
    /\ ~memberActive
    /\ membershipChanges < MaxMembershipChanges
    /\ memberActive' = TRUE
    /\ memberGen' = memberGen + 1
    /\ membershipChanges' = membershipChanges + 1
    /\ UNCHANGED <<fenceDue, storeVars, connVars, frameVars, deviceVars,
                   ghostVars>>

-----------------------------------------------------------------------------
(* iOS device                                                              *)

\* A new local document with replica r. The bootstrap snapshot comes from
\* GET /api/v2/plans/{id}/sync: loadPlanSyncSnapshot (assertPlanMember) ->
\* PlanSyncObject.fetch "/snapshot" (hasAuthority). It records nothing about
\* r on the server and grants no authority: offlineMutationAuthority starts
\* FALSE.
NewReplica(r) ==
    /\ replica' = r
    /\ replicasUsed' = r
    /\ authority' = FALSE
    /\ authGen' = 0
    /\ issue' = "none"
    /\ localEdits' = {}

\* First open of the plan on this device (SharedPlanStore bootstrap with a
\* fresh replica ID; validatedBootstrapDocument).
DeviceBootstraps ==
    /\ replica = NoReplica
    /\ replicasUsed < MaxReplicas
    /\ memberActive
    /\ NewReplica(replicasUsed + 1)
    /\ UNCHANGED <<d1Vars, storeVars, connVars, frameVars, nextEdit,
                   authoredActive, editGen, admittedGen>>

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
    /\ UNCHANGED <<d1Vars, storeVars, connVars, frameVars, nextEdit,
                   authoredActive, editGen, admittedGen>>

\* The device learns of the removal: SharedPlanStore.refresh() does not find
\* the plan (removedPlanIDs -> .membershipRevoked, coordinator.stop()). A
\* device that stays offline may never take this step.
DeviceSeesRemoval ==
    /\ replica # NoReplica
    /\ issue = "none"
    /\ ~memberActive
    /\ issue' = "revoked"
    /\ conn' = "offline"
    /\ UNCHANGED <<d1Vars, storeVars, sessGen, frameVars, replica,
                   replicasUsed, authority, localEdits, nextEdit, ghostVars>>

\* SharedPlanSyncCoordinator connects: src/api/app.ts upgrade route
\* (assertPlanMember) -> PlanSyncObject.fetch "/connect"
\* (loadPlanSyncMembershipEpoch; the SocketAttachment records it as
\* membershipEpoch; sync_sessions row) -> hello via sendIfAuthorized with
\* mutationsEnabled = true -> SharedPlanWebSocketTransport.runLiveSession
\* publishes .connected before it sends a frame -> SharedPlanStore.
\* updateSyncStatus persists offlineMutationAuthority = true. The upgrade
\* carries no replica or actor ID; the first frame does.
DeviceConnects ==
    /\ replica # NoReplica
    /\ issue = "none"
    /\ conn = "offline"
    /\ memberActive
    /\ conn' = "connected"
    /\ sessGen' = memberGen
    /\ authority' = TRUE
    /\ authGen' = memberGen
    /\ UNCHANGED <<d1Vars, storeVars, frameVars, replica, replicasUsed, issue,
                   localEdits, nextEdit, authoredActive, editGen, admittedGen>>

\* Network loss, editor close, Retry Sync: SharedPlanSyncSession.disconnect();
\* PlanSyncObject.webSocketClose. A frame that the Durable Object already
\* received is still handled (pc unchanged).
DeviceDisconnects ==
    /\ conn = "connected"
    /\ conn' = "offline"
    /\ UNCHANGED <<d1Vars, storeVars, sessGen, frameVars, deviceVars,
                   ghostVars>>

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
    /\ editGen' = [editGen EXCEPT ![nextEdit] = authGen]
    /\ UNCHANGED <<d1Vars, storeVars, connVars, frameVars, replica,
                   replicasUsed, authority, issue, authGen, admittedGen>>

\* SharedPlanSyncSession.nextOutboundFrame: Automerge sync carries the local
\* changes that the server lacks, with this replicaID and actorID. The first
\* frame of a session goes out even with no local change (sync negotiation);
\* only that frame matters here, for a replica with no actor_registry row.
\* The Durable Object receives it, and webSocketMessage enters runSerialized.
\* Assumption: the Durable Object handles one frame at a time; a later frame
\* waits behind it and gets the same checks.
DeviceSendsFrame ==
    /\ conn = "connected"
    /\ pc = "idle"
    /\ \/ localEdits \ serverDoc # {}
       \/ RegistersOnEveryFrame /\ registry[replica] = 0
    /\ frame' = [edits |-> localEdits \ serverDoc, replica |-> replica,
                 sess |-> sessGen]
    /\ pc' = "received"
    /\ UNCHANGED <<d1Vars, storeVars, connVars, snapGen, attempt, deviceVars,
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

\* The generation that the commit binds the replica to and admits the edits
\* under: attachment.membershipEpoch (the snapshot's frameMember epoch must
\* equal it). Before the fix: the snapshot's notificationEpoch.
BindGen == IF ChecksSessionGeneration THEN frame.sess ELSE snapGen

\* Step 1: `if (!(await this.hasAuthority(attachment, true)))
\*    return this.closeProtocol(socket, "membership_revoked", 4403)`;
\* hasPlanSyncAuthority requires an active member still in
\* attachment.membershipEpoch. Then, with no await on D1 in between and
\* inside runSerialized: registerPlanActorForSession in
\* src/lib/server/plan-actor-authority.ts against actor_registry. A known
\* replica must carry the session's generation; a new replica must hold no
\* change that the server lacks. A failure throws
\* PlanDocumentError("unregistered_plan_actor"), closed with 4422. A frame
\* with no new change commits the registration in the transactionSync at
\* the end of webSocketMessage, with no await before it.
ServerChecksFrameAuthority ==
    /\ pc = "received"
    /\ LET row == registry[frame.replica]
           d1OK == \/ ~ChecksD1Membership
                   \/ memberActive /\ (~ChecksSessionGeneration
                                       \/ memberGen = frame.sess)
           regOK == IF row # 0
                      THEN ~ChecksStoredEpoch \/ row = frame.sess
                      ELSE ~ChecksNewReplicaHeads \/ frame.edits = {}
       IN IF ~d1OK THEN /\ Reject("revoked")
                        /\ UNCHANGED registry
          ELSE IF RegistersOnEveryFrame /\ ~regOK
            THEN /\ Reject("unavailable")
                 /\ UNCHANGED registry
          ELSE IF frame.edits = {}
            THEN /\ registry' = IF row = 0
                                  THEN [registry EXCEPT ![frame.replica] = frame.sess]
                                  ELSE registry
                 /\ pc' = "idle"
                 /\ frame' = NoFrame
                 /\ UNCHANGED <<snapGen, attempt, issue, conn>>
          ELSE /\ pc' = "snapshot"
               /\ attempt' = 0
               /\ UNCHANGED <<registry, frame, snapGen, issue, conn>>
    /\ UNCHANGED <<d1Vars, serverDoc, sessGen, replica, replicasUsed,
                   authority, localEdits, nextEdit, ghostVars>>

\* validateCandidateForAuthority, one attempt: loadPlanSyncAuthoritySnapshot
\* (null when the member is revoked) -> actorAuthorities ->
\* preparePlanActorAuthorities in src/lib/server/plan-actor-authority.ts
\* (frameMember.notificationEpoch must equal attachment.membershipEpoch; an
\* existing actor or replica row must carry frameMember.notificationEpoch;
\* no row binds at frameMember.notificationEpoch) -> validatePlanMutation
\* (every new change is by the frame actor) -> prepareNotificationOutbox ->
\* setAlarm. A failure throws PlanDocumentError("unregistered_plan_actor").
ServerTakesAuthoritySnapshot ==
    /\ pc = "snapshot"
    /\ LET row == registry[frame.replica]
           memberListed == ~ChecksD1Membership \/ memberActive
           sessionOK == \/ ~ChecksD1Membership
                        \/ ~ChecksSessionGeneration
                        \/ memberGen = frame.sess
           rowOK == \/ ~ChecksD1Membership
                    \/ ~ChecksStoredEpoch
                    \/ row = 0
                    \/ row = memberGen
       IN IF memberListed /\ sessionOK /\ rowOK
            THEN /\ snapGen' = memberGen
                 /\ pc' = "confirm"
                 /\ UNCHANGED <<frame, attempt, issue, conn>>
            ELSE Reject("unavailable")
    /\ UNCHANGED <<d1Vars, storeVars, sessGen, replica, replicasUsed,
                   authority, localEdits, nextEdit, ghostVars>>

\* validateCandidateForAuthority: the `confirmation` re-read. An equal
\* authoritySnapshotDigest returns, and webSocketMessage commits in one
\* ctx.storage.transactionSync with no await in between: plan_document,
\* actor_registry upsert (actorBinding ?? registration), ledgers, outbox,
\* sync_sessions, frame_receipts. A different digest retries (3 attempts in
\* all), then throws unregistered_plan_actor. A D1 change after this read
\* and before the commit is the same, for the Durable Object, as a D1 change
\* just after this step, so the read and the commit are one step here.
ServerConfirmsAndCommits ==
    /\ pc = "confirm"
    /\ LET confirmed == \/ ~ChecksD1Membership
                        \/ memberActive /\ memberGen = snapGen
       IN IF confirmed
            THEN /\ serverDoc' = serverDoc \cup frame.edits
                 /\ registry' = [registry EXCEPT ![frame.replica] = BindGen]
                 /\ admittedGen' = [e \in Edits |->
                        IF e \in frame.edits \ serverDoc THEN BindGen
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
    /\ UNCHANGED <<d1Vars, sessGen, replica, replicasUsed, authority,
                   localEdits, nextEdit, authoredActive, authGen, editGen>>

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
\* the generation whose hello gave its replica the authority that the edit
\* was made under.
ReplicaGenerationBinding ==
    \A e \in serverDoc : admittedGen[e] = editGen[e]

\* Expected to FAIL: proves that the model can admit edits at all, so a
\* pass of the two invariants above is not vacuous.
NoEditEverAdmitted ==
    serverDoc = {}

=============================================================================
