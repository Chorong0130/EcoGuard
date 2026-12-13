import os
import sys
import json
import subprocess
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 5000

IR_TOKEN = os.environ.get("ECOGUARD_IR_TOKEN", "")

SCRIPT_DIR = Path(
    os.environ.get("ECOGUARD_IR_SCRIPT_DIR") or str(Path.home() / "Desktop")
).expanduser()

if not SCRIPT_DIR.is_dir():
    print(
        f"[경고] IR 스크립트 디렉터리가 존재하지 않습니다: {SCRIPT_DIR}. "
        "ECOGUARD_IR_SCRIPT_DIR 환경변수로 변경할 수 있습니다.",
        flush=True
    )

COMMANDS = {
    "POWER_OFF": "send_ir_powerOFF.py",
    "TEMP_UP": "send_ir_tempUP.py",
    "TEMP_DOWN": "send_ir_tempDOWN.py"
}


class IRHandler(BaseHTTPRequestHandler):

    def do_POST(self):

        if self.path != "/ir/command":
            self.send_json(404, {
                "success": False,
                "message": "잘못된 주소"
            })
            return

        if not IR_TOKEN or self.headers.get("X-IR-Token") != IR_TOKEN:
            self.send_json(403, {
                "success": False,
                "message": "인증 실패"
            })
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))

            if length <= 0 or length > 4096:
                raise ValueError("잘못된 요청 크기")

            data = json.loads(
                self.rfile.read(length).decode("utf-8")
            )

            command = data.get("command")

            if command not in COMMANDS:
                self.send_json(400, {
                    "success": False,
                    "message": "지원하지 않는 명령"
                })
                return

            script = SCRIPT_DIR / COMMANDS[command]

            if not script.is_file():
                self.send_json(404, {
                    "success": False,
                    "message": "IR Python 파일 없음"
                })
                return

            result = subprocess.run(
                [sys.executable, str(script)],
                capture_output=True,
                text=True,
                timeout=15
            )

            if result.returncode != 0 or "전송 완료!" not in result.stdout:
                self.send_json(500, {
                    "success": False,
                    "result": "IR_FAILED",
                    "message": "IR 송신 프로그램 실행 실패"
                })
                return

            self.send_json(200, {
                "success": True,
                "command": command,
                "result": "IR_SENT",
                "message": "IR 신호 송신 완료 (에어컨 동작 미확인)"
            })

        except Exception as error:
            print("IR 명령 처리 오류:", error)
            self.send_json(500, {
                "success": False,
                "message": "IR 명령 처리 오류"
            })

    def send_json(self, status, data):
        body = json.dumps(data).encode("utf-8")

        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":

    if not IR_TOKEN:
        print("ECOGUARD_IR_TOKEN 환경변수를 설정해 주세요.")
        sys.exit(1)

    server = ThreadingHTTPServer(("0.0.0.0", PORT), IRHandler)

    print(f"EcoGuard IR 서버 실행: 포트 {PORT}")
    print("IR 명령 수신 대기 중...")

    server.serve_forever()
