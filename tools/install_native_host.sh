#!/bin/sh
# 네이티브 메시징 호스트 등록(최초 1회) — 이후 피드백이 자동으로 저장소에 동기화된다.
# 사용: ./tools/install_native_host.sh <확장ID>
#   확장ID는 chrome://extensions (개발자 모드)에서 '네이버 클린 검색' 카드의 ID를 복사.
set -e

ID="$1"
if [ -z "$ID" ]; then
  echo "사용법: $0 <확장ID>   (chrome://extensions 에서 복사)" >&2
  exit 1
fi

DIR="$(cd "$(dirname "$0")" && pwd)"
NODE="$(command -v node)"
if [ -z "$NODE" ]; then
  echo "node를 찾을 수 없습니다 — 설치 후 다시 실행하세요" >&2
  exit 1
fi

# 크롬은 launchd의 최소 PATH로 호스트를 실행하므로(homebrew node 미포함)
# 감지한 절대 경로의 node로 실행하는 래퍼를 만든다.
cat > "$DIR/feedback_sink_launcher.sh" <<EOF
#!/bin/sh
exec "$NODE" "$DIR/feedback_sink.js"
EOF
chmod +x "$DIR/feedback_sink_launcher.sh" "$DIR/feedback_sink.js"

REGISTERED=0
for BASE in \
  "$HOME/Library/Application Support/Google/Chrome" \
  "$HOME/Library/Application Support/Google/Chrome Beta" \
  "$HOME/Library/Application Support/Chromium"; do
  [ -d "$BASE" ] || continue
  HOSTS="$BASE/NativeMessagingHosts"
  mkdir -p "$HOSTS"
  cat > "$HOSTS/com.ncs.feedback_sink.json" <<EOF
{
  "name": "com.ncs.feedback_sink",
  "description": "네이버 클린 검색 — 피드백 자동 저장",
  "path": "$DIR/feedback_sink_launcher.sh",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$ID/"]
}
EOF
  echo "등록: $HOSTS/com.ncs.feedback_sink.json"
  REGISTERED=1
done

if [ "$REGISTERED" = "0" ]; then
  echo "크롬 프로필 디렉터리를 찾지 못했습니다" >&2
  exit 1
fi
echo "완료 — 확장을 리로드하면 피드백이 test/feedback/feedback-latest.json 으로 자동 동기화됩니다."
