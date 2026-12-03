# C/P Debian 12 설치 및 사용 설명서

이 설명서는 Debian 12 서버에 C/P를 설치하고 Nginx를 통해 접속하는 과정을 안내합니다. 앱의 날씨 조건 재생, 한국 시간 기준 24/7 재생, 관리자 설정, 자동 업데이트와 백업 방법을 포함합니다.

작성 기준: 2026년 11월 27일 · 앱 버전 1.0.1 · 저장소: [banggumail/conditionalplayer](https://github.com/banggumail/conditionalplayer)

## 1. 전체 구성과 준비 사항

```text
방문자 브라우저
  → Nginx :80 / :443
    → C/P :5173 (127.0.0.1, 서버 내부에서만 접속)
      ├─ SQLite: 계정·설정·영상 목록
      ├─ 업로드 파일·HLS 조각
      └─ HLS worker: FFmpeg로 영상 분할
```

Nginx만으로 앱을 실행할 수는 없습니다. Node.js 앱과 HLS worker를 systemd 서비스로 실행하고, Nginx는 브라우저 요청을 앱으로 전달합니다.

준비할 항목은 다음과 같습니다.

| 항목 | 이 설명서의 기준 |
| --- | --- |
| 운영체제 | Debian 12 64비트, amd64 또는 arm64 |
| 실행 환경 | Node.js 24, npm, Git, FFmpeg·ffprobe |
| 서버 관리 권한 | sudo를 사용할 수 있는 계정 |
| 서비스 계정 | `conditionalplayer` — 설치 과정에서 생성 |
| 소스 코드 | `/srv/conditionalplayer` |
| 설정 DB | `/var/lib/conditionalplayer/data` |
| 업로드·HLS·favicon | `/var/lib/conditionalplayer/uploads` |
| 접속 주소 예시 | `player.example.com` — 본인의 도메인으로 변경 |
| 내부 포트 | `127.0.0.1:5173` |

이하 명령은 서버에 SSH로 접속한 sudo 사용자로 실행합니다. 각 단계가 성공한 것을 확인한 뒤 다음 단계로 진행하세요. 이미 같은 서비스 계정이나 디렉터리가 있으면 기존 설치 여부부터 확인합니다.

`player.example.com`은 설명용 주소입니다. 실제 도메인으로 바꾸세요. 내부망에서만 사용할 경우 `192.168.0.30` 같은 서버 IP로 바꿀 수 있으며, 이 경우 접속 주소도 `http://192.168.0.30`으로 맞춥니다. 이 설명서는 도메인의 루트(`/`)에 설치하는 구성이며 `/player/` 같은 하위 경로 설치는 다루지 않습니다.

라즈베리파이 4 4GB에서는 64비트 OS를 사용하고 영상 저장에는 USB SSD를 권장합니다. 업로드 원본에 더해 1시간 분량의 HLS 파일도 생성하므로 디스크에 여유를 두세요. 짧은 원본도 24/7 처리 시 1시간으로 반복되어 HLS 저장 용량이 커질 수 있습니다.

### 시간 확인

```bash
cat /etc/os-release
dpkg --print-architecture
timedatectl status
```

24/7 영상은 **KST (UTC+09:00)** 기준입니다. 서버의 표시 시간대가 UTC여도 앱은 KST로 계산하지만, 서버의 실제 시각은 정확해야 합니다. `System clock synchronized` 항목을 확인하고 서버의 NTP 시간 동기화를 유지하세요.

## 2. 필수 패키지 설치

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl xz-utils git nginx ffmpeg
ffmpeg -version
ffprobe -version
```

Nginx가 이미 설치되어 있으면 기존 사이트 설정을 유지합니다. 이 설명서의 사이트 설정만 별도로 추가하세요.

## 3. Node.js 24 설치

먼저 현재 버전을 확인합니다.

```bash
node --version
npm --version
```

이미 시스템 전체에서 Node.js 24를 사용할 수 있다면 아래 다운로드 과정은 생략할 수 있습니다. 이후 systemd 설정의 `PATH`에서 해당 Node.js와 npm이 실행되는지 확인하세요. Debian 12의 기본 `nodejs` 패키지만 설치한 상태라면 앱의 요구 버전과 다를 수 있습니다.

다음은 [Node.js 공식 24.22.3 배포본](https://nodejs.org/en/blog/release/v24.22.3)을 설치하는 예입니다. 기존 Node.js로 다른 앱을 운영 중이면 전역 경로를 바꾸기 전에 영향을 확인하세요.

```bash
CP_NODE_VERSION=v24.22.3
case "$(dpkg --print-architecture)" in
  amd64) CP_NODE_ARCH=x64 ;;
  arm64) CP_NODE_ARCH=arm64 ;;
  *) echo "이 예제는 amd64와 arm64를 지원합니다."; false ;;
esac
```

위 단계에서 지원되는 CPU가 확인되었을 때만 계속합니다.

```bash
CP_NODE_TMP="$(mktemp -d)"
cd "$CP_NODE_TMP"
CP_NODE_FILE="node-${CP_NODE_VERSION}-linux-${CP_NODE_ARCH}.tar.xz"
curl --fail --location --output "$CP_NODE_FILE" \
  "https://nodejs.org/dist/${CP_NODE_VERSION}/${CP_NODE_FILE}"
curl --fail --location --output SHASUMS256.txt \
  "https://nodejs.org/dist/${CP_NODE_VERSION}/SHASUMS256.txt"
sha256sum --check --ignore-missing SHASUMS256.txt
```

다운로드한 파일의 결과가 `OK`인지 확인한 뒤 설치합니다.

```bash
sudo tar -xJf "$CP_NODE_FILE" -C /opt
sudo ln -sfn "/opt/node-${CP_NODE_VERSION}-linux-${CP_NODE_ARCH}" /opt/node24
sudo ln -sfn /opt/node24/bin/node /usr/local/bin/node
sudo ln -sfn /opt/node24/bin/npm /usr/local/bin/npm
sudo ln -sfn /opt/node24/bin/npx /usr/local/bin/npx
hash -r
node --version
npm --version
```

Node.js 버전이 `v24.`로 시작하면 됩니다. 시스템 Node.js 자체의 보안 업데이트는 앱의 Update 버튼과 별도로 관리합니다.

## 4. 서비스 계정과 폴더 생성

```bash
sudo adduser --system --group --home /var/lib/conditionalplayer \
  --no-create-home conditionalplayer
sudo install -d -o conditionalplayer -g conditionalplayer -m 0750 \
  /srv/conditionalplayer \
  /var/lib/conditionalplayer \
  /var/lib/conditionalplayer/data \
  /var/lib/conditionalplayer/uploads
sudo -u conditionalplayer -H git clone \
  https://github.com/banggumail/conditionalplayer.git /srv/conditionalplayer
```

소스 폴더도 서비스 계정이 소유해야 관리자 화면에서 자동 업데이트할 수 있습니다. 이후 `git`, `npm` 작업은 이 계정으로 실행합니다.

## 5. 서버 주소와 저장 경로 설정

먼저 다음 파일을 만듭니다.

```bash
sudo -u conditionalplayer tee /srv/conditionalplayer/.env.local >/dev/null <<'ENV'
APP_ORIGIN="http://player.example.com"
HOST="127.0.0.1"
PORT="5173"
DATA_DIR="/var/lib/conditionalplayer/data"
UPLOAD_DIR="/var/lib/conditionalplayer/uploads"
GITHUB_REPOSITORY="banggumail/conditionalplayer"
GITHUB_BRANCH="main"
AUTO_UPDATE_ENABLED="1"
FFMPEG_PATH="/usr/bin/ffmpeg"
FFPROBE_PATH="/usr/bin/ffprobe"
ENV
sudo chmod 600 /srv/conditionalplayer/.env.local
sudo nano /srv/conditionalplayer/.env.local
```

`APP_ORIGIN`을 실제 접속 주소로 바꿉니다. 도메인 없이 내부 IP로 접속한다면 `http://192.168.0.30`처럼 입력하세요. 마지막 `/`와 `/admin`은 넣지 않습니다. HTTPS 적용 후에는 `https://...`로 다시 바꿉니다.

이 파일을 이미 만들어 운영 중이라면 위 `tee` 명령으로 덮어쓰지 말고 `nano`로 필요한 항목만 수정하세요. 이후 setup이 추가하는 `SESSION_SECRET`과 `ADMIN_PASSWORD_HASH`는 지우거나 다른 값으로 바꾸지 않습니다.

### 앱 설치와 첫 빌드

```bash
sudo -u conditionalplayer -H bash <<'SHELL'
set -e
cd /srv/conditionalplayer
npm ci
npm run setup
npm run build
SHELL
```

setup은 관리자 초기 계정과 필요한 폴더·DB를 준비합니다. 기상청 API Key는 나중에 관리자 화면에서 입력할 수 있습니다. 다른 컴퓨터의 `node_modules`나 `.next`를 복사하지 마세요.

## 6. systemd 서비스 등록

이 설명서 경로에 맞춘 서비스 파일을 설치합니다.

```bash
sudo cp /srv/conditionalplayer/deploy/debian12/conditionalplayer.service \
  /etc/systemd/system/conditionalplayer.service
sudo systemctl daemon-reload
sudo systemctl enable --now conditionalplayer
sudo systemctl status conditionalplayer --no-pager
curl --fail http://127.0.0.1:5173/api/clock
```

서비스가 `active (running)`이고 마지막 명령에서 현재 시각의 JSON이 나오면 앱이 실행 중입니다. `npm start` 안에서 앱과 HLS worker가 함께 시작되므로 worker 서비스를 별도로 추가하지 않습니다. 서버 재부팅 후에도 자동 실행됩니다.

Node.js를 다른 위치에 설치했다면 `/etc/systemd/system/conditionalplayer.service`의 `Environment=PATH=...`를 수정하고 `daemon-reload`와 서비스 재시작을 실행하세요. 서비스가 이미 5173 포트를 사용 중이므로 같은 위치에서 `npm start`를 중복 실행하지 않습니다.

## 7. Nginx 연결

### 새 사이트 설정 추가

```bash
sudo cp /srv/conditionalplayer/deploy/debian12/nginx.conf \
  /etc/nginx/sites-available/conditionalplayer
sudo nano /etc/nginx/sites-available/conditionalplayer
```

`server_name player.example.com;`을 실제 도메인 또는 내부 IP로 바꾸세요. 설정의 주요 내용은 다음과 같습니다.

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name player.example.com;

    client_max_body_size 40m;
    client_body_timeout 300s;

    location / {
        proxy_pass http://127.0.0.1:5173;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_connect_timeout 10s;
        proxy_send_timeout 300s;
        proxy_read_timeout 300s;
    }
}
```

영상은 4MiB 조각으로 나누어 전송합니다. `40m`는 **단일 요청** 제한이므로 전체 영상이 40MB보다 커도 업로드할 수 있습니다. Favicon은 최대 32MiB를 한 요청으로 보내므로 이를 포함해 설정한 값입니다. 버퍼링을 끄면 업로드와 영상 응답을 앱으로 바로 전달합니다. 시간 제한은 전체 영상의 길이를 의미하지 않습니다. 설정 동작은 [Nginx 프록시 문서](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_request_buffering)와 [요청 크기 문서](https://nginx.org/en/docs/http/ngx_http_core_module.html#client_max_body_size)를 참고하세요.

활성화하고 설정 검사를 통과한 뒤에만 reload합니다.

```bash
sudo ln -s /etc/nginx/sites-available/conditionalplayer \
  /etc/nginx/sites-enabled/conditionalplayer
sudo nginx -t
```

검사가 성공하면 실행합니다.

```bash
sudo systemctl enable --now nginx
sudo systemctl reload nginx
```

이미 같은 도메인의 Nginx 사이트를 운영한다면 새 서버 블록을 중복으로 만들지 말고 기존 해당 사이트에 프록시 설정을 반영하세요. 기존 HTTPS 인증서 설정도 유지합니다. 다른 사이트나 기본 사이트를 일괄 삭제할 필요는 없습니다.

도메인 DNS와 방화벽·공유기에서 필요한 80/443 포트를 연결하세요. 내부 앱 포트 5173은 외부에 개방하지 않습니다. 브라우저에서 `http://실제주소/api/clock`을 열어 JSON이 보이는지 확인합니다.

## 8. HTTPS 적용

이미 해당 도메인에 HTTPS가 설정되어 있으면 인증서 발급은 생략하고 `APP_ORIGIN`만 실제 HTTPS 주소로 맞춥니다.

다음은 공인 도메인의 DNS가 서버를 가리키고 외부에서 80/443 포트로 접속할 수 있는 경우의 예입니다. 내부 IP만 사용하는 설치에는 이 도메인 발급 명령을 그대로 적용하지 않습니다.

```bash
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d player.example.com
sudo nginx -t
```

이메일과 약관 안내를 따라 발급하고 HTTP를 HTTPS로 보내도록 설정합니다. Debian 12의 [Nginx Certbot 패키지](https://packages.debian.org/bookworm/python3-certbot-nginx)와 [Certbot Nginx 안내](https://eff-certbot.readthedocs.io/en/stable/using.html#nginx)를 참고하세요.

그다음 앱의 주소를 바꿉니다.

```bash
sudo nano /srv/conditionalplayer/.env.local
```

```dotenv
APP_ORIGIN="https://player.example.com"
```

```bash
sudo systemctl restart conditionalplayer
sudo systemctl enable --now certbot.timer
sudo certbot renew --dry-run
```

환경변수 변경에는 앱 재시작이 필요합니다. `APP_ORIGIN`만 바꾸는 경우 다시 빌드할 필요는 없습니다. 주소가 HTTP로 남아 있거나 도메인·포트가 다르면 관리자 저장과 로그인이 거부될 수 있습니다.

## 9. 첫 로그인과 기본 상태

| 화면 | 주소 예시 |
| --- | --- |
| 메인 | `https://player.example.com/` |
| 관리자 | `https://player.example.com/admin` |

초기 계정은 서버 터미널에서 확인합니다. 파일 내용은 외부에 공유하지 않습니다.

```bash
sudo -u conditionalplayer cat \
  /var/lib/conditionalplayer/data/initial-admin-password.txt
```

기본 ID는 `admin`입니다. 로그인한 뒤 **Account → Password → Change**에서 비밀번호를 변경하세요. 원하면 ID도 변경할 수 있습니다. 변경 후에는 새 계정 정보로 다시 로그인합니다.

새로 설치한 서버의 브라우저 타이틀은 **C/P**, 배경은 흰색, favicon은 비어 있는 상태입니다. 영상은 기본 제공하지 않으며 Normal·24/7에 업로드한 뒤 적용해야 합니다. 기본 날씨 조건은 눈이 올 때입니다. API Key와 재생 대상을 확인하기 전에는 배경만 보일 수 있습니다.

이후 GitHub 업데이트를 설치해도 관리자가 저장한 타이틀·배경·계정·영상 설정은 유지합니다.

## 10. 관리자 화면 사용법

### 저장의 기본 규칙

각 영역의 **Apply**는 해당 영역만 저장합니다. 입력만 바꾸거나 파일을 업로드한 것과 메인에 적용한 것은 다릅니다. 관측 위치와 재생 조건도 각각 Apply를 누릅니다. 변경 사항이 없거나 업로드·다른 저장 작업 중이면 Apply가 비활성화될 수 있습니다.

### Title, Color, Favicon, Preview

| 영역 | 사용법 |
| --- | --- |
| Title | 브라우저 탭 제목 입력 → Apply. 최대 100자 |
| Color | 색상 선택 또는 HEX 코드 입력 → Apply |
| Favicon | Upload → 이미지 선택 → 48px 미리보기 확인 → Apply |
| Favicon Delete | 커스텀 아이콘을 즉시 해제. 기본 SVG를 선택하지 않고 빈 상태로 표시 |
| Preview | 설정한 제목·색상·현재 재생 대상을 확인. 최종 확인은 메인 화면에서도 수행 |

Favicon은 PNG·JPG·WebP·GIF·SVG·AVIF·TIFF·HEIC·HEIF·BMP·ICO·기본 PSD 등을 지원하며, 입력 한도는 32MiB·6,400만 화소입니다. 비율을 유지해 PNG/ICO로 변환하며 GIF는 첫 프레임을 사용합니다. 원본 이미지 대신 변환된 아이콘만 저장합니다.

### Text

**Add**를 누르면 Text 1, Text 2, Text 3 순서로 항목이 생깁니다. 각 항목에 서로 다른 내용과 폰트 크기를 입력하고 Text 영역의 **Apply**를 눌러 저장하세요. 내용은 최대 1,000자, 폰트 크기는 12–240px이며 줄바꿈을 지원합니다. **Delete** 버튼으로 마지막 항목까지 삭제할 수 있습니다. 텍스트가 없으면 영상이 음소거로 먼저 재생되고, 화면을 클릭하거나 터치하면 소리가 켜집니다.

메인에서는 저장된 순서대로 텍스트를 하나씩 표시하며 마지막 문구를 클릭하면 소리와 함께 영상을 재생합니다. 새로고침하면 첫 문구부터 다시 시작합니다. 기본값은 `text 1`, `text 2`입니다. Preview에서도 작성 중인 문구와 크기를 즉시 확인하고 클릭해서 다음 단계로 이동할 수 있습니다. 마지막 문구를 클릭하면 영상이 재생됩니다. Preview의 **Sound On/Off**로 소리를 켜거나 끄고, **Refresh**로 첫 화면부터 다시 확인합니다. 기본값은 음소거이며 Refresh 시 사운드 설정은 유지됩니다.

### API Key

1. **API Key 발급받기**를 눌러 공공데이터포털의 [기상청 단기예보 API 페이지](https://www.data.go.kr/data/15084084/openapi.do)를 엽니다.
2. 활용 신청 후 일반 인증키의 **Decoding** 값을 복사합니다.
3. API Key 입력란에 붙여넣고 바로 아래 **Apply**를 누릅니다.
4. **API Key 등록됨** 표시와 상단 날씨 조회 결과를 확인합니다.

등록 상태는 키가 저장되어 있다는 뜻이며, 발급 계정 ID나 키의 실제 인증 성공을 나타내지는 않습니다. 활성화 대기·잘못된 키·통신 오류는 날씨 조회에서 확인합니다. 저장한 기존 키 원문은 입력란에 다시 표시하지 않습니다.

현재 입력란은 기상청 API용입니다. 다른 나라의 날씨 API 키나 다른 제공자의 키를 넣어도 자동으로 호환되지 않습니다. 날씨 조건을 쓰지 않으려면 **Condition**을 해제하세요.

### Normal 영상 업로드와 적용

1. **Videos → Normal → Upload**를 누르고 파일을 선택합니다.
2. 업로드 완료 후 목록의 파일명·해상도·용량·길이·Uploaded 날짜를 확인합니다.
3. 재생할 영상 하나를 체크합니다.
4. Normal 목록 아래 **Apply**를 누릅니다.
5. Playback Condition에서 Normal 사용 여부와 조건을 정하고 해당 **Apply**도 누릅니다.

브라우저 호환성을 위해 **MP4 / H.264** 영상을 준비하는 것을 권장합니다. 현재 Normal 업로더는 MP4·WebM을 받지만 브라우저가 해당 코덱을 지원해야 재생할 수 있습니다. 서버는 Normal 영상을 재인코딩하지 않습니다. Normal 목록의 **Loop**는 영상마다 설정하며 기본값은 체크 상태입니다. 변경한 뒤 Normal의 **Apply**를 눌러 저장하세요. Loop를 해제하면 한 번 재생한 뒤 마지막 장면을 유지하고, 화면 클릭·탭 전환으로 다시 시작하지 않으며 페이지를 새로고침해야 다시 재생합니다. Preview의 **Refresh**로도 다시 확인할 수 있습니다. 방문자마다 재생 시작 위치가 다를 수 있습니다.

업로드 중 **Stop**은 전송을 취소합니다. 중단 후 이어 올리려면 **Retry**를 누르고 처음 선택했던 것과 같은 원본 파일을 다시 선택합니다. 업로드 자체가 완료된 영상을 지우려면 **Delete**를 누르고 관리자 비밀번호를 입력합니다. 적용 중인 영상을 삭제하면 해당 선택도 해제됩니다.

### 24/7 영상 업로드와 적용

1. **Videos → 24/7**의 시간별 목록에서 원하는 시간의 **Upload**를 누릅니다.
2. 해당 시간대의 영상 파일을 선택합니다.
3. 업로드 뒤 서버의 HLS 분할 처리가 끝나 **Ready**가 될 때까지 기다립니다.
4. Videos의 24/7 적용용 **Apply**를 누릅니다.
5. Playback Condition에서 24/7 사용 여부와 조건을 정하고 **Apply**를 누릅니다.

한 시간대만 준비해도 적용할 수 있으며 24개 전체를 채울 필요는 없습니다. `n/a`인 시간대에는 배경만 표시됩니다. 현재 시간대의 시간 표시는 초록 배경으로 구분합니다.

| 항목 | 24/7 기준 |
| --- | --- |
| 파일·영상 코덱 | MP4, H.264, 8비트 4:2:0 |
| 음성 구성 | AAC 한 트랙 또는 음성 없음 |
| 여러 시간대 영상 | 해상도·프레임레이트·음성 구성을 동일하게 준비 |
| 권장 키프레임 간격 | 2초 이하로 영상 제작 단계에서 설정 |
| 60분보다 짧은 영상 | 반복해 1시간 분량의 HLS 생성 |
| 60분보다 긴 영상 | 앞의 1시간 사용 |
| 변환 방식 | FFmpeg로 HLS 분할, 재인코딩 없이 원본 해상도 유지 |
| 서버 상태 | `HLS worker online` 표시 확인 |

예를 들어 14시 슬롯에 저장된 영상은 KST 14:20에 접속하면 약 20분 지점부터 재생합니다. 10분짜리 원본이면 반복된 시간표의 해당 위치를 보게 됩니다. 방문자들은 같은 시간대를 기준으로 보지만 네트워크와 브라우저 상태에 따른 약간의 차이는 있을 수 있습니다.

모바일에서는 세로·가로 방향에 맞춰 영상 전체가 화면 안에 들어오도록 비율을 유지해 축소하며, 남는 공간에는 설정한 배경색을 표시합니다. 브라우저 주소창 등으로 표시 영역이 달라지면 영상 크기도 함께 조절됩니다. 원본에 검은 여백이 포함되어 있으면 그대로 표시됩니다. 서버가 자동으로 크롭하거나 다른 해상도로 바꾸지는 않습니다. 메인에 접속하면 관리자 Text 영역에 저장된 문구를 차례로 클릭한 뒤 소리와 함께 재생합니다. 기본 문구는 `text 1`, `text 2`이며, 저장한 문구가 1개이면 1번, 3개이면 3번 클릭합니다. 원본에 오디오 트랙이 있어야 소리가 나며, 관리자 미리보기는 기본 음소거이며 Sound On/Off로 전환할 수 있습니다. 관람 화면에는 재생·일시정지·탐색 컨트롤이 없습니다.

### Playback Condition 선택

**Normal / 24/7** 체크박스는 사용할 영상 종류를 선택하고, **Condition**은 날씨 조건을 적용할지 정합니다.

| Normal | 24/7 | Condition | 조건 충족 시 | 조건 미충족 시 |
| --- | --- | --- | --- | --- |
| 체크 | 해제 | 체크 | Normal | 배경 |
| 해제 | 체크 | 체크 | 현재 시간대 24/7 | 배경 |
| 체크 | 체크 | 체크, ‘조건 충족 시 재생’ Normal | Normal | 현재 시간대 24/7 |
| 체크 | 체크 | 체크, ‘조건 충족 시 재생’ 24/7 | 현재 시간대 24/7 | Normal |
| 체크 | 해제 | 해제 | Normal 항상 재생 | Normal 항상 재생 |
| 해제 | 체크 | 해제 | 24/7 항상 재생 | 24/7 항상 재생 |
| 체크 | 체크 | 해제 | ‘항상 재생할 영상’에서 선택한 종류 | 동일 |
| 해제 | 해제 | 어느 상태든 | 배경 | 배경 |

선택된 Normal 영상이 없거나 해당 24/7 슬롯이 비어 있으면 그 대상 대신 배경이 나옵니다. 날씨 정보를 가져오지 못했거나 오래된 경우에는 조건 미충족으로 처리합니다.

‘눈이 오면 Normal, 그 외에는 24/7’을 설정하려면 다음 순서로 진행합니다.

1. Normal 영상과 사용할 24/7 슬롯을 각각 업로드하고 적용합니다.
2. Normal과 24/7을 모두 체크합니다.
3. Condition을 체크합니다.
4. **조건 충족 시 재생**을 **Normal**로 선택합니다.
5. 관측 위치를 선택하고 위치의 **Apply**를 누릅니다.
6. 날씨 조건을 **눈이 올 때**로 설정하고 재생 조건의 **Apply**를 누릅니다.

조건은 기온 이상·이하, 비, 눈, 비·눈 혼합, 강수 없음 등을 조합할 수 있습니다. 여러 조건은 **모든 조건 충족 (AND)** 또는 **하나 이상 조건 충족 (OR)** 중 선택하며 최대 10개까지 설정합니다. Condition을 해제하면 날씨 조건 입력은 비활성화됩니다.

## 11. 앱 업데이트

### 관리자 화면에서 자동 설치

1. 개발 컴퓨터의 변경 사항을 GitHub main에 push합니다.
2. [GitHub Actions](https://github.com/banggumail/conditionalplayer/actions)의 테스트·빌드 성공을 확인합니다.
3. 운영 관리자 화면은 보이는 탭에서 약 5분 간격으로 새 코드를 확인합니다.
4. Version 옆 **Update**를 누르고 확인 창에서 **Update**를 누릅니다.
5. 설치·빌드·재시작 동안 기다립니다. 완료되면 관리자 화면이 자동으로 새로고침됩니다.

설치 중에는 영상 재생과 관리자 접속이 중단됩니다. 업데이트 창은 단계 기준 예상 진행률(0–100%)과 막대를 표시하고, 설치·빌드 중에도 진행 상태를 조회합니다. 백업 15–20%, 설치 25%, 빌드 65%, 재시작·정상 작동 확인 95%를 거쳐 성공 시에만 100%가 됩니다. 각 단계가 진행되는 동안 수치가 유지될 수 있으며, 실패하면 마지막 진행률과 복구 안내를 표시합니다. 상태 조회 서버와 앱이 전환되는 짧은 순간에는 Nginx가 502를 표시할 수 있습니다. 관리자 확인 창은 연결을 다시 시도합니다. 창을 닫아도 서버의 업데이트는 계속됩니다.

영상 업로드·HLS 처리가 진행 중이면 완료 후 다시 시도합니다. 서버의 소스를 직접 수정했거나 추적되지 않은 파일을 추가했거나, 실행 빌드와 Git HEAD가 다르거나, main이 현재 버전에서 이어지는 변경이 아니면 업데이트를 거부합니다. 서버에서는 코드 수정 대신 개발 컴퓨터에서 수정 후 push하세요.

이 기능이 없는 이전 버전에서 처음 업데이트할 때는 기존 안내 창이 표시됩니다. 진행률 기능을 포함한 버전이 설치된 다음 업데이트부터 진행률을 확인할 수 있습니다.

자동 설치는 운영 `npm start`에서 실행되며 개발 `npm run dev`에서는 실행되지 않습니다. `.env.local`의 `AUTO_UPDATE_ENABLED=0`이면 비활성화됩니다. 기존 systemd 파일에 같은 이름의 `Environment=`가 있으면 그 값이 우선하므로 함께 확인하세요. 현재 공개 저장소는 토큰 없이 확인합니다. 비공개로 전환하면 `GITHUB_UPDATE_TOKEN`의 Contents 읽기 권한과 서버 Git fetch용 인증을 별도로 준비해야 합니다.

실패하면 Git commit·기존 빌드·의존성·설정 DB를 복원합니다. 영상 원본은 이동하지 않습니다. `.update-backup/`에는 직전 백업을 보관하며, 업데이트 중 중단되면 다음 운영 시작에서 복구 기록을 처리합니다. 실제 하드웨어·디스크 장애에 대비한 별도 백업도 유지하세요.

### 수동 업데이트

진행 중인 작업이 끝난 것을 확인하고 12절의 백업을 만든 뒤 실행합니다.

```bash
sudo systemctl stop conditionalplayer
sudo -u conditionalplayer -H bash <<'SHELL'
set -e
cd /srv/conditionalplayer
git status --short
if [ -n "$(git status --porcelain)" ]; then
  echo "서버 소스의 변경 사항을 먼저 확인해주세요."
  exit 1
fi
git pull --ff-only origin main
npm ci
npm run build
SHELL
```

모든 명령이 성공했을 때 시작합니다.

```bash
sudo systemctl start conditionalplayer
sudo systemctl status conditionalplayer --no-pager
```

`git status --short`에 변경 파일이 나온다면 먼저 원인을 확인합니다. 설치·빌드 실패를 무시하고 다음 명령으로 넘어가지 마세요. 환경변수·업로드·DB는 Git 업데이트에 포함되지 않습니다. Nginx나 systemd 설정 파일이 저장소에서 바뀌어도 `/etc`에 설치한 사본까지 자동 교체되지는 않습니다.

## 12. 백업과 서버 이전

백업할 핵심 파일은 다음과 같습니다.

| 대상 | 이유 |
| --- | --- |
| `/srv/conditionalplayer/.env.local` | 세션 비밀 값·저장 경로 등. DB의 암호화된 키를 읽는 데 필요 |
| `/var/lib/conditionalplayer/data/` 전체 | SQLite·계정·설정·영상 기록 |
| `/var/lib/conditionalplayer/uploads/` 전체 | 영상 원본·HLS·favicon·중단된 업로드 |
| Git commit 번호 | 해당 데이터와 함께 사용하던 코드 버전 |
| Nginx·systemd 설정 | 도메인·서비스 실행 환경 |

SQLite의 WAL 파일까지 일관되게 보관하려면 앱과 worker가 중지된 상태에서 복사합니다. 자동 업데이트가 진행 중일 때는 끝난 뒤 백업하세요.

```bash
sudo systemctl stop conditionalplayer
CP_BACKUP_DIR="/var/backups/conditionalplayer/$(date +%Y%m%d-%H%M%S)"
sudo install -d -m 0700 "$CP_BACKUP_DIR"
sudo cp -p /srv/conditionalplayer/.env.local "$CP_BACKUP_DIR/.env.local"
sudo cp -a /var/lib/conditionalplayer/data "$CP_BACKUP_DIR/data"
sudo cp -a /var/lib/conditionalplayer/uploads "$CP_BACKUP_DIR/uploads"
sudo -u conditionalplayer git -C /srv/conditionalplayer rev-parse HEAD \
  | sudo tee "$CP_BACKUP_DIR/commit.txt" >/dev/null
sudo cp -p /etc/nginx/sites-available/conditionalplayer "$CP_BACKUP_DIR/nginx.conf"
sudo cp -p /etc/systemd/system/conditionalplayer.service "$CP_BACKUP_DIR/conditionalplayer.service"
sudo systemctl start conditionalplayer
echo "$CP_BACKUP_DIR"
```

`/var/backups`가 같은 디스크라면 디스크 고장에는 대비할 수 없습니다. 생성된 백업을 별도 디스크나 비공개 원격 저장소에도 복사하세요. 영상 용량만큼 추가 공간이 필요하며 백업에는 비밀번호 해시와 암호화 키가 포함되므로 공개 GitHub에 올리지 않습니다.

새 서버로 옮길 때는 Git clone으로 소스를 받고 위 백업의 `.env.local`, `data`, `uploads`를 같은 위치에 복원합니다. 서비스 계정 소유권과 `APP_ORIGIN`을 새 서버에 맞춘 뒤 그 장치에서 `npm ci`와 빌드를 새로 실행합니다. `node_modules`와 `.next`는 옮기지 않습니다.

### 백업에서 복구할 때

1. 서비스를 중지하고 현재 `.env.local`, `data`, `uploads`도 다른 위치에 보관합니다.
2. 백업의 `commit.txt`에 적힌 코드 버전을 준비합니다. 운영 소스의 미저장 변경이 있다면 먼저 따로 보관하세요.
3. 백업의 `.env.local`, `data`, `uploads`를 **같은 백업 시점의 묶음**으로 복원합니다. 최신 폴더 위에 일부 파일만 덮어쓰지 않습니다.
4. 복원한 파일과 폴더를 서비스 계정이 읽고 쓸 수 있게 맞춥니다.
5. 복구 시점 이후에 만들어진 `.update-backup/` 복구 기록이 있다면 별도 위치로 보관해 자동 복구와 수동 복구가 충돌하지 않게 합니다.
6. 해당 코드 버전에서 `npm ci`, `npm run build`를 실행한 뒤 서비스를 시작하고 메인·관리자·영상 재생을 확인합니다.

백업 시점 이후의 업로드와 설정은 복구본에 포함되지 않습니다. 타이틀만 기본값으로 돌리려는 목적으로 DB 전체를 삭제할 필요는 없습니다.

## 13. 자주 쓰는 관리 명령

```bash
# 상태·재시작·중지
sudo systemctl status conditionalplayer --no-pager
sudo systemctl restart conditionalplayer
sudo systemctl stop conditionalplayer

# 앱과 HLS worker 로그
sudo journalctl -u conditionalplayer -n 100 --no-pager
sudo journalctl -u conditionalplayer -f

# Nginx 검사·로그
sudo nginx -t
sudo tail -n 100 /var/log/nginx/conditionalplayer.error.log

# 디스크·시간
df -h /srv/conditionalplayer /var/lib/conditionalplayer
timedatectl status

# Git 상태
sudo -u conditionalplayer git -C /srv/conditionalplayer status --short
sudo -u conditionalplayer git -C /srv/conditionalplayer log -1 --oneline
```

비밀번호를 잊었을 때는 다음 명령으로 새 비밀번호를 입력합니다. 입력 내용은 터미널에 표시되지 않습니다.

```bash
sudo -u conditionalplayer -H bash -c \
  'cd /srv/conditionalplayer && npm run admin:password'
```

변경 후 기존 로그인 세션은 만료됩니다. 앱 업데이트 실패 로그는 `/var/lib/conditionalplayer/data/updates/` 아래의 `.log` 파일에 있습니다.

## 14. 문제 해결

| 증상 | 확인할 내용 |
| --- | --- |
| Nginx 502 | 앱 서비스 상태와 `curl http://127.0.0.1:5173/api/clock` 확인. 자동 업데이트 중이라면 완료까지 기다림 |
| 기본 Nginx 화면이 나옴 | DNS·접속 Host와 `server_name`, sites-enabled 링크 확인 |
| 로그인·저장 요청이 거부됨 | 실제 접속 주소와 `.env.local`의 APP_ORIGIN 일치 여부 확인. HTTPS 변경 후 앱 재시작 |
| 업로드 시 413 | 해당 사이트의 client_max_body_size와 중간 프록시 제한 확인. 수정 후 nginx -t와 reload |
| HLS worker offline | 서비스 로그, FFmpeg·ffprobe 설치, 저장 경로 쓰기 권한, 디스크 확인 |
| 해상도·프레임레이트·음성 구성 오류 | 24/7에 적용할 영상끼리 동일하게 제작. 서버는 이를 자동 재인코딩해 맞추지 않음 |
| 키프레임·타임스탬프 오류 | 제작 프로그램에서 키프레임 간격과 파일 내보내기 설정을 확인하고 새 원본 준비 |
| 영상 대신 배경 | 선택한 영상에 Apply했는지, Normal/24/7 체크, Condition, 현재 슬롯의 Ready·적용 상태 확인 |
| 날씨 Loading | API Key의 서비스 신청·Decoding 값·활성화, 서버 외부 HTTPS 통신, 상단 조회 오류 확인 |
| API Key 등록됨인데 날씨가 안 나옴 | 등록 표시는 저장 여부. 키 인증·호출 제한·발급 서비스·통신 상태는 별도 확인 |
| 24/7 시간대가 어긋남 | 서버 시각과 NTP 확인. 앱 기준은 KST이며 브라우저의 해외 시간대로 슬롯을 바꾸지 않음 |
| 소리가 안 나옴 | 메인에서 모든 텍스트를 차례로 클릭했는지, 원본에 오디오 트랙이 있는지, 기기·브라우저 음량 확인. 관리자 미리보기의 Sound On/Off 설정 확인 |
| Update가 안 보임 | main에 새 commit이 있는지, 탭을 열어둔 뒤 확인 간격을 기다렸는지, GitHub 연결 여부 확인 |
| 자동 업데이트를 시작할 수 없음 | 운영 npm start 실행, AUTO_UPDATE_ENABLED, Git 변경 파일, origin·main·빌드 commit 일치, 업로드·HLS 작업 확인 |
| 빌드가 종료되거나 메모리 부족 | 다른 무거운 작업 중지, 메모리·디스크·시스템 로그 확인. 필요 시 서버의 swap 구성 점검 |

기존 영상·설정을 유지하려면 오류 해결 중에 `data`, `uploads`, `.env.local`을 임의로 삭제하지 마세요. 먼저 백업과 로그를 확인합니다.
