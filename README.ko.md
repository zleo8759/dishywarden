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

<sub>스크린샷은 시뮬레이션 데이터입니다.</sub>

## 기능

- **실시간 대시보드**: 지연 시간, 처리량, 패킷 손실, 신호 품질, 장애물, 장비 상태를 매초 갱신합니다.
- **기록**: 모든 샘플을 로컬 SQLite에 저장하므로 몇 시간에서 몇 주 전까지 돌아볼 수 있습니다.
- **분석**: 장애물 하늘 지도, 안테나 정렬 안내, 하늘에 보이는 Starlink 위성 레이더, 근본 원인 진단.
- **경고와 알림**: 20개가 넘는 기본 규칙과 직접 정의하는 네트워크 프로브. 이메일 또는 Webhook(Telegram, Feishu, Bark, Home Assistant 등)으로 알립니다.
- **여러 사이트**: SSH 또는 원격 DishyWarden 에이전트를 통해 하나의 콘솔에서 여러 안테나를 모니터링합니다.
- **7개 언어**: 영어, 중국어, 일본어, 한국어, 베트남어, 프랑스어, 독일어.

모든 데이터는 사용자의 컴퓨터에 저장됩니다. 알림이나 클라우드 하트비트 모니터링을 켜지 않으면 외부로 아무것도 보내지 않습니다.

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
