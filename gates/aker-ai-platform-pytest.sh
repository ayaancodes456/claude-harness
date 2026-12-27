# The backend tests, in the container that aker-ai-platform.mjs starts.
#   sh aker-ai-platform-pytest.sh          every shard
#   sh aker-ai-platform-pytest.sh 2 5      shards 2 and 5 again: the same files in the same order
# The suite takes longer than the Stop hook allows as one process. Each shard is a plain
# pytest over its own test files. (pytest-xdist cannot run this suite: some test ids hold a
# timestamp.) The script works on a copy of the tree. It prints the shard of each test file,
# then the FAILED and ERROR lines. REPO, WORK and LOGS move its folders for a test on the host.
SHARDS=8
PYTEST="python -m pytest -q -rfEs -p no:warnings -p no:cacheprovider --continue-on-collection-errors"
repo=${REPO:-/repo}
work=${WORK:-/w}
logs=${LOGS:-/tmp/logs}
mkdir -p "$work" "$logs" || exit 2
tar -C "$repo" --exclude=node_modules --exclude='.next*' --exclude=./.git --exclude=./.env -cf - . | tar -C "$work" -xf - || exit 2
cd "$work/backend" || exit 2
find tests -name 'test_*.py' | LC_ALL=C sort > "$logs/files"
awk -v n=$SHARDS '{ print "shard " NR % n " " $0 }' "$logs/files"
shards="$*"
[ -n "$shards" ] || shards=$(seq 0 $((SHARDS - 1)))
for i in $shards; do
  $PYTEST $(awk -v n=$SHARDS -v i="$i" 'NR % n == i' "$logs/files") > "$logs/$i.log" 2>&1 &
  echo $! > "$logs/$i.pid"
done
status=0
for i in $shards; do
  wait "$(cat "$logs/$i.pid")"
  code=$?
  [ $code -gt 1 ] && { status=2; echo "Error: shard $i ended with exit $code"; tail -n 30 "$logs/$i.log"; }
  [ $code -eq 1 ] && ! grep -qE '^(FAILED|ERROR) tests/' "$logs/$i.log" && { status=2; echo "Error: shard $i failed and named no test"; tail -n 30 "$logs/$i.log"; }
done
grep -h 'NOI_GOLDEN' "$logs"/*.log
grep -hE '^(FAILED|ERROR) tests/' "$logs"/*.log
exit $status
