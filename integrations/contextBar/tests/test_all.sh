#!/bin/bash
# Unit tests with a fake hc. Run: bash tests/test_all.sh
set -u
D=$(cd "$(dirname "$0")/.." && pwd); T=$(mktemp -d); export TMPDIR=$T
cat > $T/hc <<'FAKE'
#!/bin/bash
echo "$@" >> $TMPDIR/hc.log
if [ "$1" = get ]; then case "$2" in tmain) echo "{\"parent\":null,\"foreground\":{\"pid\":$CTXBAR_TEST_PID}}";; tstale) echo '{"parent":null,"foreground":{"pid":999999}}';; *) echo '{"parent":"t40"}';; esac; fi
FAKE
chmod +x $T/hc; export CTXBAR_HC=$T/hc; export CTXBAR_TEST_PID=$$
echo '{"modelSettings":{"m1":{"autoCompactWindow":500000}}}' > $T/s.json; export CLAUDE_SETTINGS=$T/s.json
J='{"model":{"id":"m1"},"context_window":{"total_input_tokens":210000,"context_window_size":1000000,"used_percentage":21}}'
fail=0; chk(){ if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: got [$2] want [$3]"; fail=1; fi; }
HC_TERMINAL_ID=tmain bash $D/src/claude_statusline.sh <<<"$J"; chk main-label "$(grep label $T/hc.log)" "label tmain ctx=210000/1000000/500000"
HC_TERMINAL_ID=tmain bash $D/src/claude_statusline.sh <<<"$J"; chk dedupe "$(grep -c label $T/hc.log)" 1
HC_TERMINAL_ID=tsub bash $D/src/claude_statusline.sh <<<"$J"; chk sub-none "$(grep -c 'label tsub' $T/hc.log)" 0
HC_TERMINAL_ID=tmain bash $D/src/claude_statusline.sh <<<'{"model":{"id":"m1"},"context_window":{"used_percentage":null}}'; chk null-pct "$(grep -c label $T/hc.log)" 1
bash $D/src/claude_statusline.sh <<<"$J"; chk no-env "$?" 0
HC_TERMINAL_ID=tmain bash $D/src/claude_statusline.sh <<<"garbage"; chk garbage-exit0 "$?" 0
HC_TERMINAL_ID=tstale bash $D/src/claude_statusline.sh <<<"$J"; chk stale-env-none "$(grep -c 'label tstale' $T/hc.log)" 0
# --- Codex hook ---
H=$D/src/codex_hook.sh; 
printf 'model_auto_compact_token_limit = 258000\nother = 1\n' > $T/cfg.toml; export CODEX_CONFIG=$T/cfg.toml
rec(){ printf '{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":%s},"total_token_usage":{"total_tokens":999999},"model_context_window":%s}}}\n' "$1" "$2"; }
junk(){ printf '{"type":"response_item","payload":{"x":"%s"}}\n' "$(head -c "$1" /dev/zero | tr '\0' a)"; }
NULLR='{"type":"event_msg","payload":{"type":"token_count","info":null}}'
R=$T/rollout.jsonl
{ rec 1000 258400; echo "$NULLR"; echo '{"type":"event_msg","payload":{"type":"agent_message"}}'; } > $R
hk(){ printf '{"hook_event_name":"%s","transcript_path":"%s"}' "$1" "$R"; }
: > $T/hc.log; rm -f $T/contextBar/*
HC_TERMINAL_ID=tmain bash $H <<<"$(hk PostModelRequest)" >$T/out; chk hook-label "$(grep label $T/hc.log)" "label tmain ctx=1000/258400/258000"
chk hook-no-stdout "$(wc -c <$T/out | tr -d ' ')" 0
HC_TERMINAL_ID=tmain bash $H <<<"$(hk PostModelRequest)"; chk hook-dedupe "$(grep -c label $T/hc.log)" 1
{ rec 2000 258400; echo "$NULLR"; echo 'not json {'; printf '{"type":"event_msg","payl'; } > $R
HC_TERMINAL_ID=tmain bash $H <<<"$(hk PostModelRequest)"; chk hook-skip-null-partial "$(grep label $T/hc.log | tail -1)" "label tmain ctx=2000/258400/258000"
{ rec 3000 258400; junk 100000; } > $R   # record is outside the last 64KiB
HC_TERMINAL_ID=tmain bash $H <<<"$(hk PostModelRequest)"; chk hook-widen-256k "$(grep label $T/hc.log | tail -1)" "label tmain ctx=3000/258400/258000"
{ rec 4000 258400; junk 400000; } > $R   # outside 256KiB
HC_TERMINAL_ID=tmain bash $H <<<"$(hk PostModelRequest)"; chk hook-widen-1m "$(grep label $T/hc.log | tail -1)" "label tmain ctx=4000/258400/258000"
{ echo "$NULLR"; junk 100; } > $R; N=$(grep -c label $T/hc.log)
HC_TERMINAL_ID=tmain bash $H <<<"$(hk PostModelRequest)"; chk hook-no-record "$(grep -c label $T/hc.log)" "$N"
HC_TERMINAL_ID=tmain bash $H <<<"$(hk SessionStart)"; chk hook-sessionstart-clears "$(grep label $T/hc.log | tail -1)" "label tmain ctx="
chk hook-cache-cleared "$(ls $T/contextBar/tmain.last 2>&1 | grep -c 'No such')" 1
{ rec 5000 258400; } > $R
HC_TERMINAL_ID=tmain bash $H <<<"$(hk PostModelRequest)"; chk hook-rewrite-after-clear "$(grep label $T/hc.log | tail -1)" "label tmain ctx=5000/258400/258000"
N=$(grep -c label $T/hc.log)
HC_TERMINAL_ID=tsub bash $H <<<"$(hk PostModelRequest)"; HC_TERMINAL_ID=tsub bash $H <<<"$(hk SessionStart)"; chk hook-sub-none "$(grep -c 'label tsub' $T/hc.log)" 0
bash $H <<<"$(hk PostModelRequest)"; chk hook-no-env "$?" 0; chk hook-no-env-nolabel "$(grep -c label $T/hc.log)" "$N"
HC_TERMINAL_ID=tmain bash $H <<<"garbage"; chk hook-garbage-exit0 "$?" 0
HC_TERMINAL_ID=tmain bash $H <<<'{"hook_event_name":"PostModelRequest","transcript_path":"/nonexistent"}'; chk hook-missing-file-exit0 "$?" 0
echo 'x = 1' > $T/cfg.toml; { rec 6000 258400; } > $R
HC_TERMINAL_ID=tmain bash $H <<<"$(hk PostModelRequest)"; chk hook-no-compact "$(grep label $T/hc.log | tail -1)" "label tmain ctx=6000/258400/0"
# stdin token_usage wins over the (one request late) rollout tail; window still comes from the tail
{ rec 7000 258400; } > $R
HC_TERMINAL_ID=tmain bash $H <<<"{\"hook_event_name\":\"PostModelRequest\",\"transcript_path\":\"$R\",\"token_usage\":{\"total_tokens\":9500}}"; chk hook-stdin-used "$(grep label $T/hc.log | tail -1)" "label tmain ctx=9500/258400/0"
# first request: no record yet -> window from models_cache (context_window * effective% / 100); no wait
echo '{"models":[{"slug":"mx","context_window":272000,"effective_context_window_percent":95}]}' > $T/mc.json; export CODEX_MODELS_CACHE=$T/mc.json
echo "$NULLR" > $R
HC_TERMINAL_ID=tmain bash $H <<<"{\"hook_event_name\":\"PostModelRequest\",\"transcript_path\":\"$R\",\"model\":\"mx\",\"token_usage\":{\"total_tokens\":11000}}"; chk hook-first-req-cache "$(grep label $T/hc.log | tail -1)" "label tmain ctx=11000/258400/0"
# first request, unknown model -> nothing written
N=$(grep -c label $T/hc.log)
HC_TERMINAL_ID=tmain bash $H <<<"{\"hook_event_name\":\"PostModelRequest\",\"transcript_path\":\"$R\",\"model\":\"zz\",\"token_usage\":{\"total_tokens\":12000}}"; chk hook-first-req-unknown-model "$(grep -c label $T/hc.log)" "$N"
# --- agy statusLine ---
A=$D/src/agy_statusline.sh; : > $T/hc.log; rm -f $T/contextBar/*
aj(){ printf '{"product":"antigravity","context_window":{"total_input_tokens":%s,"context_window_size":%s,"used_percentage":%s}}' "$1" "$2" "$3"; }
HC_TERMINAL_ID=tmain bash $A <<<"$(aj 0 1048576 0)"; chk agy-start-nolabel "$(grep -c label $T/hc.log)" 0
HC_TERMINAL_ID=tmain bash $A <<<"$(aj 28391 1048576 5.5451171875)" >$T/out; chk agy-label "$(grep label $T/hc.log)" "label tmain ctx=28391/1048576/512000"
chk agy-no-stdout "$(wc -c <$T/out | tr -d ' ')" 0
HC_TERMINAL_ID=tmain bash $A <<<"$(aj 28391 1048576 5.5451171875)"; chk agy-dedupe "$(grep -c label $T/hc.log)" 1
HC_TERMINAL_ID=tmain bash $A <<<"$(aj 28777 1048576 5.6205078125000005)"; chk agy-round "$(grep label $T/hc.log | tail -1)" "label tmain ctx=28777/1048576/512000"
HC_TERMINAL_ID=tmain bash $A <<<"$(aj 0 0 0)"; chk agy-new-conversation-clears "$(grep label $T/hc.log | tail -1)" "label tmain ctx="
N=$(grep -c label $T/hc.log)
HC_TERMINAL_ID=tmain bash $A <<<garbage; chk agy-garbage-exit0 "$?" 0
HC_TERMINAL_ID=tsub bash $A <<<"$(aj 28391 1048576 5.5)"; HC_TERMINAL_ID=tstale bash $A <<<"$(aj 28391 1048576 5.5)"; bash $A <<<"$(aj 28391 1048576 5.5)"
chk agy-sub-stale-noenv-none "$(grep -c label $T/hc.log)" "$N"
rm -rf $T; exit $fail
