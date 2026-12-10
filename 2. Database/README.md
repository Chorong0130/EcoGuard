# 2. Database — MySQL 스키마와 샘플 데이터

`Dump20261112.sql` 은 2026-11-12 에 `mysqldump` 로 뜬 `ecoguard` 데이터베이스 덤프입니다.
스키마(27개 테이블)와 실제 측정 데이터가 함께 들어 있습니다.

## 포함 내용

| 구분 | 테이블 |
| --- | --- |
| 기준 정보 | `building` `floor` `room` `device` `sensor` `hvac_unit` `class_schedule` `electricity_tariff` |
| 계정 / 세션 | `users` `app_user` `login_session` `user_session` |
| 측정 데이터 | `sensor_reading` `state_reading` `device_state_history` |
| 판단 / 제어 | `detection_policy` `room_policy` `energy_event` `control_batch` `control_command` `control_attempt` `ir_profile` `ir_command_log` |
| 통계 / 알림 | `saving_estimate` `notification` |
| 날씨 | `weather_location` `weather_observation` |

## 가져오기

```bash
mysql -u root -p -e "CREATE DATABASE ecoguard CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
mysql -u root -p ecoguard < "Dump20261112.sql"
```

## 이 저장소에 올리면서 지운 값

공개 저장소이므로 인증 정보는 덤프에서 제거했습니다. 스키마와 나머지 데이터는 그대로입니다.

* `app_user.password_hash` → `<REDACTED_BCRYPT_HASH>`
* `users.password` → `<REDACTED_ARGON2ID_HASH>`
* `user_session` 의 세션 행 삭제 (유효한 세션 ID 가 들어 있었습니다)

로그인은 `users` 테이블의 argon2id 해시를 검증하므로, 덤프를 가져온 뒤에는
아래처럼 새 관리자 해시를 만들어 넣어야 대시보드에 로그인할 수 있습니다.

```bash
cd "3. Web Dashboard/ecoguard-server"
node -e "require('argon2').hash('사용할비밀번호').then(h => console.log(h))"
```

```sql
INSERT INTO users (username, password, name)
VALUES ('admin', '<위에서 출력된 argon2id 해시>', '관리자');
```
