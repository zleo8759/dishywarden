# DishyWarden

[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | **한국어** | [Tiếng Việt](README.vi.md) | [Français](README.fr.md) | [Deutsch](README.de.md)

Starlink 안테나와 라우터를 위한 모니터링·분석 소프트웨어입니다. DishyWarden은 안테나 데이터를 실시간으로 수집해 로컬 데이터베이스에 저장하고, 문제의 원인을 알려 주며, 이상이 생기면 알림을 보냅니다.

<p align="center"><img src="docs/images/ko/dashboard.png" alt="대시보드" width="720"></p>

<table>
  <tr>
    <th width="50%">위성 레이더</th>
    <th width="50%">장애물 지도</th>
  </tr>
  <tr>
    <td><img src="docs/images/ko/satellites.png" alt="위성 레이더"></td>
    <td><img src="docs/images/ko/obstruction.png" alt="장애물 지도"></td>
  </tr>
</table>

<table>
  <tr>
    <th width="72%">원격 로그인과 QR 코드</th>
    <th width="28%">휴대폰 로그인 화면</th>
  </tr>
  <tr>
    <td><img src="docs/images/ko/remote-login.png" alt="원격 로그인과 QR 코드"></td>
    <td><img src="docs/images/ko/sign-in.png" alt="휴대폰 로그인 화면"></td>
  </tr>
</table>

<sub>스크린샷은 시뮬레이션 데이터입니다.</sub>

## 기능

- **실시간 대시보드**: 지연 시간, 처리량, 패킷 손실, 신호 품질, 장애물, 장비 상태를 매초 갱신합니다.
- **기록**: 모든 샘플을 로컬 SQLite에 저장하므로 몇 시간에서 몇 주 전까지 돌아볼 수 있습니다.
- **분석**: 장애물 하늘 지도, 안테나 정렬 안내, 하늘에 보이는 Starlink 위성 레이더, 근본 원인 진단.
- **경고와 알림**: 20개가 넘는 기본 규칙과 직접 정의하는 네트워크 프로브. 이메일 또는 Webhook(Telegram, Feishu, Bark, Home Assistant 등)으로 알립니다.
- **여러 사이트**: SSH, 원격 DishyWarden 에이전트 또는 클라우드 릴레이를 통해 하나의 콘솔에서 여러 안테나를 모니터링합니다.
- **원격 로그인**(기본값: 꺼짐): API 토큰이나 QR 코드로 로그인해 휴대폰이나 다른 컴퓨터에서 안테나 상태를 볼 수 있습니다. 종단 간 암호화된 릴레이를 거치므로 공인 IP가 필요 없습니다. 다른 기기에서는 보기만 할 수 있고 설정은 바꿀 수 없습니다.
- **7개 언어**: 영어, 중국어, 일본어, 한국어, 베트남어, 프랑스어, 독일어.

## 데이터 보안

- **사용자의 컴퓨터에 저장**: 측정 데이터, 기록, 위치, 설정은 로컬 SQLite 데이터베이스에 저장됩니다. 계정을 만들 필요가 없습니다. Linux와 macOS에서는 본인의 사용자 계정만 파일을 읽을 수 있고, Windows에서는 사용자 프로필 안에 저장됩니다.
- **기본적으로 전송되는 것**: DishyWarden 클라우드 서버로 암호화된 하트비트를 보냅니다. 장치 ID(해시값이며 안테나 자체의 ID가 아님), 무작위로 생성한 장치 비밀 키, 공인 IP 주소, 전송 간격, 화면 언어가 들어 있고 측정 데이터와 위치는 들어 있지 않습니다. 또한 CelesTrak에서 위성 궤도 데이터를 내려받고 npm에서 업데이트를 확인합니다.
- **켰을 때만 전송되는 것**: 경고는 직접 입력한 이메일 주소나 Webhook으로 전송되고, 네트워크 프로브는 직접 지정한 대상에 연결합니다. 사이트가 오프라인일 때 클라우드가 알리도록 설정하면 해당 이메일 주소와 Webhook URL도 클라우드 서버로 전송됩니다.
- **다른 기기의 접근**은 기본적으로 꺼져 있습니다. 켜면 API 토큰이 필요하고, 네트워크 외부에서는 HTTPS도 필요합니다. 다른 기기에서는 보기만 할 수 있습니다.
- **클라우드 릴레이**: 브라우저와 사용자의 컴퓨터 사이의 통신은 암호화됩니다. 인증서 키는 사용자의 컴퓨터에만 있으므로 클라우드 서버는 데이터를 읽을 수 없습니다.
- **직접 보호해야 하는 것**: SSH 및 이메일 비밀번호와 API 토큰은 로컬 데이터베이스에 암호화되지 않은 상태로 저장됩니다. 데이터 폴더(`~/.config/sl-monitor`)나 그 백업을 다른 사람에게 주지 마세요. 이 컴퓨터를 사용할 수 있는 사람은 로그인 없이 DishyWarden을 열 수 있습니다.
- **데이터 삭제**: 기록 보관 기간은 설정에서 정할 수 있습니다. `dishywarden uninstall --purge`는 로컬 데이터를 모두 삭제합니다.

## 설치

**포터블 패키지**(권장, Node.js 포함): [Releases](https://github.com/zleo8759/dishywarden/releases)에서 내려받아 압축을 풀고 실행 프로그램을 실행합니다.

| Windows           | macOS                 | Linux              |
| ----------------- | --------------------- | ------------------ |
| `DishyWarden.exe` | `DishyWarden.command` | `./DishyWarden.sh` |

macOS: Apple 서명이 없으므로 처음 실행하기 전에 패키지 안의 `README.txt`를 읽어 주세요. Linux에는 glibc 2.29 이상(Debian 11, Ubuntu 20.04, RHEL 9 이상)이 필요합니다.

**npm**(Node.js 22 이상):

```bash
npm install -g dishywarden --ignore-scripts
dishywarden
```

**Docker**(Linux, x64 및 arm64):

```bash
docker run -d --name dishywarden --restart unless-stopped --network host \
  -v dishywarden:/home/node/.config/sl-monitor dishywarden/dishywarden
```

Windows와 macOS의 Docker Desktop, Compose, 업데이트 방법은 [사용자 설명서](docs/DishyWarden-User-Manual.md#34-docker)(영어)를 참고하세요.

그런 다음 <http://localhost:8731>을 엽니다. 컴퓨터가 Starlink 네트워크에 연결되어 있으면 표준 주소 `192.168.100.1`에서 안테나를 찾아 몇 초 안에 데이터가 표시됩니다.

## 자주 쓰는 명령

포터블 패키지에서는 `dishywarden` 대신 실행 프로그램을 사용합니다.

| 명령                                                | 설명                                            |
| --------------------------------------------------- | ----------------------------------------------- |
| `dishywarden start` / `stop` / `restart` / `status` | 백그라운드 서비스 제어                          |
| `dishywarden autostart enable`                      | 로그인 시 자동 시작(Windows, macOS, Linux)      |
| `dishywarden uninstall [--purge]`                   | 프로그램 제거(`--purge`를 붙이면 데이터도 삭제) |

설치된 프로그램은 자동으로 업데이트되며, 설정에서 끌 수 있습니다.

## 문서

[사용자 설명서](docs/DishyWarden-User-Manual.md)(영어)에서 모든 페이지와 설정, 원격 사이트, 설정 파일, 문제 해결, 전체 경고 목록을 다룹니다.

## 개발

```bash
npm ci --ignore-scripts
npm run dev      # 자동 재시작 서버, http://localhost:8731
npm run check    # 라이선스 헤더, lint, 포맷, 타입 검사, 빌드, 테스트
```

## 라이선스

[LGPL-3.0-or-later](COPYING.LESSER). 서드파티 고지: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
