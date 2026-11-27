# GitHub 배포와 업데이트

저장소: https://github.com/banggumail/conditionalplayer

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

서버에서 실행 중인 빌드의 Git commit과 GitHub main을 비교합니다. main에 새 commit이 있으면 관리자 크레딧의 Version 옆에 **업데이트 있음** 링크가 나타납니다. 초기 확인 후 5분 간격으로 확인하며, 숨겨진 탭에서는 확인하지 않습니다. 링크는 변경 내용을 엽니다. 업데이트를 서버에 설치하는 동작은 수행하지 않습니다.

아래 설정은 `.env.local`에서 변경할 수 있습니다. 현재 공개 저장소는 토큰 없이 조회합니다. 비공개로 바꾸면 해당 저장소의 Contents 읽기 권한만 가진 fine-grained token을 `GITHUB_UPDATE_TOKEN`에 저장해야 합니다. 토큰을 GitHub에 커밋하거나 브라우저 코드에 넣지 마세요.

```dotenv
GITHUB_REPOSITORY=banggumail/conditionalplayer
GITHUB_BRANCH=main
GITHUB_UPDATE_TOKEN=
```

네트워크·인증·GitHub API 오류는 최신 상태로 판정하지 않습니다. Git 기록이 없는 소스 압축파일로 빌드하면 비교할 commit이 없어 표시가 동작하지 않습니다. 서버에는 `git clone`으로 설치하세요. Version 1.0은 package.json의 1.0.0에서 표시합니다.

## 서버에 업데이트 적용

진행 중인 업로드가 끝난 뒤 서버를 중지하고 `.env.local`, `data/`, `uploads/`를 별도 디스크에 백업하세요. SQLite 백업은 서버가 중지된 상태에서 data 폴더 전체를 복사합니다. 이후 프로젝트 폴더에서 실행합니다.

```sh
sudo systemctl stop conditionalplayer
git pull --ff-only origin main
npm ci
npm run build
sudo systemctl start conditionalplayer
```

각 단계가 성공한 것을 확인하고 다음 단계로 진행하세요. 빌드 중에는 서비스가 중지됩니다. 완료 후 관리자 페이지를 새로고침하면 업데이트 표시가 사라집니다. GitHub에 올리는 것만으로 서버의 코드를 자동 교체하지 않습니다. 기존 영상과 설정은 유지됩니다.

GitHub Actions는 main push와 pull request마다 테스트와 빌드를 실행합니다. 실제 라즈베리파이 배포는 위 절차로 수행합니다.
