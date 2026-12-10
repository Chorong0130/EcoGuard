import os
import time
import math
import json
import urllib.request
import urllib.error
from smbus2 import SMBus

SERVER_BASE = os.environ.get("ECOGUARD_SERVER_BASE", "").rstrip("/")

if not SERVER_BASE:
    raise SystemExit(
        "ECOGUARD_SERVER_BASE 환경변수를 설정해 주세요. "
        "(예: http://192.168.0.10:3000)"
    )

SERVER_URL = f"{SERVER_BASE}/api/mpu6050/readings/test"
DEVICE_TOKEN = os.environ["ECOGUARD_DEVICE_TOKEN"]
ADDRESS = 0x68


def read_axis(bus, register):
    data = bus.read_i2c_block_data(ADDRESS, register, 2)
    value = (data[0] << 8) | data[1]

    if value >= 32768:
        value -= 65536

    return value


def read_mpu6050(bus):
    # 가속도: m/s^2
    ax = read_axis(bus, 0x3B) / 16384 * 9.80665
    ay = read_axis(bus, 0x3D) / 16384 * 9.80665
    az = read_axis(bus, 0x3F) / 16384 * 9.80665

    # 자이로: rad/s
    gx = read_axis(bus, 0x43) / 131 * math.pi / 180
    gy = read_axis(bus, 0x45) / 131 * math.pi / 180
    gz = read_axis(bus, 0x47) / 131 * math.pi / 180

    return {
        "deviceCode": "ECO-B410-01",
        "sensorCode": "MPU6050-1",
        "accelX": round(ax, 4),
        "accelY": round(ay, 4),
        "accelZ": round(az, 4),
        "gyroX": round(gx, 5),
        "gyroY": round(gy, 5),
        "gyroZ": round(gz, 5)
    }


# 진동 RMS 계산
def measure_vibration(bus):
    samples = []

    for _ in range(20):
        ax = read_axis(bus, 0x3B) / 16384 * 9.80665
        ay = read_axis(bus, 0x3D) / 16384 * 9.80665
        az = read_axis(bus, 0x3F) / 16384 * 9.80665

        samples.append((ax, ay, az))
        time.sleep(0.05)

    avg_x = sum(s[0] for s in samples) / len(samples)
    avg_y = sum(s[1] for s in samples) / len(samples)
    avg_z = sum(s[2] for s in samples) / len(samples)

    vibration_rms = math.sqrt(
        sum(
            (x - avg_x) ** 2
            + (y - avg_y) ** 2
            + (z - avg_z) ** 2
            for x, y, z in samples
        ) / len(samples)
    )

    return round(vibration_rms, 4)


print("EcoGuard MPU6050 자동 전송 시작")

try:
    with SMBus(1) as bus:
        # 절전 모드 해제 및 측정 범위 설정
        bus.write_byte_data(ADDRESS, 0x6B, 0x00)
        time.sleep(0.5)
        bus.write_byte_data(ADDRESS, 0x1C, 0x00)
        bus.write_byte_data(ADDRESS, 0x1B, 0x00)

        while True:
            try:
                data = read_mpu6050(bus)

                data["vibrationRms"] = measure_vibration(bus)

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
                    request, timeout=5
                ) as response:
                    result = json.loads(
                        response.read().decode("utf-8")
                    )

                if result.get("success"):
                    print(
                        "MPU6050 -> MySQL 저장 성공 "
                        f"(readingId: {result.get('readingId')}, "
                        f"vibrationRms: {data['vibrationRms']})"
                    )
                else:
                    print("MPU6050 저장 실패:", result)

            except urllib.error.HTTPError as error:
                print(
                    "서버 응답 오류:",
                    error.code,
                    error.read().decode("utf-8")
                )
            except (urllib.error.URLError, TimeoutError) as error:
                print("서버 연결 오류:", error)
            except OSError as error:
                print("센서 통신 오류:", error)

            time.sleep(10)

except KeyboardInterrupt:
    print("MPU6050 자동 전송 종료")
