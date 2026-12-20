#!/bin/bash
# 세션 번호 · 모델 · 컨텍스트 사용률. Claude Code가 stdin으로 JSON을 준다.
python3 -c "
import json, sys, os, glob
d = json.load(sys.stdin)
cwd = d.get('workspace', {}).get('current_dir') or d.get('cwd') or ''
sid = d.get('session_id') or ''
model = (d.get('model') or {}).get('display_name') or '?'
parts = []
if cwd and sid:
    files = sorted(glob.glob(os.path.join(os.path.expanduser('~/.claude/projects'), '-' + cwd.strip('/').replace('/', '-'), '*.jsonl')), key=os.path.getmtime)
    ids = []
    for f in files:
        name = os.path.splitext(os.path.basename(f))[0]
        if len(name) > 20:
            ids.append(name)
    if sid in ids:
        parts.append(str(ids.index(sid) + 1))
parts.append(model)
ctx = (d.get('context_window') or {}).get('used_percentage')
if ctx is not None:
    parts.append(f'ctx {ctx:.0f}%')
print(' | '.join(parts))
"
