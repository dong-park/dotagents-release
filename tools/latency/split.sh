#!/bin/bash
# CLI 부팅(system init)과 첫 글자(text_delta) 시각을 나누고 토큰 합도 낸다.
start=$(python3 -c 'import time;print(time.time())')
claude -p "$1" --output-format stream-json --include-partial-messages --verbose "${@:2}" 2>/dev/null | python3 -c '
import sys,json,time
s=float(sys.argv[1]); init=ttft=res=None; usage={}
for line in sys.stdin:
    now=time.time()
    try: d=json.loads(line)
    except: continue
    if d.get("type")=="system" and d.get("subtype")=="init" and init is None: init=now-s
    if d.get("type")=="stream_event" and d.get("event",{}).get("delta",{}).get("type")=="text_delta" and ttft is None: ttft=now-s
    if d.get("type")=="result":
        res=now-s
        usage=d.get("usage",{}) or {}
tok=None; out=None
if usage:
    it=usage.get("input_tokens") or 0
    cr=usage.get("cache_read_input_tokens") or 0
    tok=it+cr
out=usage.get("output_tokens")
print(json.dumps({"init":round(init,2) if init else None,"ttft":round(ttft,2) if ttft else None,"server":round(ttft-init,2) if ttft and init else None,"total":round(res,2) if res else None,"tokens":tok,"out":out,"gen":round(res-ttft,2) if res and ttft else None}))
' "$start"
