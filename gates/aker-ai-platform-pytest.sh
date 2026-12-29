# The backend tests, in the container that aker-ai-platform.mjs starts.
#   sh aker-ai-platform-pytest.sh          every shard
#   sh aker-ai-platform-pytest.sh golden   the golden tests only: the files that read NOI_GOLDEN_DIR
#   sh aker-ai-platform-pytest.sh 2 5      shards 2 and 5 again: the same files in the same order
# The suite takes longer than the Stop hook allows as one process. Each shard is a plain
# pytest over its own test files. (pytest-xdist cannot run this suite: some test ids hold a
# timestamp.) The script works on a copy of the tree. It prints the shard of each test file,
# then the FAILED and ERROR lines. No shard holds a golden file. The golden run prints only its
# FAILED and ERROR lines and its counts, not the rest of its log: the golden files hold real
# accounting data. A FAILED or ERROR line can hold a message, so the container output can hold
# data; aker-ai-platform.mjs prints only the test ids. REPO, WORK and LOGS move its folders for
# a test on the host.
SHARDS=8
PYTEST="python -m pytest -q -rfEs -p no:warnings -p no:cacheprovider --continue-on-collection-errors"
repo=${REPO:-/repo}
work=${WORK:-/w}
logs=${LOGS:-/tmp/logs}
mkdir -p "$work" "$logs" || exit 2
part=.
[ "$1" = golden ] && part=./backend
tar -C "$repo" --exclude=node_modules --exclude='.next*' --exclude=./.git --exclude=./.env -cf - "$part" | tar -C "$work" -xf - || exit 2
cd "$work/backend" || exit 2
find tests -name 'test_*.py' | LC_ALL=C sort > "$logs/all"
grep -l NOI_GOLDEN_DIR /dev/null $(cat "$logs/all") > "$logs/golden"
grep -vxF -f "$logs/golden" "$logs/all" > "$logs/files"
if [ "$1" = golden ]; then
  [ -s "$logs/golden" ] || exit 0
  $PYTEST $(cat "$logs/golden") > "$logs/golden.log" 2>&1
  code=$?
  grep -aE '^(FAILED|ERROR) tests/' "$logs/golden.log"
  tail -n 1 "$logs/golden.log" | grep -oE '[0-9]+ (passed|skipped|xfailed|xpassed)' | sed 's/^/golden /'
  [ $code -gt 1 ] && exit 2
  [ $code -eq 1 ] && ! grep -aqE '^(FAILED|ERROR) tests/' "$logs/golden.log" && exit 2
  exit 0
fi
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
grep -ahE '^(FAILED|ERROR) tests/' "$logs"/*.log
exit $status
