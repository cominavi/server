#!/usr/bin/env bash
# Model-checks the Shared Plan membership fence (MembershipFence.tla) with a
# pinned TLC and compares every run with its expected outcome.
#
#   verification/shared-plan-sync/run.sh [OUT_DIR]
#
# Exit 0: every run matched its expectation (see the RUNS table).
# Exit 1: a run did not match. Read the printed log, then follow
#         .claude/skills/verify-shared-plan-sync/SKILL.md.
# Exit 2: the tool could not run (Java, download, checksum).
#
# Environment: JAVA (java binary, default `java`), COMINAVI_TLA_CACHE
# (default ~/.cache/cominavi-tla), COMINAVI_IOS_REPO (iOS checkout for the
# coverage check, default ../ios beside the repo root).
set -euo pipefail

TLA_VERSION="v1.7.4"
TLA_URL="https://github.com/tlaplus/tlaplus/releases/download/${TLA_VERSION}/tla2tools.jar"
TLA_SHA256="936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
skill="$repo/.claude/skills/verify-shared-plan-sync/SKILL.md"
spec="$here/MembershipFence.tla"

out="${1:-}"
if [ -z "$out" ]; then
  out="$(mktemp -d "${TMPDIR:-/tmp}/cominavi-membership-fence.XXXXXX")"
else
  mkdir -p "$out"
fi

# --- pinned TLC -------------------------------------------------------------
cache="${COMINAVI_TLA_CACHE:-$HOME/.cache/cominavi-tla}/$TLA_VERSION"
jar="$cache/tla2tools.jar"
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
if [ ! -f "$jar" ]; then
  mkdir -p "$cache"
  echo "Downloading tla2tools.jar $TLA_VERSION to $cache"
  curl -fsSL -o "$jar.part" "$TLA_URL" || { echo "download failed: $TLA_URL" >&2; exit 2; }
  mv "$jar.part" "$jar"
fi
actual="$(sha256 "$jar")"
if [ "$actual" != "$TLA_SHA256" ]; then
  echo "tla2tools.jar checksum mismatch: got $actual, want $TLA_SHA256 ($jar)" >&2
  exit 2
fi
java="${JAVA:-java}"
if ! "$java" -version >/dev/null 2>&1; then
  echo "No working Java. Install Java 11 or later, or set JAVA=/path/to/java." >&2
  exit 2
fi

# --- coverage drift ---------------------------------------------------------
# Compares the covered files with the sync commits recorded in SKILL.md.
drift=""
ios_unchecked=0
if [ -f "$skill" ]; then
  sync_server="$(sed -n 's/^Server sync commit: `\([0-9a-f]\{40\}\)`.*/\1/p' "$skill" | head -n1)"
  sync_ios="$(sed -n 's/^iOS sync commit: `\([0-9a-f]\{40\}\)`.*/\1/p' "$skill" | head -n1)"
  ios_repo="${COMINAVI_IOS_REPO:-$repo/../ios}"
  while IFS= read -r path; do
    case "$path" in
      ios/*)
        rel="${path#ios/}"
        if [ -n "$sync_ios" ] && git -C "$ios_repo" cat-file -e "$sync_ios" 2>/dev/null; then
          if ! git -C "$ios_repo" diff --quiet "$sync_ios" -- "$rel" 2>/dev/null; then
            drift="$drift\n  $path (changed since iOS sync commit ${sync_ios:0:12})"
          fi
        else
          ios_unchecked=1
        fi
        ;;
      *)
        if [ -z "$sync_server" ] || ! git -C "$repo" diff --quiet "$sync_server" -- "$path"; then
          drift="$drift\n  $path (changed since server sync commit ${sync_server:0:12})"
        fi
        ;;
    esac
  done < <(sed -n -E 's/^\| `((src|ios)\/[^`]*)`.*/\1/p' "$skill" | sort -u)
else
  drift="\n  (no $skill: coverage not checked)"
fi

# --- runs -------------------------------------------------------------------
# name | constants | invariant | expected
#   constants: MaxEdits,MaxMembershipChanges,MaxReplicas,Client,
#              RequireGeneration,Break
#   Client:    presents (the iOS app presents its replica's generation) or
#              legacy (an iOS build from before cominavi/cominavi#69)
#   expected:  pass, or violated (the invariant must fail), or
#              finding (violated, and it is a known bug in the current code)
#   legacy/*:  F1 offline stays open for clients that present no generation
#              until COMINAVI_SYNC_REQUIRE_MEMBERSHIP_GENERATION is "true".
#   legacy+switch/*: the switch is on, and the device starts with a replica
#              that a legacy session bound before the flip (LegacyRowAtStart).
#              Only that replica can still sync.
#   pre-fix:   the code before the fix of finding F1; it must still fail
RUNS="
code/revoked-edits                  |4,5,4,presents,FALSE,none                     |RevokedEditsNeverAdmitted |pass
code/generation-binding             |4,5,4,presents,FALSE,none                     |ReplicaGenerationBinding  |pass
code/reachable                      |4,5,4,presents,FALSE,none                     |NoEditEverAdmitted        |violated
code+switch/revoked-edits           |4,5,4,presents,TRUE,none                      |RevokedEditsNeverAdmitted |pass
legacy/edits                        |4,5,4,legacy,FALSE,none                       |RevokedEditsNeverAdmitted |finding
legacy/generation                   |4,5,4,legacy,FALSE,none                       |ReplicaGenerationBinding  |finding
legacy+switch/edits                 |4,5,4,legacy,TRUE,none                        |RevokedEditsNeverAdmitted |pass
legacy+switch/generation            |4,5,4,legacy,TRUE,none                        |ReplicaGenerationBinding  |pass
legacy+switch/reachable             |4,5,4,legacy,TRUE,none                        |NoEditEverAdmitted        |violated
code+break-frame/edits              |4,5,4,presents,FALSE,no_frame_membership      |RevokedEditsNeverAdmitted |violated
legacy+switch+break-epoch/edits     |4,5,4,legacy,TRUE,no_epoch_check              |RevokedEditsNeverAdmitted |violated
legacy+switch+break-epoch/generation|4,5,4,legacy,TRUE,no_epoch_check              |ReplicaGenerationBinding  |violated
code+break-presented/edits          |4,5,4,presents,FALSE,no_presented_check       |RevokedEditsNeverAdmitted |violated
code+break-presented/generation     |4,5,4,presents,FALSE,no_presented_check       |ReplicaGenerationBinding  |violated
code+break-ios-overwrite/edits      |4,5,4,presents,FALSE,ios_overwrites_generation|RevokedEditsNeverAdmitted |violated
code+break-ios-overwrite/generation |4,5,4,presents,FALSE,ios_overwrites_generation|ReplicaGenerationBinding  |violated
pre-fix/edits                       |4,5,4,legacy,FALSE,pre_fix                    |RevokedEditsNeverAdmitted |violated
pre-fix/generation                  |4,5,4,legacy,FALSE,pre_fix                    |ReplicaGenerationBinding  |violated
"

trim() { printf '%s' "$1" | sed 's/^ *//;s/ *$//'; }
start=$(date +%s)
failures=0
printf '%-36s %-26s %-9s %-9s %s\n' RUN INVARIANT EXPECTED RESULT MATCH
while IFS='|' read -r name consts inv expect; do
  name="$(trim "$name")"; [ -z "$name" ] && continue
  consts="$(trim "$consts")"; inv="$(trim "$inv")"; expect="$(trim "$expect")"
  IFS=',' read -r edits changes replicas client require brk <<EOF
$consts
EOF
  dir="$out/$name"
  mkdir -p "$dir"
  cp "$spec" "$dir/MembershipFence.tla"
  cat > "$dir/MembershipFence.cfg" <<EOF
SPECIFICATION Spec
CONSTANTS
  MaxEdits = $edits
  MaxMembershipChanges = $changes
  MaxReplicas = $replicas
  Client = "$client"
  RequireGeneration = $require
  Break = "$brk"
INVARIANT TypeOK
INVARIANT $inv
CHECK_DEADLOCK FALSE
EOF
  log="$dir/tlc.out"
  ( cd "$dir" && "$java" -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 \
      -config MembershipFence.cfg -metadir "$dir/states" -cleanup \
      MembershipFence.tla ) > "$log" 2>&1 || true
  if grep -q "Invariant $inv is violated" "$log"; then result=violated
  elif grep -q "Model checking completed. No error has been found." "$log"; then result=pass
  else result=error; fi
  case "$expect" in
    finding) want=violated ;;
    *) want="$expect" ;;
  esac
  if [ "$result" = "$want" ]; then match=ok; else match=MISMATCH; failures=$((failures + 1)); fi
  printf '%-36s %-26s %-9s %-9s %s\n' "$name" "$inv" "$expect" "$result" "$match"
  if [ "$match" != ok ] || [ "$expect" = finding ]; then echo "    log: $log"; fi
done <<EOF
$RUNS
EOF

echo
echo "TLC $TLA_VERSION, $(( $(date +%s) - start ))s, outputs in $out"
if [ -n "$drift" ]; then
  printf 'Covered code changed since the sync commit:%b\n' "$drift"
  echo "Check that MembershipFence.tla still describes it before you trust a pass (SKILL.md, Update)."
fi
if [ "$ios_unchecked" = 1 ]; then
  echo "iOS coverage not checked: no iOS checkout with the iOS sync commit at $ios_repo (set COMINAVI_IOS_REPO)."
fi
if [ "$failures" -gt 0 ]; then
  echo "RESULT: $failures run(s) did not match. Follow SKILL.md: real bug or modeling error."
  exit 1
fi
echo "RESULT: all runs matched. The membership fence holds within the bounds (see SKILL.md)."
