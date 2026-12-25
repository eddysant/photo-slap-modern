#!/usr/bin/env bash
# Runs the Mac tests on whichever of GitHub's Macs is free, for mac.yml.
#
# GitHub cancels a job that has waited 15 minutes for a Mac, and that marks the
# whole run as failed whatever the run itself says: `continue-on-error` does not
# cover it. So the tests go in a run of their own, started from here. One that
# finds no Mac is cancelled from here before GitHub gets to it, and the next
# kind of Mac is tried. This job then passes or fails as the tests did.
#
#   ci-mac.sh                run the tests
#   ci-mac.sh cancel         cancel whatever this run started
set -uo pipefail

api="repos/$GITHUB_REPOSITORY/actions"
parent="$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
poll=${POLL_SECONDS:-15}

# The runs this one started, newest first: "id status". A run started through
# the API can only be recognised by its title, which mac.yml puts together.
started_runs() {
  gh api "$api/workflows/mac.yml/runs?event=workflow_dispatch&per_page=50" \
    --jq ".workflow_runs[] | select(.display_title | endswith(\"for run $parent\")) | \"\(.id) \(.status)\""
}

cancel() { gh api -X POST "$api/runs/$1/cancel" --silent; }

if [ "${1:-}" = cancel ]; then
  started_runs | while read -r id status; do
    [ "$status" = completed ] || { echo "Cancelling run $id"; cancel "$id"; }
  done
  exit 0
fi

start() { # runner -> run id
  local runner=$1 ref id
  # The branch itself, so that a change to the workflow is tested by its own
  # pull request. An older branch does not know these inputs: main's does.
  for ref in "$HEAD_REF" "$DEFAULT_BRANCH"; do
    gh api -X POST "$api/workflows/mac.yml/dispatches" --silent -f ref="$ref" \
      -f "inputs[runner]=$runner" -f "inputs[sha]=$GITHUB_SHA" \
      -f "inputs[parent]=$parent" -f "inputs[for]=$GITHUB_REF" || continue
    for _ in $(seq 40); do
      sleep 3
      id=$(gh api "$api/workflows/mac.yml/runs?event=workflow_dispatch&per_page=50" \
        --jq "[.workflow_runs[] | select(.display_title == \"$runner for run $parent\")][0].id // empty")
      [ -n "$id" ] && { echo "$id"; return 0; }
    done
    return 1
  done
  return 1
}

# "status conclusion steps" of the job with the tests; nothing if GitHub did not
# answer, which is asked again rather than believed.
job() {
  gh api "$api/runs/$1/jobs" \
    --jq '.jobs[] | select(.name == "e2e") | "\(.status) \(.conclusion) \(.steps | length)"'
}

try() { # runner, minutes to wait for one -> 0 passed, 1 failed, 2 no Mac
  local runner=$1 deadline=$((SECONDS + $2 * 60)) id url status conclusion steps
  id=$(start "$runner") || { echo "::error::Could not start the tests on $runner."; return 1; }
  url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$id"
  echo "Asked for a $runner Mac: $url"
  while :; do
    read -r status conclusion steps < <(job "$id") || status=
    if [ "$status" = completed ]; then
      [ "$conclusion" = success ] && { echo "The Mac tests passed on $runner."; return 0; }
      [ "$conclusion" = cancelled ] && [ "$steps" = 0 ] && return 2
      echo "::error::The Mac tests did not pass on $runner ($conclusion): $url"
      return 1
    elif [ "$status" = in_progress ]; then
      deadline=
    elif [ -n "$deadline" ] && [ "$SECONDS" -ge "$deadline" ]; then
      echo "No $runner Mac within $2 minutes."
      # Should this fail, starting the next one cancels it: mac.yml allows one
      # at a time for each pull request.
      cancel "$id"
      return 2
    fi
    sleep "$poll"
  done
}

# Apple silicon first: it is all the cask installs on, and its Terminal works,
# which on the Intel machines hangs. A failure there is a failure, and is not
# tried again on Intel.
try macos-latest "$APPLE_WAIT_MINUTES"; result=$?
[ "$result" = 2 ] && { try macos-26-intel "$INTEL_WAIT_MINUTES"; result=$?; }
if [ "$result" = 2 ]; then
  echo "::warning::NOT TESTED: GitHub had no free Mac. Re-run this job to test this commit."
  exit 0
fi
exit "$result"
