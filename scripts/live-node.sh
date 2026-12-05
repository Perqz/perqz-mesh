#!/usr/bin/env bash
# Starts a throwaway node reachable from Docker containers, runs the given command with PM_LIVE_* set, stops the node.
# Usage: scripts/live-node.sh <command...>
set -u
SEED=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
PUB=$(node -e "
const c=require('crypto');const k=c.createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),Buffer.from('$SEED','hex')]),format:'der',type:'pkcs8'});
const s=c.createPublicKey(k).export({format:'der',type:'spki'});console.log(s.subarray(s.length-32).toString('base64url'))")
DIR=$(mktemp -d)
node packages/node/dist/cli.js node --host 0.0.0.0 --port 4931 --tcp-port 4932 --data "$DIR/data" --identity "$DIR/node.json" \
  --publisher "$PUB" --compute > "$DIR/node.log" 2>&1 &
NODE_PID=$!
for i in $(seq 1 50); do curl -s http://127.0.0.1:4931/v1/info > /dev/null && break; sleep 0.2; done
export PM_LIVE_SEED=$SEED PM_LIVE_HTTP=${PM_LIVE_HOST_HTTP:-http://host.docker.internal:4931} PM_LIVE_TCP=${PM_LIVE_HOST_TCP:-tcp://host.docker.internal:4932}
"$@"
STATUS=$?
kill $NODE_PID 2>/dev/null
exit $STATUS
