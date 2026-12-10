import os
import time
import json
import urllib.request
import urllib.error
from gpiozero import MotionSensor

SERVER_BASE = os.environ.get("ECOGUARD_SERVER_BASE", "").rstrip("/")

if not SERVER_BASE:
    raise SystemExit(
        "ECOGUARD_SERVER_BASE 환경변수를 설정해 주세요. "
        "(예: http://192.168.0.10:3000)"
    )

SERVER_URL = f"{SERVER_BASE}/api/pir/readings/test"
DEVICE_TOKEN = os.environ["ECOGUARD_DEVICE_TOKEN"]

# PIR 센서 4개
pir_sensors = {
    "PIR-1": MotionSensor(17),  # PIN 11
    "PIR-2": MotionSensor(27),  # PIN 13
    "PIR-3": MotionSensor(22),  # PIN 15
    "PIR-4": MotionSensor(23)   # PIN 16
}

print("EcoGuard PIR 센서 자동 전송 시작")
print("센서 안정화를 위해 60초 기다립니다.")

try:
    time.sleep(60)

    while True:
        for sensor_code, sensor in pir_sensors.items():

            motion_detected = bool(sensor.motion_detected)

            data = {
                "deviceCode": "ECO-B410-01",
                "sensorCode": sensor_code,
                "motionDetected": motion_detected
            }

            request = urllib.request.Request(
                SERVER_URL,
                data=json.dumps(data).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "X-Device-Token": DEVICE_TOKEN
                },
                method="POST"
            )

            try:
                with urllib.request.urlopen(request, timeout=5) as response:
                    result = json.loads(response.read().decode("utf-8"))

                if result.get("success"):
                    status = "움직임 감지" if motion_detected else "움직임 없음"
                    print(f"{sensor_code}: {status} -> MySQL 저장 성공")
                else:
                    print(f"{sensor_code}: 서버 저장 실패")

            except (urllib.error.URLError, TimeoutError) as error:
                print(f"{sensor_code}: 서버 연결 오류 - {error}")

        # 10초마다 PIR 센서 4개 전송
        time.sleep(10)

except KeyboardInterrupt:
    print("PIR 자동 전송 종료")

finally:
    for sensor in pir_sensors.values():
        sensor.close()
