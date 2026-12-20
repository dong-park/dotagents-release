#!/usr/bin/env bash
# 글만 본인 계정으로 보낸다. 표준 입력의 글을 그대로 보낸다. Slack mrkdwn 을 쓴다.
# claude.ai Slack 연결(slack_send_message)은 글 끝에 "다음을 사용하여 보냄 Claude"를 붙여서 쓰지 않는다.
# 쓰는 법: slack-say.sh <채널ID> [thread_ts] < 글.txt
# 토큰: chat:write 권한이 있는 사용자 토큰. 환경변수 SLACK_USER_TOKEN 또는 ~/.config/slack-say/token (권한 600)에서 읽는다.
set -euo pipefail
channel=${1:?채널 ID}
thread=${2:-}
token=${SLACK_USER_TOKEN:-$(cat ~/.config/slack-say/token)}
body=$(python3 -c 'import json,sys; d={"channel":sys.argv[1],"text":sys.stdin.read().rstrip("\n"),"unfurl_links":False}
if sys.argv[2]: d["thread_ts"]=sys.argv[2]
print(json.dumps(d))' "$channel" "$thread")
res=$(curl -s -X POST https://slack.com/api/chat.postMessage \
  -H "Authorization: Bearer $token" -H "Content-Type: application/json; charset=utf-8" --data "$body")
python3 -c 'import json,sys; d=json.loads(sys.argv[1])
if not d.get("ok"): sys.exit("실패: "+d.get("error","?"))
print("sent:", d["channel"], d["ts"])' "$res"
