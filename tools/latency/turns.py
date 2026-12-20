#!/usr/bin/env python3
"""세션 JSONL에서 턴당 대기 시간과 출력 토큰 구성을 낸다.
사용: turns.py [세션 수=4]  — 지금 폴더의 ~/.claude/projects 세션 최근 N개.
같은 메시지가 블록마다 한 행으로 쪼개져 usage가 되풀이되므로 message.id로 묶는다."""
import json,glob,os,sys,collections,statistics as st
from datetime import datetime
n=int(sys.argv[1]) if len(sys.argv)>1 else 4
files=sorted(glob.glob(os.path.expanduser("~/.claude/projects/"+os.getcwd().replace("/","-"))+"/*.jsonl"),key=os.path.getmtime)[-n:]
msgs={}; gaps=[]
for f in files:
    prev=None
    for line in open(f):
        try: d=json.loads(line)
        except: continue
        if d.get("isSidechain"): continue
        t=d.get("type"); m=d.get("message",{}); ts=d.get("timestamp")
        if t=="assistant":
            mid=m.get("id") or d.get("uuid")
            e=msgs.setdefault(mid,{"think":0,"text":0,"tool":0,"ot":0,"has_think":False})
            e["ot"]=max(e["ot"],(m.get("usage") or {}).get("output_tokens") or 0)
            for b in m.get("content") or []:
                k=b.get("type")
                if k=="thinking": e["has_think"]=True
                elif k=="text": e["text"]+=len(b.get("text",""))
                elif k=="tool_use": e["tool"]+=len(json.dumps(b.get("input",{}),ensure_ascii=False))
            if prev and ts:
                gaps.append((datetime.fromisoformat(ts.replace("Z","+00:00"))-prev).total_seconds())
            prev=None
        elif t=="user" and ts:
            c=m.get("content")
            prev=datetime.fromisoformat(ts.replace("Z","+00:00")) if isinstance(c,list) and c and c[0].get("type")=="tool_result" else None
ms=[e for e in msgs.values() if e["ot"]]
nt=[e for e in ms if not e["has_think"]]
r=sum(e["ot"] for e in nt)/max(1,sum(e["text"]+e["tool"] for e in nt))
tot=sum(e["ot"] for e in ms); tool=sum(e["tool"] for e in ms)*r; text=sum(e["text"] for e in ms)*r
print(f"sessions {n}  messages {len(ms)}  output tokens {tot}  median/msg {st.median(e['ot'] for e in ms):.0f}")
print(f"tool_result→assistant gap p50 {st.median(gaps):.2f}s p95 {sorted(gaps)[int(len(gaps)*.95)-1]:.2f}s n={len(gaps)}")
for k,v in (("tool_input",tool),("text",text),("thinking",tot-tool-text)): print(f"{k:11s} {v:7.0f} tok {100*v/tot:5.1f}%")
