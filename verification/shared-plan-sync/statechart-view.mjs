// Plain-English labels for MembershipFence.tla, for the /statechart skill
// (pass this file with its --view option). Labels say what a person sees:
// the member's access, what the iPhone holds, and what the server does with
// the frame it is handling.

export const title = "Shared Plan membership fence: removed member's edits";

const membership = (v) => (v.memberActive ? "has access" : "removed");

const device = (v) => {
  if (v.replica === 0) return "no plan copy";
  if (v.issue === "revoked") return "shows the removal";
  if (v.issue === "unavailable") return "copy quarantined";
  const unsent = v.localEdits.filter((e) => !v.serverDoc.includes(e));
  const whileRemoved = unsent.some((e) => v.authoredActive[e] === false);
  const link = v.conn === "connected" ? "online" : "offline";
  if (whileRemoved) return `${link}, holds an edit made while removed`;
  if (unsent.length > 0) return `${link}, holds unsent edits`;
  return `${link}, nothing to send`;
};

const server = (v) => {
  if (v.pc === "idle") return "idle";
  if (v.pc === "received") return "frame queued";
  return "checking access";
};

export const state = (v) => ({
  Membership: membership(v),
  iPhone: device(v),
  Server: server(v),
});

export const step = (action, from, to) => {
  switch (action) {
    case "OwnerRevokesMember":
      return "the owner removes the member";
    case "OwnerReinstatesMember":
      return "the owner reinstates the member";
    case "WorkerFencesMember":
      return "the server closes the removed member's socket";
    case "DeviceBootstraps":
      return "the iPhone downloads the plan";
    case "DeviceRebuildsAfterReinstatement":
      return "the iPhone starts a fresh copy after reinstatement";
    case "DeviceRotatesAfterUnregistered":
      return "the iPhone archives the rejected copy and starts a fresh one";
    case "DeviceSeesRemoval":
      return "the iPhone learns of the removal";
    case "DeviceConnects":
      return to.sessPres === 0
        ? "the iPhone connects without a generation"
        : to.sessPres === to.memberGen
          ? "the iPhone connects with its copy's generation"
          : "the iPhone connects with an older generation";
    case "DeviceDisconnects":
      return "the iPhone goes offline";
    case "DeviceAuthorsEdit":
      return from.memberActive
        ? "the user edits the plan"
        : "the user edits the plan [while removed]";
    case "DeviceSendsFrame":
      return from.localEdits.some((e) => !from.serverDoc.includes(e))
        ? "the iPhone sends its edits"
        : "the iPhone sends its first sync frame";
    case "ServerChecksFrameAuthority":
      if (to.pc !== "idle") return "the server sees access";
      if (to.issue !== from.issue || to.conn !== from.conn)
        return to.issue === "revoked"
          ? "the server rejects the frame: no access in this generation"
          : "the server rejects the replica";
      return "the server records the replica's generation";
    case "ServerTakesAuthoritySnapshot":
      return to.pc === "idle"
        ? "the server rejects the replica"
        : "the server reads membership";
    case "ServerConfirmsAndCommits":
      if (to.serverDoc.length > from.serverDoc.length)
        return "the server saves the edits to the plan";
      return to.pc === "idle"
        ? "the server rejects the replica"
        : "membership changed, the server reads again";
    default:
      return action;
  }
};
