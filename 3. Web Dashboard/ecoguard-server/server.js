require('dotenv').config();
const session = require('express-session');
const crypto = require('crypto');
const express = require('express');
const mysql = require('mysql2');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');

const app = express();
const port = 3000;
const argon2 = require('argon2');

app.use(express.json());
app.use(cors({
  origin: 'http://localhost:5173',
  credentials: true
}));

/* EcoGuard 로그인 세션 설정 */

if (!process.env.ECOGUARD_SESSION_SECRET) {
  throw new Error('ECOGUARD_SESSION_SECRET 환경변수가 필요합니다.');
}

const db = mysql.createConnection({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  timezone: 'Z'
});


db.connect((err) => {
  if (err) {
    console.error('MySQL 연결 실패:', err);
    return;
  }
  console.log('MySQL 데이터베이스 연결 성공!');
});

/* MySQL 로그인 세션 저장소 */

class MySQLSessionStore extends session.Store {
  constructor() {
    super();
  }

  get(sid, callback) {
    db.query(
      `SELECT session_data
       FROM user_session
       WHERE session_id = ?
         AND expires_at > ?`,
      [sid, Date.now()],
      (err, rows) => {
        if (err) return callback(err);

        if (rows.length === 0) {
          return callback(null, null);
        }

        try {
          callback(null, JSON.parse(rows[0].session_data));
        } catch (error) {
          callback(error);
        }
      }
    );
  }

  set(sid, sessionData, callback) {
    const expiresAt = sessionData.cookie?.expires
      ? new Date(sessionData.cookie.expires).getTime()
      : Date.now() + 30 * 60 * 1000;

    const data = JSON.stringify(sessionData);

    db.query(
      `INSERT INTO user_session
       (session_id, expires_at, session_data)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
         expires_at = VALUES(expires_at),
         session_data = VALUES(session_data)`,
      [sid, expiresAt, data],
      (err) => callback?.(err)
    );
  }

  destroy(sid, callback) {
    db.query(
      'DELETE FROM user_session WHERE session_id = ?',
      [sid],
      (err) => callback?.(err)
    );
  }

  touch(sid, sessionData, callback) {
    const expiresAt = sessionData.cookie?.expires
      ? new Date(sessionData.cookie.expires).getTime()
      : Date.now() + 30 * 60 * 1000;

    db.query(
      `UPDATE user_session
       SET expires_at = ?
       WHERE session_id = ?`,
      [expiresAt, sid],
      (err) => callback?.(err)
    );
  }
}

const mysqlSessionStore = new MySQLSessionStore();

// 만료된 세션을 10분마다 삭제
const sessionCleanupTimer = setInterval(() => {
  db.query(
    'DELETE FROM user_session WHERE expires_at <= ?',
    [Date.now()],
    (err) => {
      if (err) {
        console.error('만료 세션 삭제 오류:', err.message);
      }
    }
  );
}, 10 * 60 * 1000);

sessionCleanupTimer.unref();

app.use(session({
  store: mysqlSessionStore,
  name: 'ecoguard.sid',
  secret: process.env.ECOGUARD_SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: false,
    sameSite: 'lax',
    maxAge: 30 * 60 * 1000
  }
}));

/* 로그인 실패 횟수 제한, 15분 동안 실패 5회 초과 시 차단 */

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,

  // 정상 로그인은 실패 횟수에 포함하지 않음
  skipSuccessfulRequests: true,

  // HTTP 401(로그인 실패)만 실패 횟수로 계산
  requestWasSuccessful: (req, res) => res.statusCode !== 401,

  standardHeaders: 'draft-8',
  legacyHeaders: false,

  message: {
    success: false,
    message: '로그인 시도 횟수를 초과했습니다. 15분 후 다시 시도해주세요.'
  }
});


// 로그인 API
app.post('/api/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body || {};

  if (
    typeof username !== 'string' ||
    typeof password !== 'string' ||
    !username ||
    !password
  ) {
    return res.status(400).json({
      success: false,
      message: '아이디와 비밀번호를 입력해주세요.'
    });
  }

  const query = `
    SELECT user_id, username, password, name
    FROM users
    WHERE username = ?
    LIMIT 1
  `;

  try {
    const users = await new Promise((resolve, reject) => {
      db.query(query, [username], (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });

    const user = users[0];

    if (!user) {
      return res.status(401).json({
        success: false,
        message: '아이디 또는 비밀번호가 일치하지 않습니다.'
      });
    }

    const storedPassword = user.password;

    const passwordMatches =
      typeof storedPassword === 'string' &&
      storedPassword.startsWith('$argon2id$') &&
      await argon2.verify(storedPassword, password);

    if (!passwordMatches) {
      return res.status(401).json({
        success: false,
        message: '아이디 또는 비밀번호가 일치하지 않습니다.'
      });
    }

    
    return req.session.regenerate((sessionError) => {
      if (sessionError) {
        console.error('세션 생성 오류:', sessionError.message);

        return res.status(500).json({
          success: false,
          message: '로그인 세션 생성에 실패했습니다.'
        });
      }

      req.session.user = {
        user_id: user.user_id,
        username: user.username,
        name: user.name
      };

      req.session.save((saveError) => {
        if (saveError) {
          console.error('세션 저장 오류:', saveError.message);

          return res.status(500).json({
            success: false,
            message: '로그인 세션 저장에 실패했습니다.'
          });
        }

        return res.json({
          success: true,
          message: '로그인 성공!',
          user: req.session.user
        });
      });
    });


  } catch (error) {
    console.error('로그인 처리 오류:', error.message);

    return res.status(500).json({
      success: false,
      message: '로그인 처리 중 오류가 발생했습니다.'
    });
  }
});


/* 현재 로그인 상태 확인 API */

app.get('/api/auth/me', (req, res) => {
  if (!req.session?.user) {
    return res.status(401).json({
      success: false,
      authenticated: false,
      message: '로그인이 필요합니다.'
    });
  }

  return res.json({
    success: true,
    authenticated: true,
    user: req.session.user
  });
});


/* 로그아웃 API */

app.post('/api/logout', requireLogin, requireTrustedOrigin, (req, res) => {
  req.session.destroy((error) => {
    if (error) {
      console.error('로그아웃 오류:', error.message);

      return res.status(500).json({
        success: false,
        message: '로그아웃 처리에 실패했습니다.'
      });
    }

    res.clearCookie('ecoguard.sid', {
      path: '/',
      httpOnly: true,
      secure: false,
      sameSite: 'lax'
    });

    return res.json({
      success: true,
      message: '로그아웃되었습니다.'
    });
  });
});


/* 로그인 인증 검사 미들웨어 */

function requireLogin(req, res, next) {
  if (!req.session?.user) {
    return res.status(401).json({
      success: false,
      message: '로그인이 필요합니다.'
    });
  }

  next();
}

function requireDeviceToken(req, res, next) {
  const expectedToken = process.env.ECOGUARD_DEVICE_TOKEN;
  const receivedToken = req.get('X-Device-Token');

  if (!expectedToken) {
    return res.status(503).json({
      success: false,
      message: '장치 인증 설정 오류'
    });
  }

  const crypto = require('crypto');
  const expected = Buffer.from(expectedToken, 'utf8');
  const received = Buffer.from(receivedToken || '', 'utf8');

  if (
    expected.length !== received.length ||
    !crypto.timingSafeEqual(expected, received)
  ) {
    return res.status(403).json({
      success: false,
      message: '장치 인증 실패'
    });
  }

  next();
}


// 서버가 실행될 때 내부 통신용 비밀 토큰 생성
const INTERNAL_API_TOKEN = crypto.randomBytes(32).toString('hex');

function requireLoginOrInternal(req, res, next) {
  // 로그인한 사용자는 접근 허용
  if (req.session?.user) {
    return next();
  }

  // 서버 내부에서 보낸 요청인지 확인
  const remoteAddress = req.socket.remoteAddress;
  const isLocal = [
    '127.0.0.1',
    '::1',
    '::ffff:127.0.0.1'
  ].includes(remoteAddress);

  const receivedToken = req.get('X-EcoGuard-Internal-Token') || '';

  const expected = Buffer.from(INTERNAL_API_TOKEN);
  const received = Buffer.from(receivedToken);

  if (
    isLocal &&
    expected.length === received.length &&
    crypto.timingSafeEqual(expected, received)
  ) {
    return next();
  }

  return res.status(401).json({
    success: false,
    message: '인증이 필요합니다.'
  });
}

/* 상태 변경 API의 요청 출처 검사 */

function requireTrustedOrigin(req, res, next) {
  const allowedOrigin = 'http://localhost:5173';
  const origin = req.get('Origin');

  // 기존 React 웹 대시보드의 요청은 그대로 허용
  // Origin이 없는 Android 네이티브 요청도 허용
  if (origin && origin !== allowedOrigin) {
    return res.status(403).json({
      success: false,
      message: '허용되지 않은 요청 출처입니다.'
    });
  }

  next();
}

// 강의실 목록 조회 API
app.get('/api/rooms', requireLogin, (req, res) => {
  const query = 'SELECT * FROM room';
  db.query(query, (err, results) => {
    if (err) {
      console.error('쿼리 실행 에러:', err);
      res.status(500).json({ error: '데이터베이스 조회 실패' });
      return;
    }
    res.json(results);
  });
});

/* 온습도 센서 데이터 저장 API */

app.post('/api/devices/readings/test', requireDeviceToken, (req, res) => {

  const {
    deviceCode,
    sensorType,
    sensorCode,
    temperature,
    humidity
  } = req.body;

  // 전달받은 데이터 확인
  if (
    deviceCode !== 'ECO-B410-01' ||
    sensorType !== 'DHT22' ||
    !['DHT22-ROOM', 'DHT22-VENT'].includes(sensorCode) ||
    typeof temperature !== 'number' ||
    typeof humidity !== 'number' ||
    !Number.isFinite(temperature) ||
    !Number.isFinite(humidity) ||
    humidity < 0 ||
    humidity > 100
  ) {
    return res.status(400).json({
      success: false,
      message: '센서 데이터가 올바르지 않습니다.'
    });
  }

  // DB에서 실내 온습도 센서 ID 찾기
  const findSensorQuery = `
    SELECT s.sensor_id
    FROM sensor s
    JOIN device d ON s.device_id = d.device_id
    WHERE d.device_code = ?
      AND s.sensor_code = ?
      AND s.sensor_kind = 'DHT22'
      AND s.is_active = 1
    LIMIT 1
  `;

  db.query(
    findSensorQuery,
    [deviceCode, sensorCode],
    (err, sensors) => {

      if (err) {
        console.error('센서 조회 오류:', err);

        return res.status(500).json({
          success: false,
          message: '센서 조회 실패'
        });
      }

      if (sensors.length === 0) {
        return res.status(404).json({
          success: false,
          message: '등록된 센서를 찾을 수 없습니다.'
        });
      }

      const sensorId = sensors[0].sensor_id;

      // 센서 측정값 DB 저장
      const insertQuery = `
        INSERT INTO sensor_reading (
          sensor_id,
          sample_key,
          measured_at,
          quality,
          temperature_c,
          humidity_pct
        )
        VALUES (?, ?, UTC_TIMESTAMP(6), 'VALID', ?, ?)
      `;

      const sampleKey = `test-${require('crypto').randomUUID()}`;

      db.query(
        insertQuery,
        [sensorId, sampleKey, temperature, humidity],
        (insertErr, result) => {

          if (insertErr) {
            console.error('센서 데이터 저장 오류:', insertErr);

            return res.status(500).json({
              success: false,
              message: '센서 데이터 저장 실패'
            });
          }

          // 저장 완료 응답
          res.status(201).json({
            success: true,
            message: 'MySQL 센서 데이터 저장 성공',
            readingId: result.insertId,
            sensorId: sensorId,
            temperature: temperature,
            humidity: humidity
          });
        }
      );
    }
  );
});



/* 최신 온습도 데이터 조회 API. 실내 / 송풍구 센서 구분 */

app.get('/api/sensors/latest', requireLogin, (req, res) => {

  // 센서 코드가 없으면 기존처럼 실내 센서 조회
  const sensorCode = req.query.sensorCode || 'DHT22-ROOM';

  // 허용된 센서 코드인지 확인
  if (!['DHT22-ROOM', 'DHT22-VENT'].includes(sensorCode)) {
    return res.status(400).json({
      success: false,
      message: '올바르지 않은 센서 코드입니다.'
    });
  }

  const query = `
    SELECT
      sr.reading_id,
      s.sensor_code,
      sr.temperature_c,
      sr.humidity_pct,
      sr.measured_at
    FROM sensor_reading sr
    JOIN sensor s
      ON sr.sensor_id = s.sensor_id
    JOIN device d
      ON s.device_id = d.device_id
    WHERE d.device_code = ?
      AND s.sensor_code = ?
      AND sr.quality = 'VALID'
    ORDER BY sr.measured_at DESC, sr.reading_id DESC
    LIMIT 1
  `;

  db.query(query, ['ECO-B410-01', sensorCode], (err, results) => {

    if (err) {
      console.error('센서 데이터 조회 오류:', err);

      return res.status(500).json({
        success: false,
        message: '센서 데이터 조회 실패'
      });
    }

    if (results.length === 0) {
      return res.status(404).json({
        success: false,
        message: '저장된 센서 데이터가 없습니다.'
      });
    }

    const sensor = results[0];

    res.json({
      success: true,
      sensorCode: sensor.sensor_code,
      temperature: Number(sensor.temperature_c),
      humidity: Number(sensor.humidity_pct),
      measuredAt: sensor.measured_at
    });

  });

});

/* PIR 움직임 감지 데이터 저장 API */

app.post('/api/pir/readings/test', requireDeviceToken, (req, res) => {

  const { deviceCode, sensorCode, motionDetected } = req.body;

  // 데이터 유효성 검사
  if (
    deviceCode !== 'ECO-B410-01' ||
    !['PIR-1', 'PIR-2', 'PIR-3', 'PIR-4'].includes(sensorCode) ||
    typeof motionDetected !== 'boolean'
  ) {
    return res.status(400).json({
      success: false,
      message: 'PIR 센서 데이터가 올바르지 않습니다.'
    });
  }

  // 등록된 PIR 센서 조회
  const findSensorQuery = `
    SELECT s.sensor_id
    FROM sensor s
    JOIN device d ON s.device_id = d.device_id
    WHERE d.device_code = ?
      AND s.sensor_code = ?
      AND s.sensor_kind = 'PIR'
      AND s.is_active = 1
    LIMIT 1
  `;

  db.query(findSensorQuery, [deviceCode, sensorCode], (err, sensors) => {

    if (err) {
      console.error('PIR 센서 조회 오류:', err);
      return res.status(500).json({
        success: false,
        message: 'PIR 센서 조회 실패'
      });
    }

    if (sensors.length === 0) {
      return res.status(404).json({
        success: false,
        message: '등록된 PIR 센서를 찾을 수 없습니다.'
      });
    }

    const sensorId = sensors[0].sensor_id;
    const sampleKey = `pir-${require('crypto').randomUUID()}`;

    // PIR 움직임 감지 기록 저장
    const insertQuery = `
      INSERT INTO sensor_reading (
        sensor_id,
        sample_key,
        measured_at,
        quality,
        motion_detected
      )
      VALUES (?, ?, UTC_TIMESTAMP(6), 'VALID', ?)
    `;

    db.query(
      insertQuery,
      [sensorId, sampleKey, motionDetected ? 1 : 0],
      (insertErr, result) => {

        if (insertErr) {
          console.error('PIR 데이터 저장 오류:', insertErr);
          return res.status(500).json({
            success: false,
            message: 'PIR 데이터 저장 실패'
          });
        }

        console.log(
          'PIR 데이터 저장 성공:',
          sensorCode,
          motionDetected
        );

        res.status(201).json({
          success: true,
          message: 'PIR 데이터 MySQL 저장 성공',
          readingId: result.insertId,
          sensorCode: sensorCode,
          motionDetected: motionDetected
        });
      }
    );
  });
});

/* MPU6050 가속도·자이로 데이터 MySQL 저장 API */

app.post('/api/mpu6050/readings/test', requireDeviceToken, (req, res) => {

  const {
    deviceCode,
    sensorCode,
    accelX,
    accelY,
    accelZ,
    gyroX,
    gyroY,
    gyroZ,
    vibrationRms
} = req.body;

  // 데이터 유효성 검사
  const values = [
    accelX, accelY, accelZ,
    gyroX, gyroY, gyroZ,
    vibrationRms
  ];

  if (
    deviceCode !== 'ECO-B410-01' ||
    sensorCode !== 'MPU6050-1' ||
    !values.every(value =>
      typeof value === 'number' &&
      Number.isFinite(value)
    )
  ) {
    return res.status(400).json({
      success: false,
      message: 'MPU6050 센서 데이터가 올바르지 않습니다.'
    });
  }

  // 등록된 MPU6050 센서 조회
  const findSensorQuery = `
    SELECT s.sensor_id
    FROM sensor s
    JOIN device d ON s.device_id = d.device_id
    WHERE d.device_code = ?
      AND s.sensor_code = ?
      AND s.sensor_kind = 'MPU6050'
      AND s.is_active = 1
    LIMIT 1
  `;

  db.query(findSensorQuery, [deviceCode, sensorCode], (err, sensors) => {

    if (err) {
      console.error('MPU6050 센서 조회 오류:', err);
      return res.status(500).json({
        success: false,
        message: 'MPU6050 센서 조회 실패'
      });
    }

    if (sensors.length === 0) {
      return res.status(404).json({
        success: false,
        message: '등록된 MPU6050 센서를 찾을 수 없습니다.'
      });
    }

    const sensorId = sensors[0].sensor_id;
    const sampleKey = `mpu-${require('crypto').randomUUID()}`;

    // 가속도, 자이로 측정값 저장
    
    const insertQuery = `
      INSERT INTO sensor_reading (
        sensor_id,
        sample_key,
        measured_at,
        quality,
        accel_x,
        accel_y,
        accel_z,
        gyro_x,
        gyro_y,
        gyro_z,
        vibration_rms
      )
      VALUES (
        ?, ?, UTC_TIMESTAMP(6), 'VALID',
        ?, ?, ?, ?, ?, ?, ?
      )
    `;

    db.query(
      insertQuery,
      [
        sensorId,
        sampleKey,
        accelX,
        accelY,
        accelZ,
        gyroX,
        gyroY,
        gyroZ,
        vibrationRms
      ],
      (insertErr, result) => {

        if (insertErr) {
          console.error('MPU6050 데이터 저장 오류:', insertErr);
          return res.status(500).json({
            success: false,
            message: 'MPU6050 데이터 저장 실패'
          });
        }

        console.log('MPU6050 데이터 저장 성공:', sensorCode);

        return res.status(201).json({
          success: true,
          message: 'MPU6050 데이터 MySQL 저장 성공',
          readingId: result.insertId,
          sensorCode
        });
      }
    );
  });
});

/* YOLO 카메라 인원수 MySQL 저장 API */

app.post('/api/camera/readings/test', requireDeviceToken, (req, res) => {

  const {
    deviceCode,
    sensorCode,
    personCount,
    confidence
  } = req.body;

  // 데이터 유효성 검사
  if (
    deviceCode !== 'ECO-B410-01' ||
    sensorCode !== 'CAMERA-1' ||
    !Number.isInteger(personCount) ||
    personCount < 0 ||
    (
      confidence != null &&
      (
        typeof confidence !== 'number' ||
        !Number.isFinite(confidence) ||
        confidence < 0 ||
        confidence > 1
      )
    )
  ) {
    return res.status(400).json({
      success: false,
      message: '카메라 인원수 데이터가 올바르지 않습니다.'
    });
  }

  // 등록된 카메라 센서 조회
  const findSensorQuery = `
    SELECT s.sensor_id
    FROM sensor s
    JOIN device d ON s.device_id = d.device_id
    WHERE d.device_code = ?
      AND s.sensor_code = ?
      AND s.sensor_kind = 'CAMERA'
      AND s.is_active = 1
    LIMIT 1
  `;

  db.query(findSensorQuery, [deviceCode, sensorCode], (err, sensors) => {

    if (err) {
      console.error('카메라 센서 조회 오류:', err);
      return res.status(500).json({
        success: false,
        message: '카메라 센서 조회 실패'
      });
    }

    if (sensors.length === 0) {
      return res.status(404).json({
        success: false,
        message: '등록된 카메라 센서를 찾을 수 없습니다.'
      });
    }

    const sensorId = sensors[0].sensor_id;
    const sampleKey = `camera-${require('crypto').randomUUID()}`;

    // YOLO 인원수 기록 저장
    const insertQuery = `
      INSERT INTO sensor_reading (
        sensor_id,
        sample_key,
        measured_at,
        quality,
        person_count,
        confidence
      )
      VALUES (?, ?, UTC_TIMESTAMP(6), 'VALID', ?, ?)
    `;

    db.query(
      insertQuery,
      [
        sensorId,
        sampleKey,
        personCount,
        confidence ?? null
      ],
      (insertErr, result) => {

        if (insertErr) {
          console.error('카메라 데이터 저장 오류:', insertErr);
          return res.status(500).json({
            success: false,
            message: '카메라 데이터 저장 실패'
          });
        }

        console.log('YOLO 인원수 저장 성공:', personCount);

        return res.status(201).json({
          success: true,
          message: 'YOLO 인원수 MySQL 저장 성공',
          readingId: result.insertId,
          sensorCode,
          personCount
        });
      }
    );
  });
});

/* PIR 센서 4개 최신 움직임 감지 상태 조회 API */

app.get('/api/pir/latest', requireLogin, (req, res) => {

  const query = `
    SELECT
      s.sensor_code,
      sr.motion_detected,
      sr.measured_at
    FROM sensor s
    JOIN device d
      ON s.device_id = d.device_id
    LEFT JOIN sensor_reading sr
      ON sr.reading_id = (
        SELECT sr2.reading_id
        FROM sensor_reading sr2
        WHERE sr2.sensor_id = s.sensor_id
          AND sr2.quality = 'VALID'
        ORDER BY sr2.measured_at DESC, sr2.reading_id DESC
        LIMIT 1
      )
    WHERE d.device_code = ?
      AND s.sensor_kind = 'PIR'
      AND s.is_active = 1
    ORDER BY s.sensor_code
  `;

  db.query(query, ['ECO-B410-01'], (err, results) => {

    if (err) {
      console.error('PIR 최신 데이터 조회 오류:', err);

      return res.status(500).json({
        success: false,
        message: 'PIR 최신 데이터 조회 실패'
      });
    }

    const sensors = results.map(sensor => ({
      sensorCode: sensor.sensor_code,
      motionDetected: sensor.motion_detected === null
        ? null
        : Boolean(sensor.motion_detected),
      measuredAt: sensor.measured_at
    }));

    res.json({
      success: true,
      sensors: sensors
    });

  });

});

/* PIR 센서 통합 움직임 감지 상태 조회 API */

app.get('/api/pir/status', requireLogin, (req, res) => {

  const query = `
    SELECT
      s.sensor_code,
      sr.motion_detected,
      sr.measured_at
    FROM sensor s
    JOIN device d
      ON s.device_id = d.device_id
    LEFT JOIN sensor_reading sr
      ON sr.reading_id = (
        SELECT sr2.reading_id
        FROM sensor_reading sr2
        WHERE sr2.sensor_id = s.sensor_id
          AND sr2.quality = 'VALID'
        ORDER BY sr2.measured_at DESC, sr2.reading_id DESC
        LIMIT 1
      )
    WHERE d.device_code = ?
      AND s.sensor_kind = 'PIR'
      AND s.is_active = 1
    ORDER BY s.sensor_code
  `;

  db.query(query, ['ECO-B410-01'], (err, results) => {

    if (err) {
      console.error('PIR 통합 상태 조회 오류:', err);

      return res.status(500).json({
        success: false,
        message: 'PIR 통합 상태 조회 실패'
      });
    }

    // 최근 30초 이내의 측정값만 유효하게 판단
    const now = Date.now();
    const MAX_AGE_MS = 30 * 1000;

    const sensors = results.map(sensor => {

      const measuredAt = sensor.measured_at;
      const ageMs = measuredAt
        ? now - new Date(measuredAt).getTime()
        : null;

      const isFresh =
        ageMs !== null &&
        ageMs >= 0 &&
        ageMs <= MAX_AGE_MS;

      return {
        sensorCode: sensor.sensor_code,
        motionDetected: isFresh && sensor.motion_detected !== null
          ? Boolean(sensor.motion_detected)
          : null,
        isFresh
      };
    });

    let status = 'UNKNOWN';

    if (
      sensors.length === 4 &&
      sensors.some(sensor => sensor.motionDetected === true)
    ) {
      status = 'MOTION_DETECTED';
    } else if (
      sensors.length === 4 &&
      sensors.every(sensor => sensor.motionDetected === false)
    ) {
      status = 'NO_MOTION';
    }

    res.json({
      success: true,
      status,
      sensors
    });

  });

});


/* PIR 10분간 움직임 미감지 여부 조회 API */

app.get('/api/pir/inactivity', requireLoginOrInternal, (req, res) => {

  const query = `
    SELECT
      s.sensor_code,
      MAX(
        CASE
          WHEN sr.motion_detected = 1
           AND sr.quality = 'VALID'
          THEN sr.measured_at
          ELSE NULL
        END
      ) AS last_motion_at,
      MAX(
        CASE
          WHEN sr.quality = 'VALID'
          THEN sr.measured_at
          ELSE NULL
        END
      ) AS last_reading_at
    FROM sensor s
    JOIN device d
      ON s.device_id = d.device_id
    LEFT JOIN sensor_reading sr
      ON sr.sensor_id = s.sensor_id
    WHERE d.device_code = ?
      AND s.sensor_kind = 'PIR'
      AND s.is_active = 1
    GROUP BY s.sensor_id, s.sensor_code
    ORDER BY s.sensor_code
  `;

  db.query(query, ['ECO-B410-01'], (err, results) => {

    if (err) {
      console.error('PIR 미감지 조회 오류:', err);
      return res.status(500).json({
        success: false,
        message: 'PIR 미감지 조회 실패'
      });
    }

    const now = Date.now();
    const TEN_MINUTES = 10 * 60 * 1000;
    const FRESH_LIMIT = 30 * 1000;

    // 4개 센서 모두 최근 데이터를 보내고 있는지 확인
    const allFresh = results.length === 4 &&
      results.every(sensor => {
        if (!sensor.last_reading_at) return false;

        const age = now - new Date(sensor.last_reading_at).getTime();
        return age >= 0 && age <= FRESH_LIMIT;
      });

    // 가장 최근에 움직임이 감지된 시간 찾기
    const motionTimes = results
      .filter(sensor => sensor.last_motion_at)
      .map(sensor => new Date(sensor.last_motion_at).getTime());

    const lastMotionTime = motionTimes.length > 0
      ? Math.max(...motionTimes)
      : null;

    let status = 'UNKNOWN';
    let inactivitySeconds = null;

    if (allFresh && lastMotionTime !== null) {
      inactivitySeconds = Math.max(
        0,
        Math.floor((now - lastMotionTime) / 1000)
      );

      status = inactivitySeconds >= 600
        ? 'NO_MOTION_10MIN'
        : 'WITHIN_10MIN';

    } else if (allFresh && lastMotionTime === null) {
      // 감지 기록이 하나도 없으면 10분 미감지 확정 불가
      status = 'UNKNOWN';
    }

    res.json({
      success: true,
      status,
      inactivitySeconds,
      lastMotionAt: lastMotionTime === null
        ? null
        : new Date(lastMotionTime).toISOString()
    });

  });

});

/* PIR 센서 최근 10분 연속 수집 상태 조회 API */

app.get('/api/pir/continuity', requireLoginOrInternal, (req, res) => {

const query = `
  WITH recent_readings AS (
    SELECT
      s.sensor_code,
      sr.measured_at,
      sr.reading_id,
      LAG(sr.measured_at) OVER (
        PARTITION BY s.sensor_id
        ORDER BY sr.measured_at, sr.reading_id
      ) AS previous_at
    FROM sensor_reading sr
    JOIN sensor s ON sr.sensor_id = s.sensor_id
    JOIN device d ON s.device_id = d.device_id
    WHERE d.device_code = ?
      AND s.sensor_kind = 'PIR'
      AND s.is_active = 1
      AND sr.quality = 'VALID'
      AND sr.measured_at >= UTC_TIMESTAMP(6) - INTERVAL 10 MINUTE
  )
  SELECT
    sensor_code,
    COUNT(*) AS reading_count,
    TIMESTAMPDIFF(
      SECOND,
      MIN(measured_at),
      MAX(measured_at)
    ) AS coverage_seconds,
    MAX(
      TIMESTAMPDIFF(
        SECOND,
        previous_at,
        measured_at
      )
    ) AS max_gap_seconds,
    TIMESTAMPDIFF(
      SECOND,
      UTC_TIMESTAMP(6) - INTERVAL 10 MINUTE,
      MIN(measured_at)
    ) AS start_gap_seconds,
    TIMESTAMPDIFF(
      SECOND,
      MAX(measured_at),
      UTC_TIMESTAMP(6)
    ) AS end_gap_seconds
  FROM recent_readings
  GROUP BY sensor_code
  ORDER BY sensor_code
`;

  db.query(query, ['ECO-B410-01'], (err, results) => {

    if (err) {
      console.error('PIR 연속 수집 조회 오류:', err);
      return res.status(500).json({
        success: false,
        message: 'PIR 연속 수집 조회 실패'
      });
    }

    const sensors = results.map(sensor => {
      const readingCount = Number(sensor.reading_count);
      const coverageSeconds = Number(sensor.coverage_seconds);
      const maxGapSeconds = Number(sensor.max_gap_seconds);
      const startGapSeconds = Number(sensor.start_gap_seconds);
      const endGapSeconds = Number(sensor.end_gap_seconds);
      const continuous =
        readingCount >= 50 &&
        coverageSeconds >= 540 &&
        maxGapSeconds <= 30 &&
        startGapSeconds >= 0 &&
        startGapSeconds <= 30 &&
        endGapSeconds >= 0 &&
        endGapSeconds <= 30;

      return {
        sensorCode: sensor.sensor_code,
        readingCount,
        coverageSeconds,
        maxGapSeconds,
        startGapSeconds,
        endGapSeconds,
        collectionStatus: continuous
          ? 'CONTINUOUS'
          : 'INSUFFICIENT'
      };
    });

    res.json({
      success: true,
      sensors
    });
  });

});

/* PIR 10분 미감지 + 연속 수집 통합 판단 API */
app.get('/api/pir/verified-inactivity', requireLoginOrInternal, async (req, res) => {
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const [inactivityResponse, continuityResponse] = await Promise.all([
      fetch(`${baseUrl}/api/pir/inactivity`, {
        headers: {
          'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
        }
      }),
      fetch(`${baseUrl}/api/pir/continuity`, {
        headers: {
          'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
        }
      })
    ]);

    if (!inactivityResponse.ok || !continuityResponse.ok) {
      throw new Error('기존 PIR API 조회 실패');
    }

    const inactivity = await inactivityResponse.json();
    const continuity = await continuityResponse.json();

    if (!inactivity.success || !continuity.success) {
      throw new Error('PIR API에서 실패 응답 반환');
    }

    const allContinuous =
      continuity.sensors.length === 4 &&
      continuity.sensors.every(
        sensor => sensor.collectionStatus === 'CONTINUOUS'
      );

    let status = 'UNKNOWN';

    if (allContinuous) {
      if (inactivity.status === 'NO_MOTION_10MIN') {
        status = 'NO_MOTION_10MIN';
      } else if (inactivity.status === 'WITHIN_10MIN') {
        status = 'WITHIN_10MIN';
      }
    }

    res.json({
      success: true,
      status,
      inactivitySeconds: inactivity.inactivitySeconds,
      collectionContinuous: allContinuous,
      lastMotionAt: inactivity.lastMotionAt
    });

  } catch (error) {
    console.error('PIR 통합 판단 오류:', error);

    res.status(500).json({
      success: false,
      message: 'PIR 통합 판단 실패'
    });
  }
});

let occupancySaveQueue = Promise.resolve();
function queueOccupancySave(result) {
  occupancySaveQueue = occupancySaveQueue
    .catch(error => {
      console.error('이전 재실 기록 작업 실패:', error);
    })
    .then(() => new Promise(resolve => {
      saveOccupancyChange(result, resolve);
    }));
}

/* 재실 상태 변화 MySQL 기록 */
function saveOccupancyChange(result, done) {
  const deviceId = 1;
  const policyId = 1;
  const occupancy =
    result.status === 'OCCUPIED' ? 'OCCUPIED' : 'UNKNOWN';
  const latestQuery = `
    SELECT
      occupancy,
      JSON_UNQUOTE(
        JSON_EXTRACT(evidence, '$.originalStatus')
      ) AS original_status
    FROM device_state_history
    WHERE device_id = ?
    ORDER BY state_id DESC
    LIMIT 1
  `;

  db.query(latestQuery, [deviceId], (err, rows) => {
    if (err) {
      console.error('이전 재실 상태 조회 실패:', err);
      return done();
    }
    const previous = rows[0];
    if (
      previous &&
      previous.occupancy === occupancy &&
      previous.original_status === result.status
    ) {
      return done();
    }
    const sampleKey =
      `occupancy-${require('crypto').randomUUID()}`;

    const evidence = JSON.stringify({
      originalStatus: result.status,
      personCount: result.personCount ?? null,
      cameraFresh: result.cameraFresh ?? null,
      pirStatus: result.pirStatus ?? null,
      collectionContinuous: result.collectionContinuous ?? null,
      reason: result.reason ?? null
    });

    const insertQuery = `
      INSERT INTO device_state_history (
        device_id,
        sample_key,
        evaluated_at,
        occupancy,
        operation,
        operating_mode,
        policy_id,
        algorithm_version,
        evidence
      )
      VALUES (
        ?, ?, UTC_TIMESTAMP(6),
        ?, 'UNKNOWN', 'UNKNOWN',
        ?, 'occupancy-v1', ?
      )
    `;

    db.query(
      insertQuery,
      [deviceId, sampleKey, occupancy, policyId, evidence],
      (insertErr) => {
        if (insertErr) {
          console.error('재실 상태 저장 실패:', insertErr);
          return done();
        }
        console.log('재실 상태 변경 기록:', result.status);
        done();
      }
    );
  });
}

/* PIR + YOLO 통합 재실 판단 API */
app.get('/api/occupancy/status', requireLoginOrInternal, (req, res) => {
  // 가장 최근 YOLO 인원수 조회
  const cameraQuery = `
    SELECT
      sr.person_count,
      sr.measured_at,
      TIMESTAMPDIFF(
        SECOND,
        sr.measured_at,
        UTC_TIMESTAMP(6)
      ) AS age_seconds
    FROM sensor_reading sr
    JOIN sensor s ON sr.sensor_id = s.sensor_id
    WHERE s.sensor_code = 'CAMERA-1'
      AND s.sensor_kind = 'CAMERA'
      AND sr.quality = 'VALID'
    ORDER BY sr.measured_at DESC, sr.reading_id DESC
    LIMIT 1
  `;

  db.query(cameraQuery, (err, rows) => {

    if (err) {
      console.error('재실 판단 카메라 조회 오류:', err);
      return res.status(500).json({
        success: false,
        message: '카메라 데이터 조회 실패'
      });
    }

    const camera = rows[0] || null;

    // 최근 60초 이내 데이터만 사용
    const cameraFresh =
      camera !== null &&
      camera.age_seconds >= 0 &&
      camera.age_seconds <= 60;

    // YOLO에서 사람이 감지되어도 PIR 상태를 함께 조회
    if (cameraFresh && camera.person_count > 0) {
      fetch(`http://127.0.0.1:${port}/api/pir/verified-inactivity`, {
        headers: {
          'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
        }
      })
        .then(response => {
          if (!response.ok) {
            throw new Error('PIR 상태 조회 실패');
          }
          return response.json();
        })
        .then(pir => {
          const result = {
            success: true,
            status: 'OCCUPIED',
            personCount: camera.person_count,
            cameraFresh: true,
            pirStatus: pir.success ? pir.status : 'UNKNOWN',
            collectionContinuous: pir.success
              ? pir.collectionContinuous
              : false,
            reason: 'YOLO에서 사람 감지'
          };

          queueOccupancySave(result);

          return res.json(result);
        })
        .catch(error => {
          console.error('재실 중 PIR 상태 조회 오류:', error);

          // PIR 조회 오류가 있어도 YOLO의 사람 감지 결과는 유지
          const result = {
            success: true,
            status: 'OCCUPIED',
            personCount: camera.person_count,
            cameraFresh: true,
            pirStatus: 'UNKNOWN',
            collectionContinuous: false,
            reason: 'YOLO에서 사람 감지'
          };
          queueOccupancySave(result);
          return res.json(result);
        });

      return;
    }

    // 그 외에는 PIR 10분 미감지 및 연속 수집 검증
    fetch('http://localhost:3000/api/pir/verified-inactivity', {
      headers: {
        'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
      }
    })
      .then(response => {
        if (!response.ok) {
          throw new Error('PIR API 응답 오류');
        }
        return response.json();
      })
      .then(pir => {

        let status = 'UNKNOWN';
        let reason = '재실 여부 판단 불가';

        if (
          cameraFresh &&
          camera.person_count === 0 &&
          pir.success &&
          pir.status === 'NO_MOTION_10MIN' &&
          pir.collectionContinuous === true
        ) {
          status = 'POSSIBLY_EMPTY';
          reason = 'YOLO 0명 및 PIR 10분 미감지 확인';
        }

        const result = {
          success: true,
          status,
          personCount: cameraFresh ? camera.person_count : null,
          cameraFresh,
          pirStatus: pir.status,
          collectionContinuous: pir.collectionContinuous,
          reason
        };

        queueOccupancySave(result);

        return res.json(result);

      })
      .catch(error => {
        console.error('통합 재실 판단 오류:', error);

        return res.status(503).json({
          success: false,
          status: 'UNKNOWN',
          message: 'PIR 데이터 확인 실패'
        });
      });
  });
});

/* MPU6050 최신 수신 상태 조회 API */
app.get('/api/mpu6050/status', requireLogin, (req, res) => {
  const query = `
    SELECT
      sr.measured_at,
      TIMESTAMPDIFF(
        SECOND,
        sr.measured_at,
        UTC_TIMESTAMP(6)
      ) AS age_seconds
    FROM sensor_reading sr
    JOIN sensor s ON sr.sensor_id = s.sensor_id
    JOIN device d ON s.device_id = d.device_id
    WHERE d.device_code = 'ECO-B410-01'
      AND s.sensor_code = 'MPU6050-1'
      AND s.sensor_kind = 'MPU6050'
      AND s.is_active = 1
      AND sr.quality = 'VALID'
    ORDER BY sr.measured_at DESC, sr.reading_id DESC
    LIMIT 1
  `;

  db.query(query, (err, rows) => {
    if (err) {
      console.error('MPU6050 상태 조회 오류:', err);
      return res.status(500).json({
        success: false,
        message: 'MPU6050 상태 조회 실패'
      });
    }

    const latest = rows[0] || null;
    const isFresh =
      latest !== null &&
      latest.age_seconds >= 0 &&
      latest.age_seconds <= 30;

    res.json({
      success: true,
      sensorCode: 'MPU6050-1',
      status: isFresh ? 'NORMAL' : 'CHECK_REQUIRED',
      isFresh,
      measuredAt: latest?.measured_at ?? null,
      ageSeconds: latest?.age_seconds ?? null
    });
  });
});

/* MPU6050 + DHT22 센서 냉난방기 가동 의심 판단 */
app.get('/api/mpu6050/operation', requireLoginOrInternal, async (req, res) => {
  // 냉난방기 가동 상태 판단 기준값
  const VIBRATION_THRESHOLD = 2.0;
  const TEMPERATURE_DIFF_THRESHOLD = 3.0;
  const MIN_SAMPLES = 4;
  const MAX_TEMPERATURE_AGE_SECONDS = 60;

  const vibrationQuery = `
    SELECT
      sr.vibration_rms,
      sr.measured_at
    FROM sensor_reading sr
    JOIN sensor s ON sr.sensor_id = s.sensor_id
    JOIN device d ON s.device_id = d.device_id
    WHERE d.device_code = 'ECO-B410-01'
      AND s.sensor_code = 'MPU6050-1'
      AND s.sensor_kind = 'MPU6050'
      AND s.is_active = 1
      AND sr.quality = 'VALID'
      AND sr.vibration_rms IS NOT NULL
      AND sr.measured_at >= UTC_TIMESTAMP(6) - INTERVAL 60 SECOND
      AND sr.measured_at <= UTC_TIMESTAMP(6)
    ORDER BY sr.measured_at DESC, sr.reading_id DESC
  `;

  const temperatureQuery = `
    SELECT
      s.sensor_code,
      sr.temperature_c,
      sr.measured_at,
      TIMESTAMPDIFF(
        SECOND,
        sr.measured_at,
        UTC_TIMESTAMP(6)
      ) AS age_seconds
    FROM sensor_reading sr
    JOIN sensor s ON sr.sensor_id = s.sensor_id
    JOIN device d ON s.device_id = d.device_id
    WHERE d.device_code = 'ECO-B410-01'
      AND s.sensor_code IN ('DHT22-ROOM', 'DHT22-VENT')
      AND s.sensor_kind = 'DHT22'
      AND s.is_active = 1
      AND sr.quality = 'VALID'
    ORDER BY sr.measured_at DESC, sr.reading_id DESC
    LIMIT 100
  `;

  const queryDb = (sql) =>
    new Promise((resolve, reject) => {
      db.query(sql, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });

  try {
    const [vibrationRows, temperatureRows] =
      await Promise.all([
        queryDb(vibrationQuery),
        queryDb(temperatureQuery)
      ]);

    // MPU6050 진동 판단
    const readings = vibrationRows
      .map(row => Number(row.vibration_rms))
      .filter(Number.isFinite);

    const sampleCount = readings.length;

    const aboveThresholdCount = readings.filter(
      value => value >= VIBRATION_THRESHOLD
    ).length;

    const ratio = sampleCount > 0
      ? aboveThresholdCount / sampleCount
      : 0;

    const vibrationAvailable = sampleCount >= MIN_SAMPLES;

    const vibrationRunning =
      vibrationAvailable && ratio >= 0.6;

    const vibrationStopped =
      vibrationAvailable && ratio < 0.2;

    // 각 DHT22 센서의 최신 측정값 찾기
    const latestTemperatures = {};

    for (const row of temperatureRows) {
      if (latestTemperatures[row.sensor_code]) continue;

      const age = Number(row.age_seconds);
      const temp = Number(row.temperature_c);

      if (
        age >= 0 &&
        age <= MAX_TEMPERATURE_AGE_SECONDS &&
        Number.isFinite(temp)
      ) {
        latestTemperatures[row.sensor_code] = temp;
      }
    }

    const roomTemperature =
      latestTemperatures['DHT22-ROOM'] ?? null;

    const ventTemperature =
      latestTemperatures['DHT22-VENT'] ?? null;

    const temperatureAvailable =
      roomTemperature !== null &&
      ventTemperature !== null;

    const temperatureDifference = temperatureAvailable
      ? Number(
          (ventTemperature - roomTemperature).toFixed(2)
        )
      : null;

    // 송풍구와 실내 온도 차이
    const temperatureRunning =
      temperatureAvailable &&
      Math.abs(temperatureDifference) >=
        TEMPERATURE_DIFF_THRESHOLD;

    // 냉난방기 가동 의심 판단
    let status = 'UNKNOWN';
    let operatingMode = 'UNKNOWN';

    if (vibrationRunning || temperatureRunning) {
      status = 'RUNNING_SUSPECTED';

    } else if (
      vibrationStopped &&
      temperatureAvailable &&
      !temperatureRunning
    ) {
      status = 'STOPPED_SUSPECTED';
    }

    // 온도 차이가 충분할 때만 냉방/난방 방향 추정
    if (temperatureRunning) {
      operatingMode = temperatureDifference < 0
        ? 'COOLING_SUSPECTED'
        : 'HEATING_SUSPECTED';
    }

    return res.json({
      success: true,
      sensorCode: 'MPU6050-1',
      status,
      operatingMode,

      // 기존 MPU6050 응답 유지
      threshold: VIBRATION_THRESHOLD,
      sampleCount,
      aboveThresholdCount,
      detectionRatio: Number(ratio.toFixed(3)),
      latestVibrationRms:
        sampleCount > 0 ? readings[0] : null,
      windowSeconds: 60,

      // 추가된 온도센서 융합 정보
      roomTemperature,
      ventTemperature,
      temperatureDifference,
      temperatureDiffThreshold:
        TEMPERATURE_DIFF_THRESHOLD,

      // 각각의 판단 근거
      vibrationAvailable,
      vibrationRunning,
      temperatureAvailable,
      temperatureRunning,

      algorithmVersion: 'HVAC_SENSOR_FUSION_V1'
    });

  } catch (error) {
    console.error('센서 융합 가동 판단 오류:', error);
    return res.status(500).json({
      success: false,
      status: 'UNKNOWN',
      message: '냉난방기 가동 판단 실패'
    });
  }
});

/* EcoGuard 에너지 누출 의심 종합 판단 API */
app.get('/api/energy-leak/status', requireLoginOrInternal, async (req, res) => {
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const responses = await Promise.all([
      fetch(`${baseUrl}/api/occupancy/status`, {
        headers: {
          'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
        }
      }),
      fetch(`${baseUrl}/api/mpu6050/operation`, {
        headers: {
          'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
        }
      }),
      fetch(`${baseUrl}/api/schedules/next?roomId=1`, {
        headers: {
          'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
        }
      })
    ]);

    if (responses.some(response => !response.ok)) {
      throw new Error('센서 또는 시간표 API 조회 실패');
    }

    const [occupancy, operation, schedule] =
      await Promise.all(responses.map(response => response.json()));

    const possiblyEmpty = occupancy.status === 'POSSIBLY_EMPTY';
    const hvacRunning = operation.status === 'RUNNING_SUSPECTED';
    const outsideClass = schedule.inClass === false;

    
    const leakSuspected =
      possiblyEmpty && hvacRunning && outsideClass;

    let status = 'UNKNOWN';
    let reason = '센서 정보가 부족하여 에너지 누출 여부를 판단할 수 없습니다.';

    if (leakSuspected) {
      status = 'LEAK_SUSPECTED';
      reason = '강의실 무인 가능성, 에어컨 작동 의심, 수업 시간 외 조건 충족';
    } else if (
      occupancy.status === 'OCCUPIED' ||
      operation.status === 'STOPPED_SUSPECTED' ||
      schedule.inClass === true
    ) {
      status = 'NO_LEAK_DETECTED';
      reason = '현재 에너지 누출 의심 조건에 해당하지 않습니다.';
    }

    return res.json({
      success: true,
      roomId: 1,
      status,
      leakSuspected,
      occupancyStatus: occupancy.status,
      hvacOperationStatus: operation.status,
      inClass: schedule.inClass,
      reason,
      checkedAt: new Date().toISOString()
    });


  } catch (error) {
    console.error('에너지 누출 판단 오류:', error);

    return res.status(503).json({
      success: false,
      status: 'UNKNOWN',
      message: '에너지 누출 판단에 필요한 데이터를 확인할 수 없습니다.'
    });
  }
});

/* EcoGuard 재실 상태 변경 기록 조회 API */
app.get('/api/occupancy/logs', requireLogin, (req, res) => {
  const query = `
    SELECT
      state_id,
      device_id,
      evaluated_at,
      occupancy,
      operation,
      JSON_UNQUOTE(
        JSON_EXTRACT(evidence, '$.originalStatus')
      ) AS original_status
    FROM device_state_history
    WHERE device_id = 1
      AND algorithm_version = 'occupancy-v1'
    ORDER BY state_id DESC
    LIMIT 100
  `;

  db.query(query, (err, rows) => {

    if (err) {
      console.error('재실 상태 기록 조회 오류:', err);

      return res.status(500).json({
        success: false,
        message: '재실 상태 기록 조회 실패'
      });
    }

    const logs = rows.map(row => {

      let description = '재실 상태 판단 불가';

      if (row.original_status === 'OCCUPIED') {
        description = 'YOLO 카메라에서 사람 감지';
      } else if (row.original_status === 'POSSIBLY_EMPTY') {
        description = 'YOLO 및 PIR 센서 기준 무인 가능성 감지';
      }

      return {
        logId: row.state_id,
        deviceId: row.device_id,
        sourceType: 'OCCUPANCY_STATE',
        type: '재실 상태',
        description,
        status: row.original_status || row.occupancy,
        occurredAt: row.evaluated_at
      };
    });

    return res.json({
      success: true,
      count: logs.length,
      logs
    });
  });
});

/* EcoGuard 실제 이벤트 로그 조회 API */
app.get('/api/logs', requireLogin, (req, res) => {

  const query = `
    SELECT
      event_id AS log_id,
      room_id,
      detected_at AS occurred_at,
      event_type AS detail,
      status,
      'ENERGY_EVENT' AS source_type
    FROM energy_event

    UNION ALL

    SELECT
      control_id AS log_id,
      room_id,
      requested_at AS occurred_at,
      command AS detail,
      status,
      'CONTROL_COMMAND' AS source_type
    FROM control_command

    UNION ALL

    SELECT
      ir_log_id AS log_id,
      1 AS room_id,
      requested_at AS occurred_at,
      command_type AS detail,
      result AS status,
      'IR_COMMAND' AS source_type
    FROM ir_command_log

    UNION ALL

    SELECT
      state_id AS log_id,
      1 AS room_id,
      evaluated_at AS occurred_at,
      COALESCE(
        JSON_UNQUOTE(JSON_EXTRACT(evidence, '$.originalStatus')),
        occupancy
      ) AS detail,
      occupancy AS status,
      'OCCUPANCY_STATE' AS source_type
    FROM device_state_history
    WHERE device_id = 1
      AND algorithm_version = 'occupancy-v1'

    ORDER BY occurred_at DESC, log_id DESC
    LIMIT 100
  `;

  db.query(query, (err, rows) => {

    if (err) {
      console.error('이벤트 로그 조회 오류:', err);

      return res.status(500).json({
        success: false,
        message: '이벤트 로그 조회 실패'
      });
    }

    const logs = rows.map(row => {

      let type = '';
      let description = '';

      if (row.source_type === 'ENERGY_EVENT') {

        if (row.detail === 'ENERGY_LEAK') {
          type = '에너지 누출';
          description = '강의실 에너지 누출 감지';
        } else if (row.detail === 'OVERCOOLING') {
          type = '과냉방 탐지';
          description = '과도한 냉방 상태 감지';
        } else if (row.detail === 'OVERHEATING') {
          type = '과난방 탐지';
          description = '과도한 난방 상태 감지';
        }

      } else if (row.source_type === 'CONTROL_COMMAND') {

        type = '전원 제어';

        if (row.status === 'CONFIRMED_OFF') {
          description = '에어컨 전원 차단 확인 완료';
        } else if (row.status === 'IR_SENT') {
          description = '에어컨 전원 차단 적외선 신호 전송';
        } else if (row.status === 'FAILED') {
          description = '에어컨 전원 차단 실패';
        
        } else {
          description = '에어컨 전원 차단 요청 (' + row.status + ')';
        }

      } else if (row.source_type === 'IR_COMMAND') {

        type = 'IR 제어';

        const commandNames = {
          POWER_OFF: '전원 차단',
          TEMP_UP: '온도 올림',
          TEMP_DOWN: '온도 내림'
        };

        const commandName =
          commandNames[row.detail] || row.detail;

        if (row.status === 'TEST_MODE') {
          description =
            `${commandName} 명령 전달 성공 (테스트 모드, 실제 IR 미송신)`;
        } else if (row.status === 'IR_SENT') {
          description =
            `${commandName} IR 신호 송신 완료 (기기 동작 미확인)`;
        } else {
          description = `${commandName} IR 송신 실패`;
        }


      } else if (row.source_type === 'OCCUPANCY_STATE') {

        type = '재실 상태';

        if (row.detail === 'OCCUPIED') {
          description = 'YOLO 카메라에서 사람 감지';
        } else if (row.detail === 'POSSIBLY_EMPTY') {
          description = 'YOLO 및 PIR 센서 기준 무인 가능성 감지';
        } else {
          description = '재실 상태 판단 불가';
        }
      }

      return {
        logId: row.log_id,
        roomId: row.room_id,
        sourceType: row.source_type,
        type,
        description,
        status: row.status,
        occurredAt: row.occurred_at
      };
    });

    return res.json({
      success: true,
      count: logs.length,
      logs
    });
  });
});


/* EcoGuard 자동 재실 상태 확인 (React 접속 여부와 관계없이 10초마다 실행) */

let occupancyCheckRunning = false;

setInterval(async () => {

  // 이전 확인 작업이 진행 중이면 중복 실행 방지
  if (occupancyCheckRunning) return;

  occupancyCheckRunning = true;

  try {
    const response = await fetch(
      `http://127.0.0.1:${port}/api/occupancy/status`,
      {
        headers: {
          'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
        }
      }
    );

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const result = await response.json();

    console.log(
      '[자동 재실 확인]',
      result.status,
      new Date().toLocaleString('ko-KR')
    );

  } catch (error) {
    console.error(
      '[자동 재실 확인 실패]',
      error.message
    );

  } finally {
    occupancyCheckRunning = false;
  }

}, 10000);

/* 실내, 실외, 송풍구 온도 기반 과냉방, 과난방 감지 */
app.get('/api/temperature/warning', requireLogin, async (req, res) => {
  const MAX_AGE_SECONDS = 60;
  const OUTDOOR_DIFF_THRESHOLD = 5;
  const VENT_DIFF_THRESHOLD = 3;

  const getLatestTemperature = (sensorCode) => {
    const query = `
      SELECT
        sr.temperature_c,
        sr.measured_at,
        TIMESTAMPDIFF(
          SECOND,
          sr.measured_at,
          UTC_TIMESTAMP(6)
        ) AS age_seconds
      FROM sensor_reading sr
      JOIN sensor s ON sr.sensor_id = s.sensor_id
      JOIN device d ON s.device_id = d.device_id
      WHERE d.device_code = 'ECO-B410-01'
        AND s.sensor_code = ?
        AND sr.quality = 'VALID'
      ORDER BY sr.measured_at DESC, sr.reading_id DESC
      LIMIT 1
    `;

    return new Promise((resolve, reject) => {
      db.query(query, [sensorCode], (err, rows) => {
        if (err) reject(err);
        else resolve(rows[0] || null);
      });
    });
  };

  const getValidTemperature = (row) => {
    if (!row) return null;

    const age = Number(row.age_seconds);
    const temperature = Number(row.temperature_c);

    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > MAX_AGE_SECONDS ||
      row.temperature_c == null ||
      !Number.isFinite(temperature)
    ) {
      return null;
    }

    return temperature;
  };

  try {
    // 실내 및 송풍구 최신 온도
    const [roomRow, ventRow] = await Promise.all([
      getLatestTemperature('DHT22-ROOM'),
      getLatestTemperature('DHT22-VENT')
    ]);

    const indoorTemperature = getValidTemperature(roomRow);
    const ventTemperature = getValidTemperature(ventRow);

    if (indoorTemperature === null) {
      return res.json({
        success: true,
        status: 'UNKNOWN',
        temperature: null,
        outdoorTemperature: null,
        ventTemperature,
        reason: '새로운 실내 온도 데이터가 없습니다.',
        detectionRule: 'HVAC_TEMPERATURE_V2'
      });
    }

    // 기상청 실외 기온 조회
    let outdoorTemperature;

    try {
      const weatherResponse = await fetch(
        `http://127.0.0.1:${port}/api/weather/outdoor-temperature`,
        {
          headers: {
            'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
          },
          signal: AbortSignal.timeout(12000)
        }
      );

      if (!weatherResponse.ok) {
        throw new Error('기상청 실외 기온 조회 실패');
      }

      const weather = await weatherResponse.json();

      if (!weather.success) {
        throw new Error('기상청 실외 기온 데이터 없음');
      }

      if (weather.temperature == null) {
        throw new Error('실외 기온 값 없음');
      }

      outdoorTemperature = Number(weather.temperature);

      if (!Number.isFinite(outdoorTemperature)) {
        throw new Error('실외 기온 값 오류');
      }

    } catch (error) {
      console.error('온도 경고 실외 기온 오류:', error.message);

      return res.json({
        success: true,
        status: 'UNKNOWN',
        temperature: indoorTemperature,
        outdoorTemperature: null,
        ventTemperature,
        reason: '실외 기온을 조회하지 못했습니다.',
        detectionRule: 'HVAC_TEMPERATURE_V2'
      });
    }

    // 온도 차이 계산
    const temperatureDifference =
      outdoorTemperature - indoorTemperature;

    const ventTemperatureDifference =
      ventTemperature === null
        ? null
        : ventTemperature - indoorTemperature;

    // 기존 과냉방 조건 유지
    const possibleOvercooling =
      temperatureDifference >= OUTDOOR_DIFF_THRESHOLD &&
      indoorTemperature <= 26;

    // 과난방 의심 조건 = 실내가 실외보다 5도 이상 높으면서 송풍구가 실내보다 3도 이상 높아야 한다.
    const possibleOverheating =
      ventTemperatureDifference !== null &&
      indoorTemperature - outdoorTemperature >= OUTDOOR_DIFF_THRESHOLD &&
      ventTemperatureDifference >= VENT_DIFF_THRESHOLD;

    let status = 'NORMAL';
    let reason = '현재 과냉방, 과난방 의심 조건에 해당하지 않습니다.';

    if (possibleOvercooling) {
      status = 'POSSIBLE_OVERCOOLING';
      reason =
        '실외보다 실내가 5도 이상 낮고, 실내 온도가 26도 이하입니다.';

    } else if (possibleOverheating) {
      status = 'POSSIBLE_OVERHEATING';
      reason =
        '실내가 실외보다 5도 이상 높으며, 송풍구 온도가 실내보다 3도 이상 높아 난방 가동 및 과난방이 의심됩니다.';

    } else if (ventTemperature === null) {
      // 과냉방은 판단 가능하지만 과난방 판단은 불가능
      status = 'UNKNOWN';
      reason =
        '송풍구 온도 데이터가 없어 과난방 여부를 판단할 수 없습니다.';
    }

    return res.json({
      success: true,
      status,
      temperature: indoorTemperature,
      outdoorTemperature,
      ventTemperature,
      temperatureDifference: Number(
        temperatureDifference.toFixed(1)
      ),
      ventTemperatureDifference:
        ventTemperatureDifference === null
          ? null
          : Number(ventTemperatureDifference.toFixed(1)),
      possibleOvercooling,
      possibleOverheating,
      reason,
      measuredAt: roomRow.measured_at,
      detectionRule: 'HVAC_TEMPERATURE_V2'
    });

  } catch (error) {
    console.error('과냉방, 과난방 판단 오류:', error);

    return res.status(500).json({
      success: false,
      status: 'UNKNOWN',
      message: '과냉방, 과난방 판단 중 서버 오류가 발생했습니다.'
    });
  }
});

// 전원 토글 IR 중복 송신 방지
let powerOffInProgress = false;
let lastPowerOffSentAt = 0;
const POWER_OFF_COOLDOWN_MS = 5 * 60 * 1000;

/* Windows -> Raspberry Pi IR 명령 전달 API */

app.post('/api/ir/command', requireLogin, requireTrustedOrigin, async (req, res) => {
  // 현재 Windows PC에서 실행한 요청만 허용
  const remoteAddress = req.socket.remoteAddress;

  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress)) {
    return res.status(403).json({
      success: false,
      message: '로컬 PC에서만 제어할 수 있습니다.'
    });
  }

  const { command } = req.body || {};

  if (!['POWER_OFF', 'TEMP_UP', 'TEMP_DOWN'].includes(command)) {
    return res.status(400).json({
      success: false,
      message: '지원하지 않는 IR 명령입니다.'
    });
  }

  const piIp = process.env.ECOGUARD_PI_IP;
  const irToken = process.env.ECOGUARD_IR_TOKEN;

  if (!piIp || !irToken) {
    return res.status(503).json({
      success: false,
      message: '라즈베리파이 연결 설정이 없습니다.'
    });
  }

  // POWER_OFF 명령에만 중복 전송 방지 적용
  if (command === 'POWER_OFF') {
    if (powerOffInProgress) {
      return res.status(409).json({
        success: false,
        message: '전원 제어 명령이 이미 진행 중입니다.'
      });
    }

    const elapsed = Date.now() - lastPowerOffSentAt;

    if (
      lastPowerOffSentAt > 0 &&
      elapsed < POWER_OFF_COOLDOWN_MS
    ) {
      return res.status(409).json({
        success: false,
        message: '최근 전원 신호가 송신되었습니다. 5분 이내 재송신을 차단합니다.'
      });
    }

    powerOffInProgress = true;
  }

  try {
    const response = await fetch(
      `http://${piIp}:5000/ir/command`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-IR-Token': irToken
        },
        body: JSON.stringify({ command }),
        signal: AbortSignal.timeout(5000)
      }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
      return res.status(502).json({
        success: false,
        message: result.message || 'IR 명령 전달 실패'
      });
    }

    // 실제 전원 IR 송신 성공 시 재송신 제한 시간 시작
    // DB 저장 실패와 관계없이 송신 사실을 기준으로 기록
    if (
      command === 'POWER_OFF' &&
      result.result === 'IR_SENT'
    ) {
      lastPowerOffSentAt = Date.now();
    }

    // IR 제어 요청 결과를 MySQL에 기록
    const insertQuery = `
      INSERT INTO ir_command_log (
        device_id,
        command_type,
        result,
        requested_at,
        message
      )
      VALUES (?, ?, ?, UTC_TIMESTAMP(6), ?)
    `;

    db.query(
      insertQuery,
      [
        1,
        command,
        result.result,
        result.message || null
      ],
      (insertErr, insertResult) => {

        if (insertErr) {
          console.error('IR 제어 기록 저장 실패:', insertErr);

          return res.status(500).json({
            success: false,
            message: '명령은 처리됐지만 MySQL 기록 저장에 실패했습니다.',
            irResult: result.result
          });
        }

        
        const irLogId = insertResult.insertId;

        // 온도 올림/내림은 기존 IR 기록만 저장
        if (command !== 'POWER_OFF') {
          return res.json({
            success: true,
            command,
            result: result.result,
            message: result.message,
            logId: irLogId
          });
        }

        // 전원 버튼 제어 이력 생성
        const crypto = require('crypto');

        const batchQuery = `
          INSERT INTO control_batch (
            requested_by,
            idempotency_key,
            requested_at
          )
          VALUES (?, ?, UTC_TIMESTAMP(6))
        `;

        db.query(
          batchQuery,
          [
            1,
            crypto.randomUUID()
          ],
          (batchErr, batchResult) => {

            if (batchErr) {
              console.error('제어 요청 묶음 저장 실패:', batchErr);

              return res.status(500).json({
                success: false,
                message: 'IR 명령은 처리됐지만 제어 이력 저장에 실패했습니다.',
                irResult: result.result,
                logId: irLogId
              });
            }

            const controlStatus =
              result.result === 'IR_SENT'
                ? 'IR_SENT'
                : 'CANCELLED';

            const controlQuery = `
              INSERT INTO control_command (
                batch_id,
                device_id,
                hvac_id,
                room_id,
                event_id,
                profile_id,
                command,
                status,
                requested_at,
                expires_at,
                sent_at,
                ir_sent_at,
                failure_reason
              )
              VALUES (
                ?, 1, 1, 1, NULL, 1,
                'POWER_OFF', ?,
                UTC_TIMESTAMP(6),
                UTC_TIMESTAMP(6) + INTERVAL 5 MINUTE,
                UTC_TIMESTAMP(6),
                CASE
                  WHEN ? = 'IR_SENT'
                  THEN UTC_TIMESTAMP(6)
                  ELSE NULL
                END,
                ?
              )
            `;

            db.query(
              controlQuery,
              [
                batchResult.insertId,
                controlStatus,
                result.result,
                result.result === 'TEST_MODE'
                  ? '테스트 모드: 실제 IR 미송신'
                  : null
              ],
              (controlErr, controlResult) => {

                if (controlErr) {
                  console.error('전원 제어 이력 저장 실패:', controlErr);

                  return res.status(500).json({
                    success: false,
                    message: 'IR 명령은 처리됐지만 전원 제어 이력 저장에 실패했습니다.',
                    irResult: result.result,
                    logId: irLogId
                  });
                }

                
                // IR 신호가 정상 송신된 경우에만 예상 절감량 계산
                if (result.result !== 'IR_SENT') {
                  return res.json({
                    success: true,
                    command,
                    result: result.result,
                    message: result.message,
                    logId: irLogId,
                    controlId: controlResult.insertId,
                    controlStatus,
                    savingSaved: false
                  });
                }

                // IR 송신 성공 시각을 절감 계산의 시작점으로 사용
                const stopAt = new Date();

                const queryDb = (sql, params = []) =>
                  new Promise((resolve, reject) => {
                    db.query(sql, params, (err, rows) => {
                      if (err) reject(err);
                      else resolve(rows);
                    });
                  });

                const toUtcSql = date =>
                  date.toISOString().slice(0, 23).replace('T', ' ');

                (async () => {
                  try {
                    // B410의 다음 수업 조회
                    const scheduleResponse = await fetch(
                      `http://127.0.0.1:${port}/api/schedules/next?roomId=1&at=${encodeURIComponent(stopAt.toISOString())}`,
                      {
                        headers: {
                          'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
                        },
                        signal: AbortSignal.timeout(5000)
                      }
                    );

                    if (!scheduleResponse.ok) {
                      throw new Error('다음 수업 조회 실패');
                    }

                    const schedule = await scheduleResponse.json();

                    // 수업 중이거나 다음 수업이 없으면 절감량 미생성
                    if (!schedule.canEstimateSavings ||
                        !schedule.nextClass) {
                      return res.json({
                        success: true,
                        command,
                        result: 'IR_SENT',
                        controlId: controlResult.insertId,
                        logId: irLogId,
                        savingSaved: false,
                        reason: '수업 중이거나 다음 수업이 없습니다.'
                      });
                    }

                    const nextClassAt = new Date(
                      schedule.nextClass.startsAt
                    );

                    if (!Number.isFinite(nextClassAt.getTime()) ||
                        nextClassAt <= stopAt) {
                      return res.json({
                        success: true,
                        command,
                        result: 'IR_SENT',
                        controlId: controlResult.insertId,
                        logId: irLogId,
                        savingSaved: false,
                        reason: '유효한 예상 미가동 시간이 없습니다.'
                      });
                    }

                    // 평균 소비전력 조회
                    const hvacs = await queryDb(`
                      SELECT average_power_kw
                      FROM hvac_unit
                      WHERE hvac_id = 1
                        AND room_id = 1
                        AND is_active = 1
                    `);

                    // 현재 유효한 교육용 단가 조회
                    const tariffs = await queryDb(`
                      SELECT tariff_id, krw_per_kwh
                      FROM electricity_tariff
                      WHERE valid_from <= UTC_TIMESTAMP(6)
                        AND (
                          valid_until IS NULL
                          OR valid_until > UTC_TIMESTAMP(6)
                        )
                      ORDER BY valid_from DESC, tariff_id DESC
                      LIMIT 1
                    `);

                    if (!hvacs.length || !tariffs.length) {
                      throw new Error('소비전력 또는 전기요금 정보 없음');
                    }

                    const averagePowerKw =
                      Number(hvacs[0].average_power_kw);

                    const krwPerKwh =
                      Number(tariffs[0].krw_per_kwh);

                    if (!Number.isFinite(averagePowerKw) ||
                        averagePowerKw <= 0 ||
                        !Number.isFinite(krwPerKwh) ||
                        krwPerKwh < 0) {
                      throw new Error('소비전력 또는 단가 값 오류');
                    }

                    const nextAtSql = toUtcSql(nextClassAt);


                    // 같은 강의실, 같은 다음 수업에 대해 이미 예상 절감량을 저장했다면 중복 집계 방지
                    const existingEstimates = await queryDb(`
                      SELECT estimate_id
                      FROM saving_estimate
                      WHERE room_id = 1
                        AND hvac_id = 1
                        AND schedule_id = ?
                        AND next_class_at = ?
                        AND basis = 'IR_SENT'
                      LIMIT 1
                    `, [
                      schedule.nextClass.scheduleId,
                      nextAtSql
                    ]);

                    if (existingEstimates.length > 0) {
                      return res.json({
                        success: true,
                        command,
                        result: 'IR_SENT',
                        controlId: controlResult.insertId,
                        logId: irLogId,
                        savingSaved: false,
                        reason: '해당 수업 전 예상 절감량이 이미 기록되어 중복 저장하지 않았습니다.'
                      });
                    }

                    // 절감 계산 기록 저장, generated 컬럼 3개는 MySQL이 자동 계산
                    const insertResult = await queryDb(`
                      INSERT INTO saving_estimate (
                        control_id,
                        device_id,
                        hvac_id,
                        room_id,
                        schedule_id,
                        tariff_id,
                        basis,
                        stop_at,
                        next_class_at,
                        end_at,
                        average_power_kw,
                        krw_per_kwh,
                        calculation_version
                      )
                      VALUES (
                        ?, 1, 1, 1, ?, ?,
                        'IR_SENT', ?, ?, ?, ?, ?,
                        'weekly-ir-v1'
                      )
                    `, [
                      controlResult.insertId,
                      schedule.nextClass.scheduleId,
                      tariffs[0].tariff_id,
                      toUtcSql(stopAt),
                      nextAtSql,
                      nextAtSql,
                      averagePowerKw,
                      krwPerKwh
                    ]);

                    console.log(
                      '예상 절감량 DB 저장 성공:',
                      insertResult.insertId
                    );

                    return res.json({
                      success: true,
                      command,
                      result: 'IR_SENT',
                      logId: irLogId,
                      controlId: controlResult.insertId,
                      savingSaved: true,
                      estimateId: insertResult.insertId
                    });

                  } catch (error) {
                    console.error(
                      '예상 절감량 저장 오류:',
                      error.message
                    );

                    // IR은 이미 송신됐으므로 실패로 바꿔 응답하지 않음
                    return res.json({
                      success: true,
                      command,
                      result: 'IR_SENT',
                      logId: irLogId,
                      controlId: controlResult.insertId,
                      savingSaved: false,
                      reason: 'IR 송신은 완료됐으나 절감량 저장 실패'
                    });
                  }
                })();

              }
            );
          }
        );

      }
    );

  } catch (error) {
  console.error('라즈베리파이 IR 연결 오류:', error.message);

  return res.status(502).json({
    success: false,
    message: '라즈베리파이 IR 서버 연결 실패'
  });
} finally {
  if (command === 'POWER_OFF') {
    powerOffInProgress = false;
  }
}
});

/* B410 강의실 다음 수업 조회 API 매주 반복되는 시간표 기준 */
app.get('/api/schedules/next', requireLoginOrInternal, (req, res) => {

  const roomId = Number(req.query.roomId);

  // 현재는 B410 강의실만 지원
  if (roomId !== 1) {
    return res.status(400).json({
      success: false,
      message: '현재 B410 강의실(roomId=1)만 지원합니다.'
    });
  }

  const query = `
    SELECT
      schedule_id,
      title,
      DAYOFWEEK(starts_at) AS day_of_week,
      TIME_FORMAT(starts_at, '%H:%i:%s') AS start_time,
      TIME_FORMAT(ends_at, '%H:%i:%s') AS end_time
    FROM class_schedule
    WHERE room_id = ?
      AND status = 'SCHEDULED'
    ORDER BY day_of_week, start_time
  `;

  db.query(query, [roomId], (err, rows) => {

    if (err) {
      console.error('시간표 조회 오류:', err);

      return res.status(500).json({
        success: false,
        message: '시간표 조회 실패'
      });
    }

    // 한국 시간 기준 계산
    const KST_OFFSET = 9 * 60 * 60 * 1000;
    const DAY_MS = 24 * 60 * 60 * 1000;

    // at이 있으면 해당 IR 송신 시각 기준, 없으면 현재 시각 기준
    const at = req.query.at;

    if (
      at !== undefined &&
      (typeof at !== 'string' ||
       !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at))
    ) {
      return res.status(400).json({
        success: false,
        message: 'at은 UTC ISO 날짜 형식이어야 합니다.'
      });
    }

    const referenceMs =
      at === undefined ? Date.now() : Date.parse(at);

    if (!Number.isFinite(referenceMs)) {
      return res.status(400).json({
        success: false,
        message: '올바르지 않은 날짜입니다.'
      });
    }

    const nowKst = new Date(referenceMs + KST_OFFSET);

    const year = nowKst.getUTCFullYear();
    const month = nowKst.getUTCMonth();
    const day = nowKst.getUTCDate();
    const todayDayOfWeek = nowKst.getUTCDay();

    const todayStart = Date.UTC(year, month, day);

    // HH:mm:ss -> 하루 시작 기준 밀리초
    const timeToMs = (time) => {
      const [h, m, s] = time.split(':').map(Number);
      return ((h * 60 + m) * 60 + s) * 1000;
    };

    // 로컬 날짜 문자열에 +09:00 표시
    const toKstString = (ms) => {
      return new Date(ms)
        .toISOString()
        .replace('Z', '+09:00');
    };

    let nextClass = null;
    let currentClass = null;

    // 오늘부터 7일 뒤까지 반복 시간표 확인
    for (let offset = 0; offset <= 7; offset++) {

      const targetDay =
        (todayDayOfWeek + offset) % 7;

      for (const row of rows) {
        const classDay = Number(row.day_of_week) - 1;

        if (classDay !== targetDay) continue;

        const startMs =
          todayStart +
          offset * DAY_MS +
          timeToMs(row.start_time);

        const endMs =
          todayStart +
          offset * DAY_MS +
          timeToMs(row.end_time);

        const currentMs = nowKst.getTime();

        // 현재 진행 중인 수업
        if (
          offset === 0 &&
          currentMs >= startMs &&
          currentMs < endMs
        ) {
          currentClass = {
            scheduleId: row.schedule_id,
            title: row.title,
            startsAt: toKstString(startMs),
            endsAt: toKstString(endMs)
          };
        }

        // 현재 시각 이후의 가장 가까운 수업
        if (startMs > currentMs) {

          if (
            nextClass === null ||
            startMs < nextClass.startMs
          ) {
            nextClass = {
              scheduleId: row.schedule_id,
              title: row.title,
              startsAt: toKstString(startMs),
              endsAt: toKstString(endMs),
              startMs
            };
          }
        }
      }
    }

    const inClass = currentClass !== null;

    let nextClassResult = null;
    let idleSeconds = null;

    if (nextClass) {
      idleSeconds = inClass
        ? null
        : Math.floor(
            (nextClass.startMs - nowKst.getTime()) / 1000
          );

      nextClassResult = {
        scheduleId: nextClass.scheduleId,
        title: nextClass.title,
        startsAt: nextClass.startsAt,
        endsAt: nextClass.endsAt
      };
    }

    return res.json({
      success: true,
      roomId,
      checkedAt: toKstString(nowKst.getTime()),
      inClass,
      currentClass,
      nextClass: nextClassResult,
      idleSeconds,
      canEstimateSavings: !inClass && nextClass !== null,
      scheduleType: 'WEEKLY_RECURRING'
    });
  });
});


/* 강의실별 에너지 절감 통계 조회 API */

app.get('/api/savings/stats', requireLogin, (req, res) => {

  const roomId = Number(req.query.roomId);

  // 현재 실제 센서가 설치된 B410만 지원
  if (roomId !== 1) {
    return res.status(400).json({
      success: false,
      message: '현재 B410 강의실만 지원합니다.'
    });
  }

  // 에너지 누출 감지 횟수
  const leakQuery = `
    SELECT COUNT(*) AS leak_count
    FROM energy_event
    WHERE room_id = ?
      AND event_type = 'ENERGY_LEAK'
  `;

  // 실제 전원 차단이 확인된 절감 기록만 집계
  const savingsQuery = `
    SELECT
      COUNT(*) AS estimate_count,
      COALESCE(SUM(saved_kwh), 0) AS saved_kwh,
      COALESCE(SUM(estimated_cost_krw), 0)
        AS estimated_cost
    FROM saving_estimate
    WHERE room_id = ?
      AND basis = 'IR_SENT'
  `;

  // 월별 에너지 누출 감지 횟수
  const monthlyLeakQuery = `
    SELECT
      DATE_FORMAT(
        DATE_ADD(detected_at, INTERVAL 9 HOUR),
        '%Y-%m'
      ) AS month,
      COUNT(*) AS leak_count
    FROM energy_event
    WHERE room_id = ?
      AND event_type = 'ENERGY_LEAK'
    GROUP BY month
    ORDER BY month
  `;

  // 월별 예상 절감량 및 금액
  const monthlySavingsQuery = `
    SELECT
      DATE_FORMAT(
        DATE_ADD(stop_at, INTERVAL 9 HOUR),
        '%Y-%m'
      ) AS month,
      COALESCE(SUM(saved_kwh), 0) AS saved_kwh,
      COALESCE(SUM(estimated_cost_krw), 0)
        AS estimated_cost
    FROM saving_estimate
    WHERE room_id = ?
      AND basis = 'IR_SENT'
    GROUP BY month
    ORDER BY month
  `;

  const runQuery = (sql) =>
    new Promise((resolve, reject) => {
      db.query(sql, [roomId], (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });

  Promise.all([
    runQuery(leakQuery),
    runQuery(savingsQuery),
    runQuery(monthlyLeakQuery),
    runQuery(monthlySavingsQuery)
  ])
    .then(([
      leakRows,
      savingsRows,
      monthlyLeakRows,
      monthlySavingsRows
    ]) => {

      const monthlyMap = new Map();

      for (const row of monthlyLeakRows) {
        monthlyMap.set(row.month, {
          month: row.month,
          leakCount: Number(row.leak_count),
          savedKwh: 0,
          estimatedCost: 0
        });
      }

      for (const row of monthlySavingsRows) {
        const item = monthlyMap.get(row.month) || {
          month: row.month,
          leakCount: 0,
          savedKwh: 0,
          estimatedCost: 0
        };

        item.savedKwh = Number(row.saved_kwh);
        item.estimatedCost = Number(row.estimated_cost);

        monthlyMap.set(row.month, item);
      }

      const monthlyChartData = Array.from(
        monthlyMap.values()
      ).sort((a, b) => a.month.localeCompare(b.month));

      return res.json({
        success: true,
        roomId,
        leakCount: Number(leakRows[0].leak_count),
        savedKwh: Number(savingsRows[0].saved_kwh),
        totalEstimatedCost:
          Number(savingsRows[0].estimated_cost),
        estimateCount:
          Number(savingsRows[0].estimate_count),
        calculationBasis: 'CONFIRMED_OFF',
        monthlyChartData
      });
    })
    .catch(error => {
      console.error('에너지 통계 조회 오류:', error);

      return res.status(500).json({
        success: false,
        message: '에너지 통계 조회 실패'
      });
    });
});

/* B410 예상 에너지 절감량 미리보기 API */
app.get('/api/savings/preview', requireLogin, async (req, res) => {
  const roomId = Number(req.query.roomId);

  if (roomId !== 1) {
    return res.status(400).json({
      success: false,
      message: '현재 B410 강의실만 지원합니다.'
    });
  }

  const at = req.query.at;

  if (
    at !== undefined &&
    (typeof at !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(at))
  ) {
    return res.status(400).json({
      success: false,
      message: 'at 형식은 YYYY-MM-DDTHH:mm:ss 입니다.'
    });
  }

  const KST_MS = 9 * 60 * 60 * 1000;
  const DAY_MS = 24 * 60 * 60 * 1000;

  const stopMs = at
    ? new Date(at + '+09:00').getTime()
    : Date.now();

  if (!Number.isFinite(stopMs)) {
    return res.status(400).json({
      success: false,
      message: '올바르지 않은 날짜입니다.'
    });
  }

  const stopKst = new Date(stopMs + KST_MS);

  const toKst = ms =>
    new Date(ms + KST_MS)
      .toISOString()
      .replace('Z', '+09:00');

  const timeToMs = value => {
    const [h, m, s] = value.split(':').map(Number);
    return ((h * 60 + m) * 60 + s) * 1000;
  };

  const query = (sql, params) =>
    new Promise((resolve, reject) => {
      db.query(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });

  try {
    const [schedules, hvacs, tariffs] = await Promise.all([
      query(`
        SELECT
          schedule_id,
          title,
          DAYOFWEEK(starts_at) AS day_of_week,
          TIME_FORMAT(starts_at, '%H:%i:%s') AS start_time,
          TIME_FORMAT(ends_at, '%H:%i:%s') AS end_time
        FROM class_schedule
        WHERE room_id = ?
          AND status = 'SCHEDULED'
      `, [roomId]),

      query(`
        SELECT average_power_kw
        FROM hvac_unit
        WHERE hvac_id = 1
          AND room_id = ?
          AND is_active = 1
      `, [roomId]),

      query(`
        SELECT krw_per_kwh
        FROM electricity_tariff
        WHERE tariff_id = 1
          AND valid_from <= UTC_TIMESTAMP(6)
          AND (
            valid_until IS NULL
            OR valid_until > UTC_TIMESTAMP(6)
          )
      `, [])
    ]);

    if (!hvacs.length || !tariffs.length || !schedules.length) {
      return res.status(404).json({
        success: false,
        message: '에어컨, 전기요금 또는 수업시간표 데이터가 없습니다.'
      });
    }

    const powerKw = Number(hvacs[0].average_power_kw);
    const tariff = Number(tariffs[0].krw_per_kwh);

    if (
      !Number.isFinite(powerKw) || powerKw <= 0 ||
      !Number.isFinite(tariff) || tariff < 0
    ) {
      throw new Error('소비전력 또는 전기요금 단가 오류');
    }

    const todayStart = Date.UTC(
      stopKst.getUTCFullYear(),
      stopKst.getUTCMonth(),
      stopKst.getUTCDate()
    );

    const todayDay = stopKst.getUTCDay();

    let nextClass = null;
    let inClass = false;

    for (let offset = 0; offset <= 7; offset++) {
      const targetDay = (todayDay + offset) % 7;

      for (const schedule of schedules) {
        const classDay = Number(schedule.day_of_week) - 1;
        if (classDay !== targetDay) continue;

        const startMs =
          todayStart + offset * DAY_MS +
          timeToMs(schedule.start_time);

        const endMs =
          todayStart + offset * DAY_MS +
          timeToMs(schedule.end_time);

        // 수업 진행 중에는 절감량을 계산하지 않음
        if (stopMs + KST_MS >= startMs &&
            stopMs + KST_MS < endMs) {
          inClass = true;
        }

        if (startMs > stopMs + KST_MS) {
          if (!nextClass || startMs < nextClass.startMs) {
            nextClass = {
              scheduleId: schedule.schedule_id,
              title: schedule.title,
              startMs
            };
          }
        }
      }
    }

    if (inClass || !nextClass) {
      return res.json({
        success: true,
        canEstimateSavings: false,
        reason: inClass
          ? '현재 수업 진행 중'
          : '다음 수업을 찾을 수 없음',
        savedKwh: 0,
        estimatedCost: 0
      });
    }

    const nextClassMs = nextClass.startMs - KST_MS;
    const idleSeconds = (nextClassMs - stopMs) / 1000;
    const idleHours = idleSeconds / 3600;

    const savedKwh = idleHours * powerKw;
    const estimatedCost = savedKwh * tariff;

    return res.json({
      success: true,
      roomId,
      calculationType: 'PREVIEW_ONLY',
      savedToDatabase: false,
      stopAt: toKst(stopMs),
      nextClass: {
        scheduleId: nextClass.scheduleId,
        title: nextClass.title,
        startsAt: toKst(nextClassMs)
      },
      idleSeconds,
      idleHours: Number(idleHours.toFixed(4)),
      averagePowerKw: powerKw,
      krwPerKwh: tariff,
      savedKwh: Number(savedKwh.toFixed(4)),
      estimatedCost: Number(estimatedCost.toFixed(2)),
      canEstimateSavings: true
    });

  } catch (error) {
    console.error('예상 절감량 미리보기 오류:', error);

    return res.status(500).json({
      success: false,
      message: '예상 절감량 계산 실패'
    });
  }
});


/* EcoGuard 에너지 누출 이벤트 자동 기록 15초마다 센서 및 시간표 기반 판단 */
let energyLeakCheckRunning = false;

setInterval(async () => {
  if (energyLeakCheckRunning) return;

  energyLeakCheckRunning = true;

  try {
    const response = await fetch(
      `http://127.0.0.1:${port}/api/energy-leak/status`,
      {
        headers: {
          'X-EcoGuard-Internal-Token': INTERNAL_API_TOKEN
        },
        signal: AbortSignal.timeout(10000)
      }
    );

    if (!response.ok) {
      throw new Error(`누출 판단 API 오류: ${response.status}`);
    }

    const result = await response.json();

    if (!result.success) {
      throw new Error('누출 판단 실패');
    }

    // 판단 불가이면 기존 이벤트 상태를 변경하지 않음
    if (result.status === 'UNKNOWN') {
      return;
    }

    if (result.status === 'LEAK_SUSPECTED') {

      // 기존 재실 상태 기록과 연결
      const findStateQuery = `
        SELECT
          state_id,
          policy_id,
          JSON_UNQUOTE(
            JSON_EXTRACT(evidence, '$.originalStatus')
          ) AS original_status
        FROM device_state_history
        WHERE device_id = 1
          AND algorithm_version = 'occupancy-v1'
        ORDER BY state_id DESC
        LIMIT 1
      `;

      db.query(findStateQuery, (stateErr, states) => {

        if (stateErr) {
          console.error('재실 기록 조회 실패:', stateErr);
          return;
        }

        const latestState = states[0];

        if (
          !latestState ||
          latestState.original_status !== 'POSSIBLY_EMPTY'
        ) {
          console.log('누출 기록 보류: 최신 무인 가능성 기록 없음');
          return;
        }

        const evidence = JSON.stringify({
          detectionType: 'SUSPECTED_ENERGY_LEAK',
          occupancyStatus: result.occupancyStatus,
          hvacOperationStatus: result.hvacOperationStatus,
          inClass: result.inClass,
          reason: result.reason,
          checkedAt: result.checkedAt
        });

        const insertQuery = `
          INSERT INTO energy_event (
            device_id,
            hvac_id,
            room_id,
            event_type,
            status,
            detected_at,
            last_detected_at,
            state_id,
            observation_id,
            policy_id,
            in_class,
            evidence
          )
          VALUES (
            1, 1, 1,
            'ENERGY_LEAK',
            'OPEN',
            UTC_TIMESTAMP(6),
            UTC_TIMESTAMP(6),
            ?,
            NULL,
            ?,
            0,
            ?
          )
          ON DUPLICATE KEY UPDATE
            last_detected_at = UTC_TIMESTAMP(6),
            evidence = VALUES(evidence)
        `;

        db.query(
          insertQuery,
          [states[0].state_id, states[0].policy_id, evidence],
          (insertErr) => {

            if (insertErr) {
              console.error('에너지 누출 기록 실패:', insertErr);
              return;
            }

            console.log('[에너지 누출 의심] 이벤트 기록 갱신');
          }
        );
      });

    } else if (result.status === 'NO_LEAK_DETECTED') {
      // 누출 의심 조건이 해소되면 진행 중인 이벤트 종료
      const resolveQuery = `
        UPDATE energy_event
        SET status = 'RESOLVED',
            closed_at = UTC_TIMESTAMP(6),
            resolution_note = '센서 및 시간표 기준 누출 의심 조건 해결'
        WHERE device_id = 1
          AND event_type = 'ENERGY_LEAK'
          AND status IN ('OPEN', 'ACKNOWLEDGED')
      `;

      db.query(resolveQuery, (resolveErr, updateResult) => {

        if (resolveErr) {
          console.error('에너지 누출 이벤트 종료 실패:', resolveErr);
          return;
        }

        if (updateResult.affectedRows > 0) {
          console.log('[에너지 누출] 의심 상황 해소');
        }
      });
    }

  } catch (error) {
    console.error(
      '[에너지 누출 자동 확인 실패]',
      error.message
    );
  } finally {
    energyLeakCheckRunning = false;
  }

}, 15000);


/* EcoGuard 진행 중인 에너지 누출 알림 조회 */
app.get('/api/energy-events/active', requireLogin, (req, res) => {

  const query = `
    SELECT
      event_id,
      room_id,
      event_type,
      status,
      detected_at,
      last_detected_at,
      evidence
    FROM energy_event
    WHERE room_id = 1
      AND event_type = 'ENERGY_LEAK'
      AND status IN ('OPEN', 'ACKNOWLEDGED')
    ORDER BY detected_at DESC
  `;

  db.query(query, (err, rows) => {

    if (err) {
      console.error('에너지 누출 알림 조회 오류:', err);

      return res.status(500).json({
        success: false,
        message: '에너지 누출 알림 조회 실패'
      });
    }

    const events = rows.map(row => ({
      eventId: row.event_id,
      roomId: row.room_id,
      eventType: row.event_type,
      status: row.status,
      detectedAt: row.detected_at,
      lastDetectedAt: row.last_detected_at,
      evidence: typeof row.evidence === 'string'
        ? JSON.parse(row.evidence)
        : row.evidence
    }));

    return res.json({
      success: true,
      count: events.length,
      hasActiveLeak: events.length > 0,
      events
    });
  });
});


/* EcoGuard 에너지 누출 알림 확인 처리 */
app.patch('/api/energy-events/:eventId/acknowledge', requireLogin, requireTrustedOrigin, (req, res) => {
  // 관리자 PC에서 보낸 요청만 처리
  const remoteAddress = req.socket.remoteAddress;

  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress)) {
    return res.status(403).json({
      success: false,
      message: '로컬 PC에서만 알림을 처리할 수 있습니다.'
    });
  }

  const eventId = Number(req.params.eventId);

  if (!Number.isSafeInteger(eventId) || eventId <= 0) {
    return res.status(400).json({
      success: false,
      message: '올바르지 않은 이벤트 ID입니다.'
    });
  }

  const query = `
    UPDATE energy_event
    SET status = 'ACKNOWLEDGED'
    WHERE event_id = ?
      AND room_id = 1
      AND event_type = 'ENERGY_LEAK'
      AND status = 'OPEN'
  `;

  db.query(query, [eventId], (err, result) => {
    if (err) {
      console.error('에너지 누출 알림 확인 오류:', err);

      return res.status(500).json({
        success: false,
        message: '알림 확인 처리 실패'
      });
    }

    if (result.affectedRows === 0) {
      return res.status(409).json({
        success: false,
        message: '확인할 수 있는 진행 중 이벤트가 없습니다.'
      });
    }

    return res.json({
      success: true,
      eventId,
      status: 'ACKNOWLEDGED',
      message: '관리자가 에너지 누출 의심 알림을 확인했습니다.'
    });
  });
});

/* 기상청 선단동 실외 기온 조회 초단기실황 T1H / nx=63, ny=133= */
let outdoorTemperatureCache = null;

app.get('/api/weather/outdoor-temperature', requireLoginOrInternal, async (req, res) => {
  const serviceKey = process.env.KMA_SERVICE_KEY;

  if (!serviceKey) {
    return res.status(503).json({
      success: false,
      message: '기상청 API 인증키가 설정되지 않았습니다.'
    });
  }

  // 10분 이내 조회한 결과는 재사용
  if (
    outdoorTemperatureCache &&
    Date.now() - outdoorTemperatureCache.fetchedAt < 600000
  ) {
    return res.json({
      ...outdoorTemperatureCache.data,
      cached: true
    });
  }

  try {
    // 기상청 발표 시각은 한국 시간 기준
    // 매시 40분 이후 조회 가능한 실황 사용
    const nowKst = new Date(
      Date.now() + 9 * 60 * 60 * 1000
    );

    const baseKst = new Date(nowKst);

    if (nowKst.getUTCMinutes() < 40) {
      baseKst.setUTCHours(baseKst.getUTCHours() - 1);
    }

    const baseDate = [
      baseKst.getUTCFullYear(),
      String(baseKst.getUTCMonth() + 1).padStart(2, '0'),
      String(baseKst.getUTCDate()).padStart(2, '0')
    ].join('');

    const baseTime =
      String(baseKst.getUTCHours()).padStart(2, '0') + '00';

    const url = new URL(
      'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getUltraSrtNcst'
    );

    url.searchParams.set('serviceKey', serviceKey);
    url.searchParams.set('pageNo', '1');
    url.searchParams.set('numOfRows', '100');
    url.searchParams.set('dataType', 'JSON');
    url.searchParams.set('base_date', baseDate);
    url.searchParams.set('base_time', baseTime);
    url.searchParams.set('nx', '63');
    url.searchParams.set('ny', '133');

    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000)
    });

    if (!response.ok) {
      throw new Error(`기상청 HTTP ${response.status}`);
    }

    const data = await response.json();

    if (String(data.response?.header?.resultCode) !== '00') {
      throw new Error(
        data.response?.header?.resultMsg || '기상청 API 오류'
      );
    }

    const items = data.response?.body?.items?.item || [];

    const temperatureItem = items.find(
      item => item.category === 'T1H'
    );

    if (!temperatureItem) {
      throw new Error('기상청 기온(T1H) 데이터 없음');
    }

    const temperature = Number(temperatureItem.obsrValue);

    if (
      !Number.isFinite(temperature) ||
      temperature >= 900 ||
      temperature <= -900
    ) {
      throw new Error('기상청 기온 데이터가 유효하지 않습니다.');
    }

    const result = {
      success: true,
      location: '경기도 포천시 선단동',
      temperature,
      unit: '°C',
      observedDate: temperatureItem.baseDate,
      observedTime: temperatureItem.baseTime,
      source: 'KMA_ULTRA_SHORT_OBSERVATION',
      cached: false
    };

    outdoorTemperatureCache = {
      fetchedAt: Date.now(),
      data: result
    };

    return res.json(result);

  } catch (error) {
    console.error('기상청 실외 기온 조회 실패:', error.message);

    return res.status(502).json({
      success: false,
      message: '선단동 실외 기온을 조회할 수 없습니다.'
    });
  }
});

app.listen(port, () => {
  console.log(`EcoGuard 서버 실행: http://localhost:${port}`);
});