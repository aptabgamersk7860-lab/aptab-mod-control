#!/usr/bin/env bash
# Tests the companion's core logic against the real server. Needs: JDK 21+, Node, a Gson jar, server deps.
# Usage: GSON_JAR=/path/to/gson.jar core-tests/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${GSON_JAR:?Set GSON_JAR to a gson jar}"
work=$(mktemp -d)
javac -d "$work" -cp "$GSON_JAR" \
  src/main/java/com/aptab/modcontrol/core/*.java \
  core-tests/com/aptab/modcontrol/CoreTest.java \
  core-tests/stablefps/stablefpsclient/systems/*/*.java
token=$(printf 't%.0s' {1..40})
ADMIN_TOKEN=$token CLIENT_KEY=test-client-key PORT=3923 DATA_DIR="$work" node ../server/index.js &
server=$!
trap 'kill $server 2>/dev/null || true' EXIT
sleep 1
timeout 90 java -cp "$work:$GSON_JAR" com.aptab.modcontrol.CoreTest http://127.0.0.1:3923 "$token" test-client-key
