#!/bin/bash
# Prepares Google Cloud for the security event detection (spec 1.228, Plan E): the audit log sink, the Data Access logs, the
# canary bucket and the one-year archive. Run it by hand, one step at a time:
#
#   scripts/security-audit-setup.sh                    # lists the steps, does nothing
#   scripts/security-audit-setup.sh --dry-run all      # only reads, and prints every command it would run
#   scripts/security-audit-setup.sh audit-sink         # one step
#   scripts/security-audit-setup.sh all                # every step but the retention lock
#   scripts/security-audit-setup.sh lock-archive       # IRREVERSIBLE, own confirmation
#
# Every step looks first whether it is done. Every change is printed and needs a «y»; any other answer and any error stop the
# script. There is no flag that says yes. Before a change the script opens a maintenance window of its own, so that its work does not
# lock the project, and closes it at the end, also after an error or Ctrl-C. It never closes a window somebody else opened. Runs with the macOS bash 3.2. Filters and checks: security-audit-setup.logic.mjs.
set -euo pipefail

export PROJECT='bkaiser-org'
REGION='europe-west6'
TOPIC='security-audit'
AUDIT_SINK='security-audit-sink'
ARCHIVE_SINK='security-archive-sink'
ARCHIVE_BUCKET="${PROJECT}-security-archive"
EXCLUSION='security-storage-reads'
HEARTBEAT='heartbeat'   # AUDIT_HEARTBEAT_OBJECT of libs/security/event/util/src/lib/audit-entry.ts
HEARTBEAT_ROLE='roles/storage.legacyObjectReader'   # reads an object whose name is known, lists nothing
RUNTIME_ROLES='roles/logging.privateLogViewer roles/firebaserules.viewer'

HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
WINDOW_ID="setup-$$-$(date +%s)"
WINDOW=''
FINISHED=''   # set at every regular end: bash 3.2 reports 0 to the EXIT trap when «set -u» stopped the script
finish() {
  local code=$?
  if [ "$code" = 0 ] && [ -z "$FINISHED" ]; then
    code=1
    printf '\n✖ The script stopped before its end. Run it again: what is done is skipped.\n' >&2
  fi
  rm -rf "$TMP"
  if [ -n "$WINDOW" ]; then
    node "$HERE/security-window.mjs" close maintenance --id "$WINDOW_ID" || printf '! The maintenance window of this script could not be closed. It ends by itself after 15 minutes.\n' >&2
  fi
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
DRY=''
OUT="$TMP/out"
ANSWER=''
export CANARY_BUCKET='' RUNTIME_SA=''

say() { printf '%s\n' "$*"; }
title() { printf '\n== %s\n' "$*"; }
die() { printf '\n✖ %s\n' "$*" >&2; exit 1; }
# logic <command> [arguments]: the answer is in $ANSWER. A crash stops the script: it must never read as an empty answer, and
# bash ignores «set -e» inside `if` and before `||`, so the check is explicit.
logic() { ANSWER="$(node "$HERE/security-audit-setup.logic.mjs" "$@")" || die "The check «$1» failed. Nothing was changed after it."; }

ask() {
  local answer=''
  printf '   Do it? [y/N] '
  read -r answer || true
  printf '\n'
  [ "$answer" = 'y' ] || [ "$answer" = 'Y' ] || die 'Stopped. This change was not made, and nothing after it.'
}

# Before every change: opens the window of this script, or extends it. Without it W5 could lock the project for everybody.
open_window() {
  WINDOW=1   # before the call: one that fails half-way is closed too
  node "$HERE/security-window.mjs" open maintenance 15 --id "$WINDOW_ID" \
    || die 'The maintenance window could not be opened, so this change was not made. Sign in with: gcloud auth application-default login'
}

# change <what it does, in plain words> <command...>: the only way this script changes anything in Google Cloud
change() {
  say "-> $1"
  shift
  printf '   '; printf '%q ' "$@"; printf '\n'
  if [ -n "$DRY" ]; then say '   (dry run: not done)'; return 0; fi
  ask
  open_window
  "$@" > "$TMP/change.out" || { cat "$TMP/change.out"; die 'The command failed. Nothing after it was done.'; }
  say '   done'
}

# describe <command...>: writes what it prints to $OUT; returns 1 when the thing does not exist. Any other error stops the script.
describe() {
  if "$@" > "$OUT" 2> "$TMP/err"; then return 0; fi
  if grep -qE 'NOT_FOUND|not found: 404' "$TMP/err"; then : > "$OUT"; return 1; fi
  cat "$TMP/err" >&2
  die "Could not read the current state: $1 $2 $3"
}
must_read() { describe "$@" || die "Not found: $*"; }

# ---- values both the functions and this script need ------------------------------------------------------------------
env_file() {
  if [ -n "${SECURITY_ENV_FILE:-}" ]; then say "$SECURITY_ENV_FILE"; return; fi
  local own git_dir common
  own="$(dirname "$HERE")/apps/functions/.env.security"
  if [ -f "$own" ]; then say "$own"; return; fi
  # checked one by one: a failed «git rev-parse» is an empty answer, and «cd ""» would stay in this worktree
  git_dir="$(cd "$HERE" && git rev-parse --git-common-dir)" || return 1
  [ -n "$git_dir" ] || return 1
  common="$(cd "$HERE" && cd "$git_dir" && pwd)" || return 1
  say "$(dirname "$common")/apps/functions/.env.security"   # the main checkout: it survives the worktree
}
value_of() { [ -f "$ENV_FILE" ] || return 0; sed -n "s/^$1=//p" "$ENV_FILE" | tail -1 | tr -d "\"' "; }

find_env_file() {
  ENV_FILE="$(env_file)" || die 'Could not find out where apps/functions/.env.security belongs.'
  [ ! -e "$ENV_FILE" ] || [ -r "$ENV_FILE" ] || die "Cannot read $ENV_FILE."
}

load_values() {
  find_env_file
  CANARY_BUCKET="$(value_of SECURITY_CANARY_BUCKET)"
  [ -n "$CANARY_BUCKET" ] && return 0
  [ -n "$DRY" ] || die "SECURITY_CANARY_BUCKET is missing in $ENV_FILE. Run the step «values» first."
  CANARY_BUCKET="${PROJECT}-example"
  say "   (no SECURITY_CANARY_BUCKET yet: this dry run uses the name $CANARY_BUCKET)"
}
load_runtime_sa() {
  [ -n "$RUNTIME_SA" ] && return 0
  RUNTIME_SA="$(value_of SECURITY_RUNTIME_SA)"
  if [ -z "$RUNTIME_SA" ]; then
    must_read gcloud functions describe getEcho --gen2 "--region=$REGION" "--project=$PROJECT" '--format=value(serviceConfig.serviceAccountEmail)'
    RUNTIME_SA="$(cat "$OUT")"
  fi
}

step_values() {
  title "values: the names the functions need, in the git-ignored file apps/functions/.env.security"
  find_env_file
  say "   file: $ENV_FILE"
  local name=''
  if [ -z "$(value_of SECURITY_CANARY_BUCKET)" ]; then
    logic suggest-bucket; name="$ANSWER"
    say '-> Add a name for the canary bucket. It must not tell what the bucket is for, and it must not be published.'
    say "   SECURITY_CANARY_BUCKET=$name"
    if [ -n "$DRY" ]; then say '   (dry run: not done)'; else
      ask
      [ -f "$ENV_FILE" ] && [ -n "$(tail -c1 "$ENV_FILE")" ] && printf '\n' >> "$ENV_FILE"
      printf 'SECURITY_CANARY_BUCKET=%s\n' "$name" >> "$ENV_FILE"
      say '   done'
    fi
  else say '✓ SECURITY_CANARY_BUCKET is set'; fi
  if [ -n "$(value_of SECURITY_TRUSTED_EXPORTERS)" ]; then say '✓ SECURITY_TRUSTED_EXPORTERS is set'; else
    say '✓ SECURITY_TRUSTED_EXPORTERS is empty: every Firestore export raises an alarm (W6). Backups are not exports.'
    say '  Only if a scheduled export job is added: put its service account here by hand (several with a comma).'
  fi
  say '  Changed values reach the functions with the next pnpm run deploy:functions.'
}

# may <role> <member>: whether the policy in $OUT grants it
may() { logic has-binding "$OUT" "$1" "$2"; [ "$ANSWER" = 'yes' ]; }

# project_role <role>: the functions' account gets one more role
project_role() {
  must_read gcloud projects get-iam-policy "$PROJECT" --format=json
  if may "$1" "serviceAccount:$RUNTIME_SA"; then say "✓ $1 is granted"; return 0; fi
  change "Give the functions' account ($RUNTIME_SA) the role $1 in the project $PROJECT. Free." \
    gcloud projects add-iam-policy-binding "$PROJECT" "--member=serviceAccount:$RUNTIME_SA" "--role=$1" --condition=None --format=none
}
step_roles() {
  title "roles: the forensic report reads the platform logs and the rules releases"
  find_env_file
  load_runtime_sa
  local role
  for role in $RUNTIME_ROLES; do project_role "$role"; done
}

# check_bucket <name> <canary|archive>: 0 = there and right, 1 = not there; stops when it is there but different
check_bucket() {
  describe gcloud storage buckets describe "gs://$1" "--project=$PROJECT" --format=json || return 1
  logic bucket-problems "$OUT" "$2"
  [ -z "$ANSWER" ] || die "The bucket gs://$1 exists, but: $(printf '%s' "$ANSWER" | tr '\n' ';'). This script does not change an existing bucket."
  return 0
}
step_canary_bucket() {
  title "canary-bucket: a bucket nobody has a reason to open, and in it the one object the sweep reads as a heartbeat"
  load_values; load_runtime_sa
  if check_bucket "$CANARY_BUCKET" canary; then say "✓ gs://$CANARY_BUCKET exists"; else
    change "Create the private bucket gs://$CANARY_BUCKET in Zurich. Any read of it raises W9, yours in the console too. No cost worth naming." \
      gcloud storage buckets create "gs://$CANARY_BUCKET" "--project=$PROJECT" "--location=$REGION" --uniform-bucket-level-access --public-access-prevention
  fi
  # The right is given after the object was made, so it also tells that the object is there: looking for the object would be a read
  # of the canary bucket and raise W9.
  if describe gcloud storage buckets get-iam-policy "gs://$CANARY_BUCKET" --format=json && may "$HEARTBEAT_ROLE" "serviceAccount:$RUNTIME_SA"; then
    say "✓ the sweep may read the object «${HEARTBEAT}»"
  else
    printf 'ok\n' > "$TMP/$HEARTBEAT"
    change "Put the small object «${HEARTBEAT}» into the bucket. The sweep reads it every 10 minutes; if that stops arriving as an audit entry, the watchdog raises an alarm." \
      gcloud storage cp "$TMP/$HEARTBEAT" "gs://$CANARY_BUCKET/$HEARTBEAT" "--project=$PROJECT"
    change "Let the functions' account ($RUNTIME_SA) read objects of this bucket whose name it knows. It may not list, write or delete. Free." \
      gcloud storage buckets add-iam-policy-binding "gs://$CANARY_BUCKET" "--member=serviceAccount:$RUNTIME_SA" "--role=$HEARTBEAT_ROLE" --format=none
  fi
}

# sink <name> <destination> <audit|archive> <filter> <what for>: creates or corrects the sink; $WRITER is the account that writes for it
sink() {
  if describe gcloud logging sinks describe "$1" "--project=$PROJECT" --format=json; then
    logic sink-state "$OUT" "$2" "$3"
    case "$ANSWER" in
      same) say "✓ the sink $1 exists with this filter" ;;
      foreign) die "The sink $1 exists but writes somewhere else. Look at it in the console before you go on." ;;
      differs) change "Give the existing sink $1 the current filter and switch it on." gcloud logging sinks update "$1" "--project=$PROJECT" "--log-filter=$4" --no-disabled --format=none ;;
      *) die "Unexpected answer about the sink $1: $ANSWER" ;;
    esac
  else
    change "$5" gcloud logging sinks create "$1" "$2" "--project=$PROJECT" "--log-filter=$4" --format=none
  fi
  WRITER='WRITER-IDENTITY-OF-THE-NEW-SINK'
  if describe gcloud logging sinks describe "$1" "--project=$PROJECT" --format=json; then logic field "$OUT" writerIdentity; WRITER="$ANSWER"
  elif [ -z "$DRY" ]; then die "The sink $1 was not created."; fi
  [ -n "$WRITER" ] || die "The sink $1 has no writer identity."
}

step_audit_sink() {
  title "audit-sink: the security-relevant audit entries go to the function securityAudit"
  load_values; load_runtime_sa
  local filter
  logic audit-filter; filter="$ANSWER"
  if describe gcloud pubsub topics describe "$TOPIC" "--project=$PROJECT" --format=json; then say "✓ the topic $TOPIC exists"; else
    change "Create the Pub/Sub topic $TOPIC. Free at our volume (the first 10 GiB a month cost nothing)." gcloud pubsub topics create "$TOPIC" "--project=$PROJECT"
  fi
  say "   filter: ${#filter} of 20000 characters"
  sink "$AUDIT_SINK" "pubsub.googleapis.com/projects/$PROJECT/topics/$TOPIC" audit "$filter" \
    "Create the log sink $AUDIT_SINK: copies of the audit entries the detection knows go to the topic. Routing is free."
  if describe gcloud pubsub topics get-iam-policy "$TOPIC" "--project=$PROJECT" --format=json && may roles/pubsub.publisher "$WRITER"; then
    say '✓ the sink may publish to the topic'
  else
    change "Let the sink publish to the topic $TOPIC." \
      gcloud pubsub topics add-iam-policy-binding "$TOPIC" "--project=$PROJECT" "--member=$WRITER" --role=roles/pubsub.publisher --format=none
  fi
}

step_data_access() {
  title "data-access: Google also logs changed passwords, secret reads and reads of the canary bucket"
  load_values
  local filter added
  logic exclusion-filter; filter="$ANSWER"
  # the exclusion first: without it every read of a file would be stored
  must_read gcloud logging sinks describe _Default "--project=$PROJECT" --format=json
  logic exclusion-state "$OUT" "$EXCLUSION"
  case "$ANSWER" in
    same) say '✓ _Default leaves out the Storage reads of the other buckets' ;;
    absent) change 'Do not store the Storage read entries of any bucket but the canary bucket. Saves log storage (USD 0.50 per GiB above 50 GiB a month).' \
      gcloud logging sinks update _Default "--project=$PROJECT" "--add-exclusion=name=$EXCLUSION,filter=$filter" --format=none ;;
    differs) change "Correct the filter of the exclusion $EXCLUSION in _Default and switch it on." \
      gcloud logging sinks update _Default "--project=$PROJECT" "--update-exclusion=name=$EXCLUSION,filter=$filter,disabled=" --format=none ;;
    *) die "Unexpected answer about the exclusion: $ANSWER" ;;
  esac
  must_read gcloud projects get-iam-policy "$PROJECT" --format=json
  cp "$OUT" "$TMP/policy.json"
  logic merge-policy "$TMP/policy.json" "$TMP/policy-new.json"; added="$ANSWER"
  if [ -z "$added" ]; then say '✓ the Data Access logs are on'; return 0; fi
  say '   What changes in the project policy (all access stays as it is; the etag stops a parallel change from being lost):'
  diff -u "$TMP/policy.json" "$TMP/policy-new.json" | grep -E '^[+-]' | grep -vE '^(\+\+\+|---)' | sed 's/^/     /' || true
  change "Switch on these Data Access logs: $(printf '%s' "$added" | tr '\n' ';' | sed 's/;/; /g'). Cost: log storage, free below 50 GiB a month." \
    gcloud projects set-iam-policy "$PROJECT" "$TMP/policy-new.json" --format=none
}

step_archive() {
  title "archive: the raw logs for one year, in Zurich"
  load_values
  local filter
  logic archive-filter; filter="$ANSWER"
  say '   These logs hold personal data (addresses, e-mails, links). After «lock-archive» nobody can delete them early.'
  if check_bucket "$ARCHIVE_BUCKET" archive; then say "✓ gs://$ARCHIVE_BUCKET exists"; else
    logic lifecycle "$TMP/lifecycle.json"
    change "Create the private bucket gs://$ARCHIVE_BUCKET: Zurich, Archive class, each file kept 365 days and deleted after 366. Cost: storage about CHF 0.05 a month, writing about USD 0.30 a month." \
      gcloud storage buckets create "gs://$ARCHIVE_BUCKET" "--project=$PROJECT" "--location=$REGION" --default-storage-class=ARCHIVE \
      --uniform-bucket-level-access --public-access-prevention --retention-period=365d "--lifecycle-file=$TMP/lifecycle.json"
  fi
  sink "$ARCHIVE_SINK" "storage.googleapis.com/$ARCHIVE_BUCKET" archive "$filter" \
    "Create the log sink $ARCHIVE_SINK: function, sign-in and audit logs are copied to the archive once an hour. Routing is free."
  if describe gcloud storage buckets get-iam-policy "gs://$ARCHIVE_BUCKET" --format=json && may roles/storage.objectCreator "$WRITER"; then
    say '✓ the sink may write to the archive'
  else
    change 'Let the sink create files in the archive (not read, change or delete them).' \
      gcloud storage buckets add-iam-policy-binding "gs://$ARCHIVE_BUCKET" "--member=$WRITER" --role=roles/storage.objectCreator --format=none
  fi
  say '  The first files appear after 2 to 3 hours. Check them, then run the separate step «lock-archive».'
}

step_lock_archive() {
  title 'lock-archive: make the one-year retention permanent'
  local typed=''
  check_bucket "$ARCHIVE_BUCKET" archive || die "The bucket gs://$ARCHIVE_BUCKET does not exist. Run the step «archive» first."
  logic bucket-locked "$OUT"
  if [ "$ANSWER" = 'yes' ]; then say '✓ the retention is locked'; return 0; fi
  # Google does not document a log sink that writes into a bucket with a retention policy: only arrived files prove it.
  must_read gcloud storage objects list "gs://$ARCHIVE_BUCKET/**" '--format=json(name,creation_time)'
  logic archive-freshness "$OUT"
  [ -z "$ANSWER" ] || die "Not locked: $ANSWER."
  say '✓ log files have arrived within the last 2 days'
  say "-> Lock the retention of gs://$ARCHIVE_BUCKET at 365 days."
  say '   THIS CAN NEVER BE UNDONE, by nobody, Google support included. Until each file is one year old it cannot be deleted,'
  say '   the bucket cannot be deleted while a file is in it, and the project bkaiser-org cannot be deleted either.'
  say '   The period can be made longer later, never shorter. A deletion request of a member does not reach these logs.'
  say '   Look at a few of the files first: is everything in them that you want to keep, and nothing that you must not keep?'
  set -- gcloud storage buckets update "gs://$ARCHIVE_BUCKET" --lock-retention-period
  printf '   '; printf '%q ' "$@"; printf '\n'
  if [ -n "$DRY" ]; then say '   (dry run: not done)'; return 0; fi
  printf '   Type the name of the bucket to lock it: '
  read -r typed || true
  printf '\n'
  [ "$typed" = "$ARCHIVE_BUCKET" ] || die 'That is not the name of the bucket. Nothing was locked.'
  # gcloud asks once more. After a no it prints «Abort» and still exits with 0, so only the bucket itself tells what happened.
  open_window
  "$@" || say '! gcloud reported an error.'
  must_read gcloud storage buckets describe "gs://$ARCHIVE_BUCKET" "--project=$PROJECT" --format=json
  logic bucket-locked "$OUT"
  [ "$ANSWER" = 'yes' ] || die "Nothing was locked: gs://$ARCHIVE_BUCKET is as it was. Run this step again if you want to lock it."
  say '   done: the retention is locked'
}

usage() {
  cat <<'TXT'
Usage: scripts/security-audit-setup.sh [--dry-run] <step>

  values         names for the functions, in the git-ignored apps/functions/.env.security
  roles          two read roles for the functions' account (forensic report)
  canary-bucket  a bucket with one object for the sweep's heartbeat; any other read of it raises W9
  audit-sink     topic, log sink and its right to publish
  data-access    Data Access logs of Identity Platform, Secret Manager and Storage
  archive        bucket and log sink for the raw logs of one year
  all            all of the above, in this order

  lock-archive   IRREVERSIBLE: makes the one-year retention permanent. Never part of «all».
TXT
}

STEP=''
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    -h|--help) usage; FINISHED=1; exit 0 ;;
    -*) die "Unknown option: $arg. There is no option that confirms a change." ;;
    *) [ -z "$STEP" ] || die 'One step at a time.'; STEP="$arg" ;;
  esac
done
case "$STEP" in
  '') usage; FINISHED=1; exit 0 ;;
  all|values|roles|canary-bucket|audit-sink|data-access|archive|lock-archive) ;;
  *) usage; die "Unknown step: $STEP" ;;
esac

command -v gcloud > /dev/null || die 'gcloud is not installed.'
command -v node > /dev/null || die 'node is not installed.'
must_read gcloud config get-value account
say "Project $PROJECT, account $(cat "$OUT")${DRY:+, DRY RUN: nothing is changed}"
[ -n "$DRY" ] || say 'Each change runs inside a maintenance window that this script opens and closes: it may raise W4, W5 or W9, but not lock the project.'

case "$STEP" in
  all) step_values; step_roles; step_canary_bucket; step_audit_sink; step_data_access; step_archive
    title "Not done: the retention lock. It is a step of its own: scripts/security-audit-setup.sh lock-archive" ;;
  values) step_values ;;
  roles) step_roles ;;
  canary-bucket) step_canary_bucket ;;
  audit-sink) step_audit_sink ;;
  data-access) step_data_access ;;
  archive) step_archive ;;
  lock-archive) step_lock_archive ;;
esac
FINISHED=1
