---
name: android-login
description: "Android 에뮬레이터 테스트가 로그인에서 막히지 않게 한다. 1Password 항목에서 아이디와 비밀번호를 읽어 에뮬레이터에 대신 입력한다. 에뮬레이터의 구글 계정 로그인, 앱 회원 로그인, 로그인 상태 확인에 쓴다."
when_to_use: "\"에뮬레이터 로그인\", \"구글로 로그인해서 테스트\", \"로그인에서 막혀\", \"앱 로그인 대신 해 줘\"."
argument-hint: "[1Password 항목 이름]"
---

# android-login — 에뮬레이터 로그인

에뮬레이터에 구글 계정이 한 번 들어가면 디스크에 남는다. 에뮬레이터를 껐다 켜도 유지된다.
그 뒤로 앱의 "구글로 계속"은 계정 고르기만 나온다. 비밀번호와 휴대폰 승인이 다시 필요 없다.

## 순서

1. 상태를 본다: `scripts/status.sh`
   - `google_accounts=1` 이상이면 로그인이 끝난 기기다. 앱에서 "구글로 계속"을 누르고 계정을 고른다.
2. 구글 계정이 없으면 계정 추가 화면을 연다.
   - `adb -s <기기> shell am start -a android.settings.ADD_ACCOUNT_SETTINGS --esa account_types com.google`
   - "Sign in with ease" 화면이 나오면 SKIP 을 누른다.
3. 이메일 칸을 누른 뒤 입력한다. 1Password 승인 창이 한 번 뜬다고 사용자에게 먼저 말한다.
   - `scripts/op-login.sh "<항목 이름>" user enter wait-pass pass enter`
4. 2단계 인증 화면이 나오면 화면의 숫자를 사용자에게 알린다. 사용자가 휴대폰에서 "예"와 그 숫자를 누른다.
   - 화면이 넘어가는지 4초마다 보고 3분까지 기다린다. 안 넘어가면 사용자에게 묻는다. 재전송은 사용자가 원할 때만 누른다.
5. 첫 화면들을 정리한다.
   - Google services 화면의 "Back up device data"는 끈다. 에뮬레이터 데이터가 사용자 드라이브에 올라가지 않게 한다.
   - Chrome 첫 화면은 "Use without an account"를 고른다. 개인 북마크와 비밀번호가 넘어오지 않게 한다.
   - Play 스토어를 한 번 열어 첫 화면을 넘긴다.
6. 확인한다: `scripts/status.sh` 에서 `google_accounts=1`.

앱 회원 로그인도 같은 스크립트를 쓴다. 칸 좌표는 `scripts/screen.sh <이름>`으로 찾는다.
- 예: `scripts/op-login.sh "<항목>" tap:540,800 user tap:540,1000 pass enter`

## 규칙

- 값을 출력하지 않는다. `echo`, `set -x`, 로그에 아이디와 비밀번호를 남기지 않는다. 이메일이 찍히는 출력은 `lib.sh`의 `mask`로 가린다.
- 화면 캡처에 이메일이 보일 수 있다. 캡처를 문서나 공유 링크에 올리기 전에 가린다.
- 켜진 기기가 여러 대면 `ANDROID_SERIAL`을 꼭 준다. 다른 작업의 에뮬레이터에는 입력하지 않는다.
- 1Password 승인 창과 Touch ID는 그 기기의 화면에 뜬다. 사용자가 원격이면 누를 수 없다. 승인이 시간 초과로 끝나면 같은 명령을 반복하지 말고 사용자에게 알린다.
- op 는 명령마다 승인 창을 띄운다. pi 의 bash 에 터미널이 없어서다. 그래서 `op-login.sh`는 op 를 한 번만 부른다.
- 실명 인증, 문자 인증, 결제 화면이 나오면 멈추고 사용자에게 묻는다.
- 스냅샷 저장은 Vulkan 앱이 있으면 `UNSUPPORTED_VK_APP`으로 거절된다. 로그인은 디스크에 남으므로 스냅샷 없이 쓴다. `-wipe-data`로 켜면 로그인이 지워진다.

## 1Password

- 항목은 Personal 볼트에 둔다. 다른 볼트는 `OP_VAULT`로 고른다.
- 에뮬레이터 전용 구글 계정 항목을 하나 만들어 쓴다.
- 새 기기에서는 1Password 앱의 설정 › 개발자 › "1Password CLI와 연동"을 켜야 한다. 사용자가 켠다.
- 확인: `op whoami` 가 승인 창을 띄우고 계정을 보여 주면 된다.

## 기기

에뮬레이터마다 `-port`를 다르게 준다. 다른 작업이 쓰는 에뮬레이터는 건드리지 않는다.
창 없이 켜기: `emulator -avd <이름> -port <포트> -no-window -no-audio -no-boot-anim` 을 tmux 세션에서 돌린다.
