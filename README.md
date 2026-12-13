# 🌱 EcoGuard

**라즈베리파이 센서로 강의실의 재실 여부와 에어컨 가동 상태를 판단해, 비어 있는 강의실에서 낭비되는 냉난방 에너지를 알리고 IR로 차단하는 시스템**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Express](https://img.shields.io/badge/Express-5.x-000000?logo=express&logoColor=white)](https://expressjs.com)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)](https://vite.dev)
[![MySQL](https://img.shields.io/badge/MySQL-8.x-4479A1?logo=mysql&logoColor=white)](https://www.mysql.com)
[![Raspberry Pi](https://img.shields.io/badge/Raspberry%20Pi-sensor%20node-A22846?logo=raspberrypi&logoColor=white)](https://www.raspberrypi.com)
[![Python](https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white)](https://www.python.org)
[![YOLO](https://img.shields.io/badge/YOLO-yolo11n-00FFFF?logo=yolo&logoColor=black)](https://docs.ultralytics.com)

> 대진대학교 컴퓨터공학전공 졸업작품 (2026) — 냉난방 에너지 누출 감지 및 자동 차단

---

## 왜 만들었나

대학 강의실은 수업이 끝난 뒤에도 에어컨이 켜져 있는 경우가 많습니다.
기존 절전 방식은 사람이 직접 확인하고 끄는 것에 의존했기 때문에, **"정말 비어 있는지"를 센서로 확인하고 "정말 켜져 있는지"를 확인한 뒤에만 개입**하는 구조를 목표로 했습니다.

EcoGuard 는 이 두 가지를 각각 독립적으로 판단하고, 두 판단이 모두 성립할 때만 누출로 간주합니다.

| 판단 | 사용 센서 | 조건 |
| --- | --- | --- |
| 강의실이 비었는가 | PIR ×4, 카메라(YOLO) | 카메라 인원 0명 **그리고** PIR 4채널 10분 이상 무감지 **그리고** 4채널 모두 수집이 끊기지 않았을 때 → `POSSIBLY_EMPTY` |
| 에어컨이 켜져 있는가 | MPU6050, DHT22 ×2 | 진동 RMS가 임계값 이상인 비율 ≥ 60% **또는** 송풍구–실내 온도차 ≥ 3℃ → `RUNNING_SUSPECTED` |
| 에너지 누출인가 | 위 두 판단 + 시간표 | 무인 가능성 **그리고** 가동 의심 **그리고** 수업 시간 외 → `LEAK_SUSPECTED` |

## 아키텍처

```mermaid
flowchart LR
    subgraph EDGE["라즈베리파이 · 센서 노드"]
        direction TB
        DHT["DHT22 ×2<br/>실내 / 송풍구"]
        PIR["PIR ×4<br/>GPIO 17·27·22·23"]
        MPU["MPU6050<br/>I2C 진동"]
        CAM["CSI 카메라 + YOLO11n"]
        COL["수집 스크립트<br/>send_*.py"]
        IR["IR LED<br/>GPIO18 · 38kHz"]
        IRS["IR 제어 서버<br/>:5000"]
        DHT --> COL
        PIR --> COL
        MPU --> COL
        CAM --> COL
        IRS --> IR
    end

    subgraph SERVER["웹 서버 · Node.js :3000"]
        direction TB
        API["Express API<br/>27개 엔드포인트"]
        ENGINE["판단 로직<br/>재실 · 가동<br/>누출 · 과냉난방"]
        DB[("MySQL<br/>ecoguard · 27 tables")]
        API --> ENGINE
        API --> DB
    end

    WEB["웹 대시보드<br/>React + Vite :5173"]
    KMA["기상청 초단기실황<br/>공공데이터포털"]

    COL -- "POST /api/*/readings/test<br/>X-Device-Token" --> API
    KMA --> API
    API -- "POST /ir/command<br/>X-IR-Token" --> IRS
    WEB <-- "REST · 5~15초 폴링" --> API
```

### 에너지 누출 판정부터 차단까지

```mermaid
sequenceDiagram
    autonumber
    participant S as 센서 노드
    participant API as Express API
    participant DB as MySQL
    participant U as 대시보드
    participant PI as IR 제어 서버

    S->>API: POST /api/pir/readings/test (10초 주기)
    S->>API: POST /api/camera/readings/test (10초 주기)
    S->>API: POST /api/mpu6050/readings/test (10초 주기)
    API->>DB: sensor_reading 저장

    Note over API: 10초마다 재실 상태 자동 평가<br/>15초마다 누출 여부 자동 평가
    API->>DB: device_state_history · energy_event 기록

    U->>API: GET /api/energy-leak/status
    API-->>U: LEAK_SUSPECTED + 판단 근거
    U->>API: PATCH /api/energy-events/{id}/acknowledge (관리자 확인)
    U->>API: POST /api/ir/command { command: "POWER_OFF" }
    API->>PI: POST :5000/ir/command (X-IR-Token)
    PI-->>API: IR_SENT
    API->>DB: ir_command_log · control_command · saving_estimate
```

## 주요 기능

### 1. 재실 판단 (PIR + 비전 융합)

* PIR 4채널의 **최근 30초 내 수신 여부**와 **10분 연속 수집 여부**를 함께 검사해, 센서가 죽었을 때 발생하는 "거짓 무인"을 걸러냅니다.
* 카메라는 촬영 이미지를 서버로 보내지 않고, 라즈베리파이에서 YOLO11n 으로 추론해 **인원수와 최저 신뢰도만** 전송합니다. (원본 프레임은 기기 밖으로 나가지 않음)
* 결과는 `OCCUPIED` / `POSSIBLY_EMPTY` / `UNKNOWN` 세 가지로만 반환하고, 근거(`reason`, `cameraFresh`, `pirStatus`, `collectionContinuous`)를 함께 남깁니다.
* 판단이 바뀔 때만 `device_state_history` 에 기록합니다. (동일 상태 반복 저장 방지)

### 2. 냉난방기 가동 판단 (진동 + 온도 융합)

* MPU6050 으로 60초 구간의 진동 RMS 를 20회 샘플링하고, 2.0 m/s² 이상인 비율로 가동/정지를 추정합니다. (≥ 60% 가동 의심, < 20% 정지 의심, 최소 4샘플 필요)
* 송풍구와 실내 DHT22 의 온도차가 3℃ 이상이면 가동으로 판단하고, 온도차의 부호로 **냉방 / 난방 방향**을 추정합니다.
* 두 근거를 OR 로 결합해 `RUNNING_SUSPECTED` / `STOPPED_SUSPECTED` / `UNKNOWN` 을 반환하며, 두 근거를 응답에 모두 노출합니다.

### 3. 에너지 누출 알림과 이력

* 서버가 15초마다 스스로 판정해 `energy_event` 에 `OPEN` 이벤트를 만들고, 조건이 풀리면 `RESOLVED` 로 닫습니다.
* 관리자가 대시보드에서 확인(`ACKNOWLEDGED`) 처리할 수 있습니다.
* 대시보드는 15초마다 진행 중인 이벤트를 조회해 상단에 알림을 표시합니다.

### 4. 과냉방 · 과난방 감지

* 실내 온도는 DHT22, 실외 기온은 **기상청 초단기실황 API**(공공데이터포털)에서 가져옵니다. (10분 캐시)
* 과냉방: 실외가 실내보다 5℃ 이상 높고 실내가 26℃ 이하
* 과난방: 실내가 실외보다 5℃ 이상 높고, 송풍구가 실내보다 3℃ 이상 높음
* 데이터가 부족하면 추정하지 않고 `UNKNOWN` 과 사유를 반환합니다.

### 5. IR 원격 제어

* 라즈베리파이에 `ir_control_server.py` 를 띄우고, 서버가 `X-IR-Token` 헤더로 인증해 명령을 전달합니다.
* 지원 명령: `POWER_OFF`, `TEMP_UP`, `TEMP_DOWN`
* IR 파형은 아두이노에서 캡처한 raw 데이터를 38kHz 캐리어(ON 9µs / OFF 17µs)로 `pigpio` 파형으로 변환해 송신합니다.
* 전원 차단은 **5분 쿨다운**과 진행 중 중복 요청 차단을 적용하고, 모든 명령을 `ir_command_log` · `control_command` 에 남깁니다.
* `POST /api/ir/command` 는 로그인 + `Origin` 확인 + **루프백 주소에서 온 요청**만 허용합니다. (대시보드가 실행 중인 PC에서만 제어)

### 6. 절감량 산정과 통계

* 전원 차단이 실제로 송신된 경우(`result = IR_SENT`)에만 절감 기록을 만듭니다.
* `hvac_unit.average_power_kw` × 다음 수업까지의 미가동 시간 × `electricity_tariff.krw_per_kwh` 로 계산하고, 같은 수업에 대한 중복 집계를 막습니다.
* 대시보드의 에너지 통계 탭에서 월별 누출 감지 횟수 / 절감 kWh / 예상 절감액을 전환해 볼 수 있습니다.

### 7. 대시보드

* MySQL 에 세션을 저장하는 로그인 (argon2id 해시 검증, 15분 내 5회 실패 시 차단)
* 탭 구성: **메인 화면**(온습도·재실·가동·PIR 수신 상태·이벤트 로그), **에너지 통계**, **로그**
* 갱신 주기: 온습도·재실·가동·로그 5초, 송풍구 10초, 누출 알림 15초, 실외 기온 10분
* 기기 선택 후 **전원 차단** · **센서 테스트** 실행

## 저장소 구조

```
EcoGuard/
├── 1. Python/                    # 라즈베리파이에서 실행하는 수집·제어 스크립트
│   ├── send_dht22.py             #   DHT22 실내/송풍구 온습도 → 10초 주기 전송
│   ├── send_pir.py               #   PIR 4채널 움직임 → 10초 주기 전송
│   ├── send_mpu6050.py           #   MPU6050 진동 RMS → 10초 주기 전송
│   ├── send_camera.py            #   CSI 카메라 + YOLO11n 인원수 → 10초 주기 전송
│   ├── ir_control_server.py      #   IR 명령 수신 HTTP 서버 (:5000)
│   ├── send_ir_powerOFF.py       #   에어컨 전원 토글 IR 송신
│   ├── send_ir_tempUP.py         #   온도 1℃ 올림 IR 송신
│   ├── send_ir_tempDOWN.py       #   온도 1℃ 내림 IR 송신
│   └── requirements.txt
├── 2. Database/
│   ├── Dump20261112.sql          # MySQL 스키마 + 측정 데이터 (인증 값은 제거)
│   └── README.md                 # 덤프 가져오기 · 관리자 계정 생성
├── 3. Web Dashboard/
│   └── ecoguard-server/
│       ├── server.js             # Express API + 판단 로직 (27개 엔드포인트)
│       ├── .env.example          # 필요한 환경 변수 목록
│       └── ecoguard-client/      # React + Vite 대시보드
└── LICENSE
```

## 실행 방법

### 준비물

* Node.js 20 이상 (Express 5 / Vite 8)
* MySQL 8
* 라즈베리파이 (Raspberry Pi OS, Python 3.11) + DHT22 ×2, PIR ×4, MPU6050, CSI 카메라, IR LED

### 1) 데이터베이스

```bash
mysql -u root -p -e "CREATE DATABASE ecoguard CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
mysql -u root -p ecoguard < "2. Database/Dump20261112.sql"
```

덤프에는 공개를 위해 비밀번호 해시를 지운 값이 들어 있습니다. 관리자 계정 생성 방법은 [`2. Database/README.md`](2.%20Database/README.md) 를 참고하세요.

### 2) 웹 서버

```bash
cd "3. Web Dashboard/ecoguard-server"
cp .env.example .env      # 값을 채웁니다
npm install
node server.js            # http://localhost:3000
```

| 환경 변수 | 설명 |
| --- | --- |
| `ECOGUARD_SESSION_SECRET` | 세션 서명 키 (필수, 없으면 서버가 시작하지 않음) |
| `DB_HOST` `DB_USER` `DB_PASSWORD` `DB_NAME` | MySQL 접속 정보 |
| `ECOGUARD_DEVICE_TOKEN` | 센서 수집 스크립트 인증 토큰 |
| `ECOGUARD_PI_IP` | IR 제어 서버가 실행 중인 라즈베리파이 주소 |
| `ECOGUARD_IR_TOKEN` | 서버 ↔ IR 제어 서버 공유 토큰 |
| `KMA_SERVICE_KEY` | 기상청 초단기실황 API 서비스 키 |

### 3) 대시보드

```bash
cd "3. Web Dashboard/ecoguard-server/ecoguard-client"
npm install
npm run dev               # http://localhost:5173 (/api → 3000 프록시)
```

### 4) 라즈베리파이

```bash
sudo apt install -y pigpio python3-pip
sudo pigpiod              # IR 송신(pigpio)에 필요
pip install -r "1. Python/requirements.txt"

export ECOGUARD_SERVER_BASE="http://<서버 PC IP>:3000"
export ECOGUARD_DEVICE_TOKEN="<서버와 동일한 토큰>"

python3 "1. Python/send_dht22.py"
python3 "1. Python/send_pir.py"
python3 "1. Python/send_mpu6050.py"
python3 "1. Python/send_camera.py"      # ultralytics 가 yolo11n.pt 를 자동 내려받습니다
```

IR 제어 서버는 IR 송신 스크립트가 있는 폴더에서 실행합니다. 기본값은 `~/Desktop` 이고, 다른 폴더에 두었다면 `ECOGUARD_IR_SCRIPT_DIR` 로 알려 주면 됩니다. 폴더를 찾지 못하면 시작할 때 경고를 한 줄 출력하고 서버는 그대로 뜹니다.

```bash
export ECOGUARD_IR_TOKEN="<서버와 동일한 토큰>"
export ECOGUARD_IR_SCRIPT_DIR="$HOME/Desktop"   # 선택: IR 송신 스크립트 폴더
python3 "1. Python/ir_control_server.py"   # :5000
```

## API

| 메서드 | 경로 | 인증 | 설명 |
| --- | --- | --- | --- |
| POST | `/api/login` | - | 로그인 (15분 5회 실패 제한) |
| GET | `/api/auth/me` | 세션 | 로그인 상태 확인 |
| POST | `/api/logout` | 세션 + Origin | 로그아웃 |
| GET | `/api/rooms` | 세션 | 강의실 목록 |
| POST | `/api/devices/readings/test` | 디바이스 토큰 | DHT22 온습도 수신 |
| POST | `/api/pir/readings/test` | 디바이스 토큰 | PIR 움직임 수신 |
| POST | `/api/mpu6050/readings/test` | 디바이스 토큰 | MPU6050 진동 수신 |
| POST | `/api/camera/readings/test` | 디바이스 토큰 | YOLO 인원수 수신 |
| GET | `/api/sensors/latest` | 세션 | 최신 온습도 |
| GET | `/api/pir/latest` · `/api/pir/status` | 세션 | PIR 최신값·수신 상태 |
| GET | `/api/pir/inactivity` | 세션/내부 | 10분 무감지 조회 |
| GET | `/api/pir/continuity` | 세션/내부 | 10분 연속 수집 검증 |
| GET | `/api/pir/verified-inactivity` | 세션/내부 | 무감지 + 연속성 통합 판단 |
| GET | `/api/occupancy/status` | 세션/내부 | PIR + YOLO 재실 판단 |
| GET | `/api/mpu6050/status` · `/api/mpu6050/operation` | 세션/내부 | 진동 수신 상태 · 가동 판단 |
| GET | `/api/energy-leak/status` | 세션/내부 | 에너지 누출 종합 판단 |
| GET | `/api/temperature/warning` | 세션 | 과냉방·과난방 판단 |
| POST | `/api/ir/command` | 세션 + Origin + 루프백 | IR 명령 (POWER_OFF / TEMP_UP / TEMP_DOWN) |
| GET | `/api/occupancy/logs` · `/api/logs` | 세션 | 재실 기록 · 이벤트 로그 |
| GET | `/api/schedules/next` | 세션/내부 | 다음 수업 조회 |
| GET | `/api/savings/stats` · `/api/savings/preview` | 세션 | 절감 통계 · 예상 절감 미리보기 |
| GET | `/api/energy-events/active` | 세션 | 진행 중인 누출 알림 |
| PATCH | `/api/energy-events/:eventId/acknowledge` | 세션 + Origin | 알림 확인 처리 |
| GET | `/api/weather/outdoor-temperature` | 세션/내부 | 기상청 실외 기온 (10분 캐시) |

**내부 인증**은 서버가 시작할 때 `crypto.randomBytes(32)` 로 만드는 토큰을 `X-EcoGuard-Internal-Token` 헤더로 주고받습니다. 서버가 자기 자신의 API 를 호출해 판단을 조합할 때만 쓰입니다.

## 데이터베이스

27개 테이블로 구성됩니다.

* **기준 정보** — `building` `floor` `room` `device` `sensor` `hvac_unit` `class_schedule` `electricity_tariff`
* **측정** — `sensor_reading` `state_reading` `device_state_history`
* **판단·제어** — `detection_policy` `room_policy` `energy_event` `control_batch` `control_command` `control_attempt` `ir_profile` `ir_command_log` `saving_estimate`
* **계정·세션** — `users` `app_user` `login_session` `user_session`
* **기타** — `notification` `weather_location` `weather_observation`

`saving_estimate` 는 저장 시점의 소비전력·단가·가동 시간을 남기고, 절감 kWh·금액은 MySQL generated column 으로 계산합니다.

## 보안 처리

* 비밀번호는 **argon2id** 해시로 저장하고 `argon2.verify` 로만 검증합니다.
* 로그인은 15분 내 5회 실패 시 차단하며, 성공한 요청은 실패 횟수에서 제외합니다.
* 세션은 MySQL(`user_session`)에 저장하고 30분 슬라이딩 만료, 만료 세션은 10분마다 정리합니다.
* 디바이스 토큰과 IR 토큰은 `crypto.timingSafeEqual` 로 비교합니다.
* IR 제어는 세션 + 허용 Origin + 루프백 주소를 모두 확인하고, 전원 차단에는 5분 쿨다운을 둡니다.
* 모든 비밀값은 `.env` 로 분리되어 있고, 저장소에는 `.env.example` 만 포함됩니다.

## 현재 범위와 한계

정직하게 남겨 둡니다.

* **강의실 1곳(B410) 기준**으로 동작합니다. `device_code = 'ECO-B410-01'`, `room_id = 1`, `hvac_id = 1` 이 코드에 고정되어 있고, 다중 강의실은 지원하지 않습니다.
* IR은 **신호 송신까지만 확인**합니다. 에어컨이 실제로 꺼졌는지는 확인하지 못하며, 로그에도 "에어컨 동작 미확인"으로 남깁니다.
* 과냉방·과난방 판단은 냉방/난방 운전 모드를 구분하지 않고 온도차 기준으로만 추정합니다.
* 배포용 구성이 아닙니다. 개발 환경 기준이라 CORS 는 `localhost:5173`, 세션 쿠키는 `secure: false` 입니다.
* 카메라는 인원수만 전송하지만, 교실을 촬영한다는 점에서 실제 운영에는 촬영 안내가 필요합니다.

## 라이선스

[MIT License](LICENSE) © 2026 윤수인 (Chorong0130)
