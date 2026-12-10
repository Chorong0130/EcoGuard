import os
import time
import json
import urllib.request
import urllib.error
import board
import adafruit_dht

SERVER_BASE = os.environ.get("ECOGUARD_SERVER_BASE", "").rstrip("/")

if not SERVER_BASE:
    raise SystemExit(
        "ECOGUARD_SERVER_BASE 환경변수를 설정해 주세요. "
        "(예: http://192.168.0.10:3000)"
    )

SERVER_URL = f"{SERVER_BASE}/api/devices/readings/test"
DEVICE_TOKEN = os.environ["ECOGUARD_DEVICE_TOKEN"]

# 실내 온습도 센서
# GPIO4 = Pin 7
dht_room = adafruit_dht.DHT22(
    board.D4,
    use_pulseio=False
)

# 송풍구 온습도 센서
# GPIO24 = Pin 18
dht_vent = adafruit_dht.DHT22(
    board.D24,
    use_pulseio=False
)

def send_sensor(sensor, sensor_code, sensor_name):
    try:
        temperature = sensor.temperature
        humidity = sensor.humidity

        if temperature is None or humidity is None:
            raise RuntimeError("측정값이 비어 있습니다.")

        print(
            f"{sensor_name}: "
            f"온도 {temperature:.1f}℃ / "
            f"습도 {humidity:.1f}%"
        )

        data = {
            "deviceCode": "ECO-B410-01",
            "sensorType": "DHT22",
            "sensorCode": sensor_code,
            "temperature": round(temperature, 1),
            "humidity": round(humidity, 1)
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

        with urllib.request.urlopen(
            request,
            timeout=5
        ) as response:
            result = json.loads(
                response.read().decode("utf-8")
            )

        if result.get("success"):
            print(
                f"{sensor_name} MySQL 저장 성공! "
                f"readingId: {result.get('readingId')}"
            )
        else:
            print(f"{sensor_name} 저장 실패:", result)

    except RuntimeError as error:
        print(f"{sensor_name} 측정 오류:", error)

    except (urllib.error.URLError, TimeoutError) as error:
        print(f"{sensor_name} 서버 연결 오류:", error)


print("EcoGuard 실내 + 송풍구 온습도 수집 시작")

try:
    while True:
        # 실내 DHT22
        send_sensor(
            dht_room,
            "DHT22-ROOM",
            "실내 온습도"
        )

        # 송풍구 DHT22
        send_sensor(
            dht_vent,
            "DHT22-VENT",
            "송풍구 온습도"
        )

        time.sleep(10)

except KeyboardInterrupt:
    print("온습도 센서 수집 종료")

finally:
    dht_room.exit()
    dht_vent.exit()
