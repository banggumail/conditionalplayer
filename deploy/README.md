# GitHub 배포와 업데이트

저장소: https://github.com/banggumail/conditionalplayer

**Debian 12 + Nginx 환경은 [설치 및 사용 설명서](../docs/INSTALL-AND-USAGE.ko.md)를 사용하세요.** 전용 systemd·Nginx 예제는 [debian12/](debian12/)에 있습니다. 아래 내용은 다른 장치에도 적용할 수 있는 일반 배포 안내입니다.

## 라즈베리파이 최초 설치

64비트 Raspberry Pi OS와 Node.js 24 이상, npm, Git, FFmpeg가 필요합니다. Node.js는 서버에 별도로 설치하고 `node --version`으로 확인하세요. Raspberry Pi 4 4GB에서는 다른 무거운 프로그램을 종료하고 빌드하세요. 영상 저장 공간은 USB SSD를 권장합니다.

```sh
sudo apt-get update
sudo apt-get install -y git ffmpeg
git clone https://github.com/banggumail/conditionalplayer.git
cd conditionalplayer
npm ci
npm run setup
nano .env.local
```

`.env.local`의 `APP_ORIGIN`을 실제 접속 주소로 바꾸세요. 예: `http://192.168.0.30:5173`. 기본 포트는 5173입니다. 업로드 파일이 크면 `UPLOAD_DIR`을 SSD의 절대 경로로 설정하세요. 디렉터리에 실행 계정의 쓰기 권한이 필요합니다.

```sh
npm run build
npm start
```

`http://서버주소:5173/admin`에서 로그인합니다. 초기 계정은 `data/initial-admin-password.txt`에 있습니다. HLS worker는 `npm start`와 함께 자동 실행됩니다. 외부 인터넷에 공개할 때는 HTTPS reverse proxy를 앞에 두고 `APP_ORIGIN`도 HTTPS 주소로 설정하세요.

이 컴퓨터의 영상과 설정도 옮기려면 서버를 중지한 상태에서 `.env.local`, `data/`, `uploads/`를 비공개로 복사하고 경로와 `APP_ORIGIN`을 조정하세요. GitHub에는 해당 파일이 올라가지 않습니다. `node_modules/`와 `.next/`는 서버에서 새로 만듭니다.

## 부팅 시 자동 실행

`deploy/conditionalplayer.service`를 열고 `YOUR_USER`와 `WorkingDirectory`를 실제 계정 및 설치 경로로 바꾸세요. Node.js와 npm이 위 서비스의 PATH 안에서 실행되는지 확인하세요. nvm 설치라면 해당 Node.js의 `bin` 경로를 PATH 앞에 추가해야 합니다.

```sh
sudo cp deploy/conditionalplayer.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now conditionalplayer
sudo systemctl status conditionalplayer
```

로그는 `journalctl -u conditionalplayer -f`로 확인합니다.

## 개발 컴퓨터에서 업데이트 올리기

수정 후 검사하고 GitHub로 올립니다. 아래 `git add`에는 소스만 포함되며 `.env.local`, 영상, DB는 제외됩니다. 버전 번호를 바꿀 때는 `npm version patch --no-git-tag-version`을 먼저 실행합니다. 단순 수정은 번호를 유지해도 업데이트 표시가 동작합니다.

```sh
npm test
npm run build
git add .
git commit -m "Describe the update"
git push origin main
```

## 관리자 업데이트 표시

서버에서 실행 중인 빌드의 Git commit과 GitHub main을 비교합니다. main에 새 commit이 있으면 관리자 크레딧의 Version 옆에 **Update** 버튼이 나타납니다. 초기 확인 후 5분 간격으로 확인하며, 숨겨진 탭에서는 확인하지 않습니다.

**Update → 확인 창의 Update**를 누르면 최신 코드를 설치·빌드하고 서버와 HLS worker를 자동으로 다시 시작합니다. 완료 후 관리자 화면이 자동으로 새로고침됩니다. 업데이트 중에는 영상과 관리자 접속이 잠시 중단되며, 창을 닫아도 서버 작업은 계속됩니다. 라즈베리파이에서는 설치와 빌드에 몇 분 이상 걸릴 수 있습니다.

자동 업데이트는 **`npm start` 또는 제공된 systemd 서비스로 실행한 운영 서버**에서 기본으로 활성화됩니다. 개발용 `npm run dev`에서는 실행하지 않습니다. `.env.local`에 `AUTO_UPDATE_ENABLED=0`을 지정하면 비활성화할 수 있습니다. GitHub에서 받은 압축파일이나 직접 실행한 `next start`는 자동 업데이트 대상이 아닙니다. 최초에는 이 기능이 포함된 코드를 수동 설치하고 빌드해야 합니다.

아래 설정은 `.env.local`에서 변경할 수 있습니다. 현재 공개 저장소는 토큰 없이 조회합니다. 비공개로 바꾸면 해당 저장소의 Contents 읽기 권한만 가진 fine-grained token을 `GITHUB_UPDATE_TOKEN`에 저장해야 합니다. 토큰을 GitHub에 커밋하거나 브라우저 코드에 넣지 마세요.

```dotenv
GITHUB_REPOSITORY=banggumail/conditionalplayer
GITHUB_BRANCH=main
GITHUB_UPDATE_TOKEN=
AUTO_UPDATE_ENABLED=1
```

네트워크·인증·GitHub API 오류는 최신 상태로 판정하지 않습니다. Git 기록이 없는 소스 압축파일로 빌드하면 비교할 commit이 없어 표시가 동작하지 않습니다. 서버에는 `git clone`으로 설치하세요. 버전 표시는 package.json을 사용합니다.

운영 체크아웃은 origin URL이 위 저장소와 일치하고 main 브랜치에 있어야 합니다. 수정되거나 추가된 소스 파일이 있거나, 실행 중인 빌드와 Git HEAD가 다르거나, 새 코드가 현재 버전에서 이어지는 변경이 아니면 자동 업데이트를 거부합니다. 영상 업로드·HLS 처리 중에도 시작하지 않습니다. 비공개 저장소는 API 토큰 외에 서버의 `git fetch` 인증(읽기 전용 deploy key 또는 Git credential 설정)도 필요합니다.

업데이트 중에는 관리자 저장·업로드·삭제 요청을 막습니다. 서버와 worker를 중지한 뒤 `.env.local`, 일관된 SQLite 스냅샷, 기존 `.next`와 `node_modules`를 `.update-backup/`에 보관합니다. 영상 원본은 복사하지 않으며 업로드 폴더를 그대로 유지합니다. 추가 빌드·의존성·DB를 저장할 디스크 여유가 필요합니다.

설치·빌드·실행 검사에 실패하면 Git commit, 이전 빌드·의존성·설정 DB를 복원하고 다시 시작합니다. 업데이트 도중 서버가 중단되면 다음 `npm start`에서 복구 기록을 먼저 처리합니다. 성공한 뒤에는 직전 백업 한 개를 남깁니다. 기록 파일이 손상되거나 디스크가 고장 난 경우에는 수동 복구가 필요합니다. 자동 백업은 별도 디스크의 정기 백업을 대체하지 않습니다.

업데이트 창에는 단계 기준 예상 진행률과 막대를 표시합니다. 준비 0% → 코드 확인 5% → 백업 15–20% → 설치 25% → 빌드 65% → 재시작·정상 작동 확인 95% → 완료 100%입니다. 파일 수나 경과 시간으로 계산하는 수치는 아니므로 설치·빌드 중에는 같은 수치가 유지될 수 있습니다. 실패하면 마지막 진행률과 복구 안내를 표시합니다.

설치 중에도 기존 관리자 로그인으로 진행 상태를 조회할 수 있으며 추가 포트나 Nginx 설정은 필요하지 않습니다. 이 기능이 없는 이전 버전에서 처음 업데이트할 때는 기존 안내 창이 표시되고, 이 기능이 설치된 뒤의 업데이트부터 진행률을 확인할 수 있습니다.

진행 상태와 비공개 로그는 `DATA_DIR/updates/`에 있습니다. GitHub에는 올리지 않습니다. 실패 이유가 화면만으로 불분명하면 해당 폴더의 `.log`와 systemd 로그를 확인하세요.

## 서버에 수동 업데이트 적용

진행 중인 업로드가 끝난 뒤 서버를 중지하고 `.env.local`, `data/`, `uploads/`를 별도 디스크에 백업하세요. SQLite 백업은 서버가 중지된 상태에서 data 폴더 전체를 복사합니다. 이후 프로젝트 폴더에서 실행합니다.

```sh
sudo systemctl stop conditionalplayer
git pull --ff-only origin main
npm ci
npm run build
sudo systemctl start conditionalplayer
```

각 단계가 성공한 것을 확인하고 다음 단계로 진행하세요. 빌드 중에는 서비스가 중지됩니다. 완료 후 관리자 페이지를 새로고침하면 업데이트 표시가 사라집니다. GitHub에 올리는 것만으로 서버의 코드를 자동 교체하지 않습니다. 기존 영상과 설정은 유지됩니다.

GitHub Actions는 main push와 pull request마다 테스트와 빌드를 실행합니다. 운영 서버는 관리자 Update 버튼 또는 위 수동 절차로 갱신합니다.
