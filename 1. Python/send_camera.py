import os
import time
import json
import subprocess
import urllib.request
import urllib.error
from pathlib import Path
from ultralytics import YOLO

SERVER_BASE = os.environ.get("ECOGUARD_SERVER_BASE", "").rstrip("/")

if not SERVER_BASE:
    raise SystemExit(
        "ECOGUARD_SERVER_BASE 환경변수를 설정해 주세요. "
        "(예: http://192.168.0.10:3000)"
    )

SERVER_URL = f"{SERVER_BASE}/api/camera/readings/test"
DEVICE_TOKEN = os.environ["ECOGUARD_DEVICE_TOKEN"]

# 촬영 이미지 임시 저장 경로
IMAGE_PATH = os.environ.get(
    "ECOGUARD_CAMERA_IMAGE",
    str(Path.home() / "ecoguard_camera_latest.jpg")
)

model = YOLO("yolo11n.pt")

print("EcoGuard 카메라 사람 감지 자동 전송 시작")

try:
    while True:
        try:
            # CSI 카메라 사진 촬영
            subprocess.run(
                [
                    "rpicam-still",
                    "-n",
                    "-t", "1000",
                    "--width", "640",
                    "--height", "480",
                    "-o", IMAGE_PATH
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=15
            )

            # YOLO 사람 감지
            results = model.predict(
                source=IMAGE_PATH,
                classes=[0],
                conf=0.4,
                imgsz=320,
                device="cpu",
                verbose=False
            )

            boxes = results[0].boxes
            person_count = len(boxes)

            # 감지된 사람들의 최저 신뢰도
            confidence = (
                round(float(boxes.conf.min()), 4)
                if person_count > 0
                else None
            )

            data = {
                "deviceCode": "ECO-B410-01",
                "sensorCode": "CAMERA-1",
                "personCount": person_count,
                "confidence": confidence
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
                request, timeout=10
            ) as response:
                result = json.loads(
                    response.read().decode("utf-8")
                )

            if result.get("success"):
                print(
                    f"감지 인원: {person_count}명 → "
                    f"MySQL 저장 성공 "
                    f"(readingId: {result.get('readingId')})"
                )
            else:
                print("MySQL 저장 실패:", result)

        except subprocess.CalledProcessError:
            print("카메라 촬영 실패")
        except subprocess.TimeoutExpired:
            print("카메라 촬영 시간 초과")
        except urllib.error.HTTPError as error:
            print("서버 응답 오류:", error.code)
            print(error.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError) as error:
            print("서버 연결 오류:", error)
        except Exception as error:
            print("카메라/YOLO 처리 오류:", error)

        time.sleep(10)

except KeyboardInterrupt:
    print("카메라 자동 전송 종료")
