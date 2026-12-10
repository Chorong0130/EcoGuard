import time
import pigpio

# 아두이노 rawData (온도 내리기)
raw_data = [
    8950, 4350, 650, 500, 650, 1600, 600, 1600, 650, 450, 650, 500, 600, 500, 650, 500,
    600, 1600, 650, 450, 650, 1600, 600, 1600, 650, 450, 650, 1600, 650, 450, 650, 1600,
    650, 450, 650, 1600, 600, 1600, 650, 1600, 600, 500, 650, 1600, 600, 500, 600, 500,
    650, 1600, 600, 500, 650, 450, 650, 450, 650, 1600, 650, 450, 650, 1600, 650, 1600,
    600, 500, 600
]

GPIO_PIN = 18

pi = pigpio.pi()

if not pi.connected:
    print("pigpiod 데몬 연결 실패")
    exit()

pi.set_mode(GPIO_PIN, pigpio.OUTPUT)
pi.write(GPIO_PIN, 0)

pulses = []

for i, duration in enumerate(raw_data):
    if i % 2 == 0:  # Mark (38kHz 캐리어 신호)
        # 38kHz 주기 = 26us (ON 9us, OFF 17us)
        cycles = int(duration / 26)
        for _ in range(cycles):
            pulses.append(pigpio.pulse(1 << GPIO_PIN, 0, 9))
            pulses.append(pigpio.pulse(0, 1 << GPIO_PIN, 17))
    else:           # Space (무신호 대기)
        pulses.append(pigpio.pulse(0, 1 << GPIO_PIN, duration))

# 이전 파형 메모리 정리
pi.wave_clear()

# 파형 등록 및 전송
pi.wave_add_generic(pulses)
wid = pi.wave_create()

if wid >= 0:
    print("IR 신호 전송 중...")
    pi.wave_send_once(wid)
    while pi.wave_tx_busy():
        time.sleep(0.01)
    pi.wave_delete(wid)
    print("전송 완료")
else:
    print("파형 생성 실패")

pi.write(GPIO_PIN, 0)
pi.stop()
