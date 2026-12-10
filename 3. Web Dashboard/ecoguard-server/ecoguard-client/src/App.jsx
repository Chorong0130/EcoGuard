import { useState, useEffect } from 'react';
import axios from 'axios';

function App() {
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [userId, setUserId] = useState('');
  const [userPassword, setUserPassword] = useState('');

  // 최초 접속 시 서버의 로그인 세션 확인
  const [authChecking, setAuthChecking] = useState(true);

  useEffect(() => {
    let active = true;

    const checkLoginSession = async () => {
      try {
        const response = await axios.get('/api/auth/me');

        if (active) {
          setIsLoggedIn(response.data.authenticated === true);
        }
      } catch (error) {
        if (active) {
          setIsLoggedIn(false);
        }
      } finally {
        if (active) {
          setAuthChecking(false);
        }
      }
    };

    checkLoginSession();

    return () => {
      active = false;
    };
  }, []);


  // 화면 및 센서 데이터 상태 관리
  const [sensorData, setSensorData] = useState(null);
  const [ventData, setVentData] = useState(null);
  const [occupancyData, setOccupancyData] = useState(null);
  const [pirData, setPirData] = useState(null);
  const [mpuData, setMpuData] = useState(null);
  const [eventLogs, setEventLogs] = useState([]);
  // MySQL에 기록된 현재 진행 중인 에너지 누출 알림
  const [activeEnergyEvents, setActiveEnergyEvents] = useState([]);
  const [energyAlertError, setEnergyAlertError] = useState(false);
  const [temperatureWarning, setTemperatureWarning] = useState(null);
  const [outdoorTemperature, setOutdoorTemperature] = useState(null);
  const [lastWarningType, setLastWarningType] = useState(null);
  const [rooms, setRooms] = useState([]);
  const [activeTab, setActiveTab] = useState('main'); 

  // 필터 상태
  const [selectedBuilding, setSelectedBuilding] = useState('');
  const [selectedFloor, setSelectedFloor] = useState('');
  const [selectedRoom, setSelectedRoom] = useState('');

  // 메인화면에서 체크박스로 선택된 강의실 ID 목록 관리
  const [checkedRoomIds, setCheckedRoomIds] = useState([]);

  // 에너지 통계 차트 양식 상태 ('count' 감지횟수, 'kwh' 절감 kWh, 'price' 예상 절감금액)

  const [savingsStats, setSavingsStats] = useState(null);

  // 예상 절감량 미리보기
  const [savingsPreview, setSavingsPreview] = useState(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');

  const [savingsError, setSavingsError] = useState('');
  const [chartType, setChartType] = useState('kwh');
  const [isChartDropdownOpen, setIsChartDropdownOpen] = useState(false);

  // 모달 상태 관리 ('none', 'leak', 'overcool', 'shutdown', 'alert_select', 'sensor_test', 'temp_confirm')
  const [modalType, setModalType] = useState('none');
  const [isSignalSent, setIsSignalSent] = useState(false);
  const [pendingAction, setPendingAction] = useState(''); // 'up' 또는 'down'

  // 로그인 성공 시 백엔드에서 강의실 데이터 불러오기
  useEffect(() => {
    if (isLoggedIn) {
      axios.get('/api/rooms')
        .then(response => {
          setRooms(response.data);
        })
        .catch(error => {
          console.error('데이터를 불러오지 못했습니다:', error);
        });
    }
  }, [isLoggedIn]);

  // MySQL 최신 온습도 데이터를 5초마다 자동 조회
  useEffect(() => {
    if (!isLoggedIn) return;

    let isActive = true;

    const fetchSensorData = async () => {
      try {
        const response = await axios.get('/api/sensors/latest');

        if (isActive) {
          setSensorData(response.data);

          console.log(
            '온습도 자동 갱신:',
            response.data.temperature,
            response.data.humidity
          );
        }
      } catch (error) {
        console.error('센서 데이터 조회 실패:', error);
      }
    };

    // 로그인 직후 한 번 조회
    fetchSensorData();

    // 이후 5초마다 자동 조회
    const interval = setInterval(fetchSensorData, 5000);

    // 로그아웃하거나 화면이 종료될 때 반복 조회 중지
    return () => {
      isActive = false;
      clearInterval(interval);
    };

  }, [isLoggedIn]);

  // 송풍구 DHT22 센서 데이터 10초마다 조회
  useEffect(() => {
    if (!isLoggedIn) {
      setVentData(null);
      return;
    }

    let active = true;

    const fetchVentData = async () => {
      try {
        const response = await axios.get(
          '/api/sensors/latest',
          {
            params: {
              sensorCode: 'DHT22-VENT'
            }
          }
        );

        if (active) {
          setVentData(
            response.data.success ? response.data : null
          );
        }
      } catch (error) {
        console.error('송풍구 센서 조회 실패:', error);

        if (active) {
          setVentData(null);
        }
      }
    };

    fetchVentData();

    const interval = setInterval(
      fetchVentData,
      10000
    );

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [isLoggedIn]);

// PIR + YOLO 통합 재실 상태 5초마다 자동 조회
useEffect(() => {
  if (!isLoggedIn) {
    setOccupancyData(null);
    return;
  }

  let isActive = true;

  const fetchOccupancy = async () => {
    try {
      const response = await axios.get('/api/occupancy/status');

      if (isActive) {
        setOccupancyData(
          response.data.success ? response.data : null
        );
      }
    } catch (error) {
      console.error('재실 상태 조회 실패:', error);

      if (isActive) {
        setOccupancyData(null);
      }
    }
  };

  fetchOccupancy();

  const interval = setInterval(fetchOccupancy, 5000);

  return () => {
    isActive = false;
    clearInterval(interval);
  };
}, [isLoggedIn]);

  // PIR 4개 센서의 실제 수신 상태 조회
  useEffect(() => {
    if (!isLoggedIn) {
      setPirData(null);
      return;
    }

    let isActive = true;

    const fetchPirStatus = async () => {
      try {
        const response = await axios.get('/api/pir/status');

        if (isActive) {
          setPirData(response.data.success ? response.data : null);
        }
      } catch (error) {
        console.error('PIR 센서 상태 조회 실패:', error);

        if (isActive) {
          setPirData(null);
        }
      }
    };

    fetchPirStatus();

    const interval = setInterval(fetchPirStatus, 5000);

    return () => {
      isActive = false;
      clearInterval(interval);
    };
  }, [isLoggedIn]);

  // MPU6050 최신 수신 상태 5초마다 조회
  useEffect(() => {
    if (!isLoggedIn) {
      setMpuData(null);
      return;
    }

    let isActive = true;

    const fetchMpuStatus = async () => {
      try {
        const response = await axios.get('/api/mpu6050/status');

        if (isActive) {
          setMpuData(
            response.data.success ? response.data : null
          );
        }
      } catch (error) {
        console.error('MPU6050 상태 조회 실패:', error);

        if (isActive) {
          setMpuData(null);
        }
      }
    };

    fetchMpuStatus();

    const interval = setInterval(fetchMpuStatus, 5000);

    return () => {
      isActive = false;
      clearInterval(interval);
    };
  }, [isLoggedIn]);

  // MySQL 실제 이벤트 로그 5초마다 조회
  useEffect(() => {
    if (!isLoggedIn) {
      setEventLogs([]);
      return;
    }

    let isActive = true;

    const fetchEventLogs = async () => {
      try {
        const response = await axios.get('/api/logs');

        if (isActive) {
          setEventLogs(
            response.data.success ? response.data.logs : []
          );
        }
      } catch (error) {
        console.error('이벤트 로그 조회 실패:', error);

        if (isActive) {
          setEventLogs([]);
        }
      }
    };

    fetchEventLogs();

    const interval = setInterval(fetchEventLogs, 5000);

    return () => {
      isActive = false;
      clearInterval(interval);
    };
  }, [isLoggedIn]);

  // 실제 MySQL 에너지 누출 알림을 15초마다 조회
  useEffect(() => {
    if (!isLoggedIn) {
      setActiveEnergyEvents([]);
      setEnergyAlertError(false);
      return;
    }

    let active = true;

    const fetchEnergyAlerts = async () => {
      try {
        const response = await axios.get('/api/energy-events/active');

        if (!active) return;

        if (response.data.success) {
          setActiveEnergyEvents(response.data.events || []);
          setEnergyAlertError(false);
        } else {
          setEnergyAlertError(true);
        }
      } catch (error) {
        console.error('에너지 누출 알림 조회 실패:', error);

        if (active) {
          setEnergyAlertError(true);
        }
      }
    };

    fetchEnergyAlerts();

    const interval = setInterval(fetchEnergyAlerts, 15000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [isLoggedIn]);

  // 과냉(난)방 경고창에서 선단동 실외 기온 조회
  useEffect(() => {
    if (!isLoggedIn || modalType !== 'overcool') return;

    let active = true;

    const fetchOutdoorTemperature = async () => {
      try {
        const response = await axios.get(
          '/api/weather/outdoor-temperature'
        );

        if (active) {
          setOutdoorTemperature(
            response.data.success
              ? response.data.temperature
              : null
          );
        }
      } catch (error) {
        console.error('실외 기온 조회 실패:', error);

        if (active) {
          setOutdoorTemperature(null);
        }
      }
    };

    setOutdoorTemperature(null);
    fetchOutdoorTemperature();

    const interval = setInterval(fetchOutdoorTemperature, 600000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [isLoggedIn, modalType]);

  // 실내 온도 기반 과냉방·과난방 의심 자동 감지
  useEffect(() => {
    if (!isLoggedIn) return;

    let active = true;

    const checkTemperature = async () => {
      try {
        const response = await axios.get('/api/temperature/warning');
        if (!active) return;

        const data = response.data;
        if (!data.success) return;

        if (
          data.status === 'POSSIBLE_OVERCOOLING' ||
          data.status === 'POSSIBLE_OVERHEATING'
        ) {
          setTemperatureWarning(data);
          setLastWarningType(previous => {
            if (previous !== data.status) {
              setModalType(current =>
                current === 'none' ? 'overcool' : current
              );
            }
            return data.status;
          });
        } else {
          setLastWarningType(null);
          setTemperatureWarning(null);
        }
      } catch (error) {
        console.error('온도 자동 감지 오류:', error);
      }
    };

    checkTemperature();
    const interval = setInterval(checkTemperature, 5000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [isLoggedIn]);

  // 선택한 강의실의 실제 에너지 통계 조회
  useEffect(() => {
    if (!isLoggedIn || activeTab !== 'stats') return;

    const room = rooms.find(
      room => room.room_name === selectedRoom
    );

    if (!selectedBuilding || !selectedFloor || !room) {
      setSavingsStats(null);
      setSavingsError('');
      return;
    }

    let active = true;

    setSavingsStats(null);
    setSavingsError('');

    const fetchSavingsStats = async () => {
      try {
        const response = await axios.get('/api/savings/stats', {
          params: {
            roomId: Number(room.room_id)
          }
        });

        if (active) {
          setSavingsStats(response.data);
          setSavingsError('');
        }
      } catch (error) {
        console.error('에너지 통계 조회 실패:', error);

        if (active) {
          setSavingsStats(null);
          setSavingsError('에너지 통계 데이터를 불러올 수 없습니다.');
        }
      }
    };

    fetchSavingsStats();

    return () => {
      active = false;
    };
  }, [
    isLoggedIn,
    activeTab,
    selectedBuilding,
    selectedFloor,
    selectedRoom,
    rooms
  ]);

  // 다음 수업까지의 예상 절감량 미리보기
  const handleSavingsPreview = async () => {
    const room = rooms.find(
      room => room.room_name === selectedRoom
    );

    if (!room || Number(room.room_id) !== 1) {
      setPreviewError('현재 B410 강의실만 지원합니다.');
      setSavingsPreview(null);
      return;
    }

    setIsPreviewLoading(true);
    setPreviewError('');
    setSavingsPreview(null);

    try {
      const response = await axios.get('/api/savings/preview', {
        params: {
          roomId: Number(room.room_id)
        }
      });

      setSavingsPreview(response.data);
    } catch (error) {
      console.error('예상 절감량 미리보기 실패:', error);
      setPreviewError(
        error.response?.data?.message ||
        '예상 절감량을 계산하지 못했습니다.'
      );
    } finally {
      setIsPreviewLoading(false);
    }
  };

  // 로그아웃 버튼 누를 때
  const handleLogout = async () => {
    try {
      const response = await axios.post('/api/logout', {});

      if (response.data.success) {
        setIsLoggedIn(false);
        setUserId('');
        setUserPassword('');
        setActiveTab('main');
        setModalType('none');
      }
    } catch (error) {
      console.error('로그아웃 실패:', error);
      alert('로그아웃에 실패했습니다. 다시 시도해주세요.');
    }
  };

  // 로그인 버튼 누를 때
  const handleLogin = async (e) => {
    e.preventDefault();

    try {
      const response = await axios.post('/api/login', {
        username: userId,
        password: userPassword
      });

      if (response.data.success) {
        setIsLoggedIn(true);
      }
    } catch (error) {
      alert('아이디 또는 비밀번호가 올바르지 않습니다!');
      console.error('로그인 실패:', error);
    }
  };

  // 메인화면 필터링 로직
  const filteredRooms = rooms.filter(room => {
    if (!selectedBuilding || !selectedFloor) return false;
    return true; 
  });

  // 체크박스 토글 핸들러
  const handleCheckboxChange = (roomId) => {
    if (checkedRoomIds.includes(roomId)) {
      setCheckedRoomIds(checkedRoomIds.filter(id => id !== roomId));
    } else {
      setCheckedRoomIds([...checkedRoomIds, roomId]);
    }
  };

  // 실제 에너지 누출 이벤트 관리자 확인
  const handleAcknowledgeEnergyEvent = async (eventId) => {
    try {
      const response = await axios.patch(
        `/api/energy-events/${eventId}/acknowledge`
      );

      if (response.data.success) {
        setActiveEnergyEvents(previous =>
          previous.map(event =>
            event.eventId === eventId
              ? { ...event, status: 'ACKNOWLEDGED' }
              : event
          )
        );
      }
    } catch (error) {
      console.error('에너지 누출 알림 확인 실패:', error);
      alert(
        error.response?.data?.message ||
        '알림 확인 처리에 실패했습니다.'
      );
    }
  };

  // 라즈베리파이 IR 전원 차단 명령 요청
  const sendPowerOffCommand = async () => {
    try {
      const response = await axios.post('/api/ir/command', {
        command: 'POWER_OFF'
      });

      if (response.data.success) {
        setIsSignalSent(true);
        alert('IR 신호 송신을 완료했습니다.');
      }
    } catch (error) {
      console.error('IR 전원 차단 요청 실패:', error);
      alert(
        error.response?.status === 409
          ? '최근 전원 신호가 송신되어 5분 이내 재송신을 차단했습니다.'
          : error.response?.data?.message ||
            '전원 차단 명령 전달에 실패했습니다.'
      );
    }
  };

  // 라즈베리파이 IR 온도 조절 명령 요청
  const sendTemperatureCommand = async () => {
    const command =
      pendingAction === 'up' ? 'TEMP_UP' : 'TEMP_DOWN';

    try {
      const response = await axios.post('/api/ir/command', {
        command
      });

      if (response.data.success) {
        setIsSignalSent(true);

        alert('IR 신호 송신 완료');
      }
    } catch (error) {
      console.error('IR 온도 조절 요청 실패:', error);
      alert('온도 조절 명령 전달에 실패했습니다.');
    }
  };

  // 상단 '선택 기기 전원 차단' 버튼 클릭 시 처리
  const handleGlobalShutdownClick = () => {
    if (activeTab === 'main') {
      if (checkedRoomIds.length === 0) {
        setModalType('alert_select');
        return;
      }
    } else if (activeTab === 'stats') {
      if (!selectedBuilding || !selectedFloor || !selectedRoom) {
        setModalType('alert_select');
        return;
      }
    } else if (activeTab === 'logs') {
      if (!selectedBuilding || !selectedFloor || !selectedRoom) {
        setModalType('alert_select');
        return;
      }
    }
    setModalType('shutdown');
    setIsSignalSent(false);
  };

  // 센서 상태 확인 버튼 처리
  const handleSensorTestClick = () => {
    if (activeTab === 'main') {
      if (checkedRoomIds.length === 0) {
        setModalType('alert_select');
        return;
      }
    } else if (activeTab === 'stats') {
      if (!selectedBuilding || !selectedFloor || !selectedRoom) {
        setModalType('alert_select');
        return;
      }
    } else if (activeTab === 'logs') {
      if (!selectedBuilding || !selectedFloor || !selectedRoom) {
        setModalType('alert_select');
        return;
      }
    }
    setModalType('sensor_test');
  };

  // 현재 경고창에 띄울 대상 강의실 이름 결정
  const getCurrentTargetRoomName = () => {
    if (activeTab === 'main' && checkedRoomIds.length > 0) {
      const found = rooms.find(r => r.room_id === checkedRoomIds[0]);
      if (found) return found.room_name;
    }
    if ((activeTab === 'stats' || activeTab === 'logs') && selectedRoom) {
      return selectedRoom;
    }
    if (checkedRoomIds.length > 0) {
      const found = rooms.find(r => r.room_id === checkedRoomIds[0]);
      if (found) return found.room_name;
    }
    if (selectedRoom) return selectedRoom;
    return rooms.length > 0 ? rooms[0].room_name : 'B410_프로그램실실습';
  };

  // 공대B410_프로그램실습실 혼잡도 계산
  const ROOM_CAPACITY = 32;

  const detectedPersonCount =
    occupancyData?.cameraFresh === true &&
    Number.isInteger(occupancyData.personCount) &&
    occupancyData.personCount >= 0
      ? occupancyData.personCount
      : null;

  const occupancyPercent =
    detectedPersonCount !== null
      ? Math.round((detectedPersonCount / ROOM_CAPACITY) * 100)
      : null;

  const congestionLevel =
    detectedPersonCount === null
      ? '확인 불가'
      : detectedPersonCount <= 15
      ? '낮음'
      : detectedPersonCount <= 32
      ? '보통'
      : '높음';

    if (authChecking) {
    return <div>로그인 상태 확인 중...</div>;
  }

  // 로그인 전 화면
  if (!isLoggedIn) {
    return (
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        height: '100vh',
        backgroundColor: '#f8f9fa',
        margin: 0,
        fontFamily: 'sans-serif'
      }}>
        <div style={{
          width: '900px',
          height: '550px',
          backgroundColor: '#ffffff',
          borderRadius: '24px',
          boxShadow: '0 4px 20px rgba(0,0,0,0.05), inset 0 0 0 1px #e5e8eb',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center'
        }}>
          <h1 style={{ color: '#2d6a4f', fontSize: '32px', marginBottom: '30px', fontWeight: 'bold' }}>
            EcoGuard
          </h1>
          
          <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '220px' }}>
            <input 
              type="text" 
              placeholder="아이디" 
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              style={{
                padding: '10px 14px',
                borderRadius: '8px',
                border: '1px solid #d1d5db',
                outline: 'none',
                fontSize: '14px'
              }}
            />
            <input 
              type="password" 
              placeholder="비밀번호" 
              value={userPassword}
              onChange={(e) => setUserPassword(e.target.value)}
              style={{
                padding: '10px 14px',
                borderRadius: '8px',
                border: '1px solid #d1d5db',
                outline: 'none',
                fontSize: '14px'
              }}
            />
            <button 
              type="submit"
              style={{
                marginTop: '5px',
                padding: '10px',
                backgroundColor: '#ffffff',
                border: '1px solid #d1d5db',
                borderRadius: '8px',
                cursor: 'pointer',
                fontWeight: 'bold',
                color: '#374151'
              }}
            >
              Login
            </button>
          </form>
        </div>
      </div>
    );
  }

  // 로그인 후 화면
  return (
    <div style={{ padding: '30px 50px', fontFamily: 'sans-serif', backgroundColor: '#f8f9fa', minHeight: '100vh', boxSizing: 'border-box', position: 'relative' }}>
      
      {/* 상단 헤더 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '25px' }}>
        <h2 style={{ color: '#2d6a4f', margin: 0, fontSize: '24px', fontWeight: 'bold' }}>EcoGuard</h2>
        <button 
          onClick={handleLogout}
          style={{ padding: '8px 18px', borderRadius: '8px', border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontSize: '14px', color: '#374151' }}
        >
          로그아웃
        </button>
      </div>

      {/* 네비게이션 탭 메뉴 */}
      <div style={{ display: 'flex', gap: '10px', marginBottom: '20px' }}>
        <button 
          onClick={() => setActiveTab('main')}
          style={{ 
            padding: '8px 18px', 
            borderRadius: '8px', 
            border: activeTab === 'main' ? '1px solid #2d6a4f' : '1px solid #d1d5db', 
            background: activeTab === 'main' ? '#2d6a4f' : '#fff', 
            color: activeTab === 'main' ? '#fff' : '#374151', 
            cursor: 'pointer', 
            fontWeight: '500' 
          }}
        >
          메인화면
        </button>
        <button 
          onClick={() => setActiveTab('stats')}
          style={{ 
            padding: '8px 18px', 
            borderRadius: '8px', 
            border: activeTab === 'stats' ? '1px solid #2d6a4f' : '1px solid #d1d5db', 
            background: activeTab === 'stats' ? '#2d6a4f' : '#fff', 
            color: activeTab === 'stats' ? '#fff' : '#374151', 
            cursor: 'pointer', 
            fontWeight: '500' 
          }}
        >
          에너지 통계
        </button>
        <button 
          onClick={() => setActiveTab('logs')}
          style={{ 
            padding: '8px 18px', 
            borderRadius: '8px', 
            border: activeTab === 'logs' ? '1px solid #2d6a4f' : '1px solid #d1d5db', 
            background: activeTab === 'logs' ? '#2d6a4f' : '#fff', 
            color: activeTab === 'logs' ? '#fff' : '#374151', 
            cursor: 'pointer', 
            fontWeight: '500' 
          }}
        >
          로그
        </button>
        <button 
          onClick={handleGlobalShutdownClick}
          style={{ 
            padding: '8px 18px', 
            borderRadius: '8px', 
            border: '1px solid #d1d5db', 
            background: '#fff', 
            color: '#374151', 
            cursor: 'pointer', 
            fontWeight: '500' 
          }}
        >
          선택 기기 전원 차단
        </button>
        <button 
          onClick={handleSensorTestClick}
          style={{ 
            padding: '8px 18px', 
            borderRadius: '8px', 
            border: '1px solid #d1d5db', 
            background: '#fff', 
            color: '#374151', 
            cursor: 'pointer', 
            fontWeight: '500' 
          }}
        >
          선택 기기 센서 테스트
        </button>
      </div>

      
      {/* 실제 MySQL 에너지 누출 알림 */}
      {activeEnergyEvents.length > 0 && (
        <div style={{
          backgroundColor: '#fff7ed',
          border: '1px solid #fdba74',
          borderRadius: '12px',
          padding: '18px 22px',
          marginBottom: '20px'
        }}>
          <div style={{
            fontSize: '17px',
            fontWeight: 'bold',
            color: '#9a3412',
            marginBottom: '10px'
          }}>
            ⚠️ 에너지 누출 의심 알림 ({activeEnergyEvents.length}건)
          </div>

          {activeEnergyEvents.map(event => {
            const room = rooms.find(
              item => Number(item.room_id) === Number(event.roomId)
            );

            return (
              <div key={event.eventId} style={{
                padding: '12px 0',
                borderTop: '1px solid #fed7aa',
                color: '#7c2d12',
                fontSize: '14px'
              }}>
                <div style={{ fontWeight: 'bold' }}>
                  {room?.room_name || `강의실 ${event.roomId}`}
                </div>

                <div style={{ marginTop: '5px' }}>
                  감지 시각: {
                    new Date(event.detectedAt).toLocaleString('ko-KR', {
                      timeZone: 'Asia/Seoul'
                    })
                  }
                </div>

                <div style={{ marginTop: '5px' }}>
                  {event.evidence?.reason ||
                    '센서 데이터 기준 에너지 누출 의심'}
                </div>

                <button
                  onClick={() => {
                    setSelectedBuilding('이공학3관');
                    setSelectedFloor('4');
                    if (room) setSelectedRoom(room.room_name);
                    setActiveTab('logs');
                  }}
                  style={{
                    marginTop: '12px',
                    padding: '8px 14px',
                    backgroundColor: '#9a3412',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '7px',
                    cursor: 'pointer'
                  }}
                >
                  이벤트 로그 확인
                </button>

                
                <button
                  onClick={() => {
                    setSelectedBuilding('이공학3관');
                    setSelectedFloor('4');

                    if (room) {
                      setSelectedRoom(room.room_name);
                    }

                    setModalType('leak');
                    setIsSignalSent(false);
                  }}
                  style={{
                    marginTop: '12px',
                    marginLeft: '10px',
                    padding: '8px 14px',
                    backgroundColor: '#2d6a4f',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '7px',
                    cursor: 'pointer'
                  }}
                >
                  전원 차단 확인
                </button>

                
                {event.status === 'OPEN' ? (
                  <button
                    onClick={() => handleAcknowledgeEnergyEvent(event.eventId)}
                    style={{
                      marginTop: '12px',
                      marginLeft: '10px',
                      padding: '8px 14px',
                      backgroundColor: '#fff',
                      color: '#9a3412',
                      border: '1px solid #9a3412',
                      borderRadius: '7px',
                      cursor: 'pointer'
                    }}
                  >
                    알림 확인
                  </button>
                ) : (
                  <span style={{
                    display: 'inline-block',
                    marginLeft: '12px',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    color: '#2d6a4f'
                  }}>
                    관리자 확인 완료
                  </span>
                )}


              </div>
            );
          })}
        </div>
      )}

      {energyAlertError && (
        <div style={{
          padding: '12px 16px',
          marginBottom: '20px',
          backgroundColor: '#fef2f2',
          borderRadius: '8px',
          color: '#b91c1c',
          fontSize: '13px'
        }}>
          에너지 누출 알림 서버에 연결할 수 없습니다.
          현재 알림 상태가 최신 정보가 아닐 수 있습니다.
        </div>
      )}


      {/* 테스트용 경고창 열기 버튼들 */}
      <div style={{ display: 'flex', gap: '10px', marginBottom: '20px' }}>
        <button onClick={() => { setModalType('leak'); setIsSignalSent(false); }} style={{ padding: '6px 12px', fontSize: '12px', background: '#e6f4ea', border: '1px solid #137333', color: '#137333', borderRadius: '6px', cursor: 'pointer' }}>
          에너지 누출 경고 예시 확인하기
        </button>
        <button onClick={() => { setModalType('overcool'); setIsSignalSent(false); }} style={{ padding: '6px 12px', fontSize: '12px', background: '#fef7e0', border: '1px solid #f9ab00', color: '#b06000', borderRadius: '6px', cursor: 'pointer' }}>
          과냉(난)방 경고 예시 확인하기
        </button>
      </div>

      {/* 메인화면 */}
      {activeTab === 'main' && (
        <>
          <div style={{ display: 'flex', gap: '15px', marginBottom: '25px' }}>
            <select 
              value={selectedBuilding} 
              onChange={(e) => setSelectedBuilding(e.target.value)}
              style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #d1d5db', background: '#fff', fontSize: '14px', color: '#374151', cursor: 'pointer', width: '140px' }}
            >
              <option value="">건물 선택</option>
              <option value="이공학3관">이공학3관</option>
            </select>

            <select 
              value={selectedFloor} 
              onChange={(e) => setSelectedFloor(e.target.value)}
              style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #d1d5db', background: '#fff', fontSize: '14px', color: '#374151', cursor: 'pointer', width: '140px' }}
            >
              <option value="">층수 선택</option>
              <option value="4">4층</option>
            </select>
          </div>

          <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap' }}>
            {filteredRooms.length === 0 ? (
              <p style={{ color: '#6b7280', fontSize: '14px' }}>건물과 층수를 선택해주세요.</p>
            ) : (
              filteredRooms.map(room => (
                <div key={room.room_id} style={{
                  width: '220px',
                  background: '#fff',
                  borderRadius: '12px',
                  border: '1px solid #e5e8eb',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.02)',
                  overflow: 'hidden'
                }}>
                  <div style={{ padding: '14px 16px', borderBottom: '1px solid #e5e8eb', fontSize: '14px', fontWeight: 'bold', color: '#1f2937' }}>
                    {room.room_name}
                  </div>

                  
                    {/* 실내 온습도 표시 */}
                  <div style={{
                    padding: '12px 16px',
                    backgroundColor: '#f8faf9',
                    borderBottom: '1px solid #e5e8eb'
                  }}>
                    <div style={{
                      fontSize: '11px',
                      color: '#6b7280',
                      marginBottom: '8px'
                    }}>
                      실내 온습도
                    </div>

                    <div style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: '8px'
                    }}>
                      <span style={{ fontSize: '14px', color: '#1f2937' }}>
                        온도 {room.room_id === 1 && sensorData
                          ? `${sensorData.temperature}°C`
                          : '--°C'}
                      </span>

                      <span style={{ fontSize: '14px', color: '#1f2937' }}>
                        습도 {room.room_id === 1 && sensorData
                          ? `${sensorData.humidity}%`
                          : '--%'}
                      </span>
                    </div>
                  </div>

                  
                  <div style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <input 
                        type="checkbox" 
                        checked={checkedRoomIds.includes(room.room_id)}
                        onChange={() => handleCheckboxChange(room.room_id)}
                        style={{ width: '16px', height: '16px', cursor: 'pointer' }} 
                      />
                      
<span style={{
  fontSize: '12px',
  color: '#4b5563',
  lineHeight: '1.8'
}}>
  {room.room_id !== 1 ? (
    '재실 정보 없음'
  ) : (
    <>
      <strong>
        {occupancyData?.status === 'OCCUPIED'
          ? '재실 중'
          : occupancyData?.status === 'POSSIBLY_EMPTY'
          ? '무인 가능성'
          : '판단 불가'}
      </strong>

      <div>
        YOLO 감지: {
          occupancyData?.personCount != null
            ? `${occupancyData.personCount}명`
            : '확인 불가'
        }
      </div>

      <div>
        PIR: {
          pirData?.status === 'MOTION_DETECTED'
            ? '최근 10분 내 움직임 감지'
            : occupancyData?.pirStatus === 'WITHIN_10MIN'
            ? '최근 10분 내 움직임 감지'
            : occupancyData?.pirStatus === 'NO_MOTION_10MIN'
            ? '10분간 움직임 없음'
            : pirData?.status === 'NO_MOTION'
            ? '현재 움직임 없음 (10분 미검증)'
            : '확인 불가'
        }
      </div>

      <div>
        센서 수집: {
          occupancyData?.collectionContinuous === true
            ? '정상'
            : '확인 필요'
        }
      </div>
    </>
  )}
</span>

                    </div>
                    <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#facc15' }}></span>
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      )}

      {/* 에너지 통계 */}
      {activeTab === 'stats' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '25px' }}>
            <div style={{ display: 'flex', gap: '15px' }}>
              <select 
                value={selectedBuilding} 
                onChange={(e) => setSelectedBuilding(e.target.value)}
                style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #d1d5db', background: '#fff', fontSize: '14px', color: '#374151', cursor: 'pointer', width: '140px' }}
              >
                <option value="">건물 선택</option>
                <option value="이공학3관">이공학3관</option>
              </select>

              <select 
                value={selectedFloor} 
                onChange={(e) => setSelectedFloor(e.target.value)}
                style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #d1d5db', background: '#fff', fontSize: '14px', color: '#374151', cursor: 'pointer', width: '140px' }}
              >
                <option value="">층수 선택</option>
                <option value="4">4층</option>
              </select>

              <select 
                value={selectedRoom} 
                onChange={(e) => setSelectedRoom(e.target.value)}
                style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #d1d5db', background: '#fff', fontSize: '14px', color: '#374151', cursor: 'pointer', width: '140px' }}
              >
                <option value="">강의실 선택</option>
                {rooms.map(room => (
                  <option key={room.room_id} value={room.room_name}>{room.room_name}</option>
                ))}
              </select>
            </div>

            {/* 차트 출력 양식 드롭다운 버튼 */}
            <div style={{ position: 'relative' }}>
              <button 
                onClick={() => setIsChartDropdownOpen(!isChartDropdownOpen)}
                style={{ padding: '8px 16px', borderRadius: '8px', border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontSize: '14px', color: '#374151', fontWeight: '500' }}
              >
                차트 출력 양식 ▾
              </button>
              {isChartDropdownOpen && (
                <div style={{ position: 'absolute', right: 0, top: '40px', background: '#fff', border: '1px solid #d1d5db', borderRadius: '8px', boxShadow: '0 4px 12px rgba(0,0,0,0.05)', zIndex: 10, width: '150px' }}>
                  <div onClick={() => { setChartType('count'); setIsChartDropdownOpen(false); }} style={{ padding: '10px 14px', cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid #f3f4f6' }}>감지 횟수</div>
                  <div onClick={() => { setChartType('kwh'); setIsChartDropdownOpen(false); }} style={{ padding: '10px 14px', cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid #f3f4f6' }}>절감 kWh</div>
                  <div onClick={() => { setChartType('price'); setIsChartDropdownOpen(false); }} style={{ padding: '10px 14px', cursor: 'pointer', fontSize: '13px' }}>예상 절감금액</div>
                </div>
              )}
            </div>
          </div>

          <div style={{ marginBottom: '25px' }}>
            <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#111827', margin: '0 0 8px 0' }}>에너지 통계</h1>
            <p style={{ fontSize: '14px', color: '#6b7280', margin: 0 }}>선택한 공간의 감지 현황과 에너지 절감 효과를 확인하세요.</p>
            
          <div style={{ marginTop: '15px' }}>
            <button
              onClick={handleSavingsPreview}
              disabled={
                isPreviewLoading ||
                !selectedBuilding ||
                !selectedFloor ||
                !selectedRoom
              }
              style={{
                padding: '10px 18px',
                backgroundColor: '#2d6a4f',
                color: '#fff',
                border: 'none',
                borderRadius: '8px',
                cursor: isPreviewLoading ? 'wait' : 'pointer',
                fontSize: '14px',
                fontWeight: '500',
                opacity: isPreviewLoading ? 0.6 : 1
              }}
            >
              {isPreviewLoading
                ? '계산 중...'
                : '예상 절감량 미리보기'}
            </button>
          </div>

          </div>

            {/* 예상 절감량 미리보기 결과 */}
            {previewError && (
              <div style={{
                padding: '14px',
                marginBottom: '20px',
                backgroundColor: '#fef2f2',
                color: '#b91c1c',
                borderRadius: '8px'
              }}>
                {previewError}
              </div>
            )}

            {savingsPreview && (
              <div style={{
                backgroundColor: '#fff',
                border: '1px solid #d1d5db',
                borderRadius: '12px',
                padding: '24px',
                marginBottom: '24px'
              }}>
                <h3 style={{
                  color: '#2d6a4f',
                  marginTop: 0
                }}>
                  예상 에너지 절감량 미리보기
                </h3>

                {savingsPreview.canEstimateSavings ? (
                  <>
                    <p>
                      전원 차단 가정 시각: {' '}
                      <strong>
                        {new Date(savingsPreview.stopAt).toLocaleString('ko-KR')}
                      </strong>
                    </p>

                    <p>
                      다음 수업: {' '}
                      <strong>
                        {savingsPreview.nextClass.title}
                      </strong>
                    </p>

                    <p>
                      다음 수업 시작: {' '}
                      <strong>
                        {new Date(
                          savingsPreview.nextClass.startsAt
                        ).toLocaleString('ko-KR')}
                      </strong>
                    </p>

                    <p>
                      예상 미가동 시간: {' '}
                      <strong>
                        {savingsPreview.idleHours.toFixed(2)}시간
                      </strong>
                    </p>

                    <div style={{
                      display: 'flex',
                      gap: '20px',
                      marginTop: '20px'
                    }}>
                      <div style={{
                        flex: 1,
                        padding: '18px',
                        backgroundColor: '#f0f7f2',
                        borderRadius: '10px'
                      }}>
                        <div style={{
                          fontSize: '13px',
                          color: '#6b7280'
                        }}>
                          예상 절감량
                        </div>

                        <div style={{
                          fontSize: '24px',
                          fontWeight: 'bold',
                          color: '#2d6a4f'
                        }}>
                          {savingsPreview.savedKwh.toFixed(3)} kWh
                        </div>
                      </div>

                      <div style={{
                        flex: 1,
                        padding: '18px',
                        backgroundColor: '#f0f7f2',
                        borderRadius: '10px'
                      }}>
                        <div style={{
                          fontSize: '13px',
                          color: '#6b7280'
                        }}>
                          예상 절감 금액
                        </div>

                        <div style={{
                          fontSize: '24px',
                          fontWeight: 'bold',
                          color: '#2d6a4f'
                        }}>
                          {savingsPreview.estimatedCost.toLocaleString(
                            'ko-KR',
                            { maximumFractionDigits: 2 }
                          )}원
                        </div>
                      </div>
                    </div>

                    <p style={{
                      fontSize: '12px',
                      color: '#9ca3af',
                      marginTop: '16px'
                    }}>
                      ** IR 송신 성공으로 에어컨이 꺼졌다고 가정한 예상 절감 효과입니다. 실제 전력 측정값이 아니며,
                      미리보기 결과는 실제 절감 실적에 포함되지 않습니다.
                    </p>
                  </>
                ) : (
                  <p style={{ color: '#6b7280' }}>
                    {savingsPreview.reason ||
                      '현재 시간대에는 예상 절감량을 계산할 수 없습니다.'}
                  </p>
                )}
              </div>
            )}


          {(!selectedBuilding || !selectedFloor || !selectedRoom) ? (
            <div style={{ padding: '40px', background: '#fff', borderRadius: '16px', border: '1px solid #e5e8eb', textAlign: 'center', color: '#6b7280', fontSize: '15px' }}>
              건물과 층수, 강의실을 선택해주세요.
            </div>
          ) : (
            <div style={{ display: 'flex', gap: '25px' }}>
              <div style={{ width: '320px', background: '#fff', borderRadius: '16px', border: '1px solid #e5e8eb', padding: '24px', boxSizing: 'border-box', boxShadow: '0 2px 8px rgba(0,0,0,0.02)' }}>
                <div style={{ display: 'inline-block', padding: '4px 10px', background: '#e6f4ea', color: '#137333', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', marginBottom: '16px' }}>
                  {selectedFloor}층
                </div>
                <div style={{ fontSize: '18px', fontWeight: 'bold', color: '#1f2937', marginBottom: '24px', paddingBottom: '16px', borderBottom: '1px solid #f3f4f6' }}>
                  {selectedRoom}
                </div>

                <div style={{ marginBottom: '24px' }}>
                  <div style={{ fontSize: '13px', color: '#6b7280', marginBottom: '4px' }}>감지 횟수</div>
                  <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#1f2937' }}>
                    {savingsStats
                      ? savingsStats.leakCount.toLocaleString('ko-KR')
                      : '-'} <span style={{ fontSize: '14px', fontWeight: 'normal', color: '#4b5563' }}>회</span>
                  </div>
                </div>

                <div style={{ marginBottom: '24px' }}>
                  <div style={{ fontSize: '13px', color: '#6b7280', marginBottom: '4px' }}>절감</div>
                  <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#1f2937' }}>
                    {savingsStats
                      ? Number(savingsStats.savedKwh).toLocaleString('ko-KR', {
                          maximumFractionDigits: 3
                        })
                      : '-'} <span style={{ fontSize: '14px', fontWeight: 'normal', color: '#4b5563' }}>kWh</span>
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '13px', color: '#6b7280', marginBottom: '4px' }}>예상 절감금액</div>
                  <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#1f2937' }}>
                    {savingsStats
                      ? Math.round(savingsStats.totalEstimatedCost).toLocaleString('ko-KR')
                      : '-'} <span style={{ fontSize: '14px', fontWeight: 'normal', color: '#4b5563' }}>원</span>
                  </div>
                </div>
              </div>

              <div style={{ flex: 1, background: '#fff', borderRadius: '16px', border: '1px solid #e5e8eb', padding: '24px', boxSizing: 'border-box', boxShadow: '0 2px 8px rgba(0,0,0,0.02)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', minHeight: '450px' }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '30px' }}>
                    <h3 style={{ fontSize: '16px', fontWeight: 'bold', color: '#1f2937', margin: 0 }}>
                      에너지 절감 리포트 : <span style={{ color: '#2d6a4f' }}>{chartType === 'count' ? '감지 횟수' : chartType === 'kwh' ? '절감 kWh' : '예상 절감금액'}</span>
                    </h3>
                  </div>

                  
<div style={{
  display: 'flex',
  justifyContent: 'space-around',
  alignItems: 'flex-end',
  height: '260px',
  borderBottom: '1px solid #e5e8eb',
  paddingBottom: '10px',
  position: 'relative'
}}>
  {Array.from({ length: 3 }, (_, index) => {
    const date = new Date();
    date.setDate(1);
    date.setMonth(date.getMonth() - (2 - index));

    const monthKey =
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

    const monthLabel = `${date.getMonth() + 1}월`;

    const monthlyData =
      savingsStats?.monthlyChartData || [];

    const getValue = (item) => {
      if (chartType === 'count') return Number(item.leakCount);
      if (chartType === 'price') return Number(item.estimatedCost);
      return Number(item.savedKwh);
    };

    const values = monthlyData.map(getValue);
    const maxValue = Math.max(0, ...values);

    const item = monthlyData.find(
      data => data.month === monthKey
    );

    const value = item ? getValue(item) : 0;

    const barHeight =
      maxValue > 0 ? (value / maxValue) * 210 : 0;

    const formattedValue =
      chartType === 'count'
        ? `${value.toLocaleString('ko-KR')}회`
        : chartType === 'price'
        ? `${Math.round(value).toLocaleString('ko-KR')}원`
        : `${value.toLocaleString('ko-KR', {
            maximumFractionDigits: 3
          })}kWh`;

    const isCurrentMonth = index === 2;

    return (
      <div
        key={monthKey}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          width: '100px'
        }}
      >
        <span style={{
          fontSize: '12px',
          fontWeight: 'bold',
          color: isCurrentMonth ? '#2d6a4f' : '#4b5563',
          marginBottom: '8px',
          whiteSpace: 'nowrap'
        }}>
          {formattedValue}
        </span>

        <div style={{
          width: '45px',
          height: `${barHeight}px`,
          backgroundColor: isCurrentMonth
            ? '#2d6a4f'
            : '#a3c1ad',
          borderRadius: '4px 4px 0 0'
        }} />

        <span style={{
          fontSize: '13px',
          color: isCurrentMonth ? '#2d6a4f' : '#4b5563',
          marginTop: '12px',
          fontWeight: isCurrentMonth ? 'bold' : '500'
        }}>
          {monthLabel}
        </span>
      </div>
    );
  })}
</div>

                </div>

                <div style={{ fontSize: '12px', color: '#9ca3af', borderTop: '1px solid #f3f4f6', paddingTop: '12px' }}>
                  
                {savingsError && (
                  <div style={{
                    color: '#b91c1c',
                    fontSize: '13px',
                    marginBottom: '10px'
                  }}>
                    {savingsError}
                  </div>
                )}

                  ** 예상 절감량은 소비전력 1.7kW와 단가 118.8원/kWh를 이용한 추정치이며, 현재는 전원 차단 확인 기록만 집계합니다.
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 이벤트 로그 */}
      {activeTab === 'logs' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '25px' }}>
            <div style={{ display: 'flex', gap: '15px' }}>
              <select 
                value={selectedBuilding} 
                onChange={(e) => setSelectedBuilding(e.target.value)}
                style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #d1d5db', background: '#fff', fontSize: '14px', color: '#374151', cursor: 'pointer', width: '140px' }}
              >
                <option value="">건물 선택</option>
                <option value="이공학3관">이공학3관</option>
              </select>

              <select 
                value={selectedFloor} 
                onChange={(e) => setSelectedFloor(e.target.value)}
                style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #d1d5db', background: '#fff', fontSize: '14px', color: '#374151', cursor: 'pointer', width: '140px' }}
              >
                <option value="">층수 선택</option>
                <option value="4">4층</option>
              </select>

              <select 
                value={selectedRoom} 
                onChange={(e) => setSelectedRoom(e.target.value)}
                style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid #d1d5db', background: '#fff', fontSize: '14px', color: '#374151', cursor: 'pointer', width: '140px' }}
              >
                <option value="">강의실 선택</option>
                {rooms.map(room => (
                  <option key={room.room_id} value={room.room_name}>{room.room_name}</option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ marginBottom: '25px' }}>
            <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#111827', margin: '0 0 8px 0' }}>이벤트 로그</h1>
            <p style={{ fontSize: '14px', color: '#6b7280', margin: 0 }}>선택한 공간의 감지 및 제어 신호 송신 기록을 확인하세요.</p>
          </div>

          {(!selectedBuilding || !selectedFloor || !selectedRoom) ? (
            <div style={{ padding: '40px', background: '#fff', borderRadius: '16px', border: '1px solid #e5e8eb', textAlign: 'center', color: '#6b7280', fontSize: '15px' }}>
              건물과 층수, 강의실을 선택해주세요.
            </div>
          ) : (
            <div style={{ background: '#fff', borderRadius: '16px', border: '1px solid #e5e8eb', padding: '24px', boxSizing: 'border-box', boxShadow: '0 2px 8px rgba(0,0,0,0.02)' }}>
              <div style={{ fontSize: '16px', fontWeight: 'bold', color: '#1f2937', marginBottom: '16px', paddingBottom: '12px', borderBottom: '1px solid #f3f4f6' }}>
                &lt;{selectedRoom}&gt; 실시간 제어 및 탐지 로그
              </div>
              
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {eventLogs
                .filter(log =>
                  rooms.some(room =>
                    Number(room.room_id) === Number(log.roomId) &&
                    room.room_name === selectedRoom
                  )
                ).length === 0 ? (
                  <div style={{
                    padding: '30px',
                    textAlign: 'center',
                    color: '#6b7280',
                    fontSize: '14px'
                  }}>
                    아직 저장된 이벤트 로그가 없습니다.
                  </div>
                ) : (
                  eventLogs
                    .filter(log =>
                      rooms.some(room =>
                        Number(room.room_id) === Number(log.roomId) &&
                        room.room_name === selectedRoom
                      )
                    )
                    .map(log => (
                      <div
                        key={`${log.sourceType}-${log.logId}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '14px 16px',
                          backgroundColor: '#f9fafb',
                          borderRadius: '10px',
                          border: '1px solid #e5e8eb',
                          gap: '15px'
                        }}
                      >
                        <div style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '15px'
                        }}>
                          <span style={{
                            fontSize: '12px',
                            fontWeight: 'bold',
                            padding: '4px 10px',
                            borderRadius: '6px',
                            backgroundColor:
                              log.sourceType === 'ENERGY_EVENT'
                                ? '#fef7e0'
                                : log.sourceType === 'IR_COMMAND'
                                ? '#fee2e2'
                                : log.sourceType === 'CONTROL_COMMAND'
                                ? '#dbeafe'
                                : '#e6f4ea',

                            color:
                              log.sourceType === 'ENERGY_EVENT'
                                ? '#b06000'
                                : log.sourceType === 'IR_COMMAND'
                                ? '#b91c1c'
                                : log.sourceType === 'CONTROL_COMMAND'
                                ? '#1d4ed8'
                                : '#137333'
                          }}>
                            {log.type}
                          </span>

                          <span style={{
                            fontSize: '14px',
                            color: '#374151',
                            fontWeight: '500'
                          }}>
                            {log.description}
                          </span>
                        </div>

                        <span style={{
                          fontSize: '13px',
                          color: '#9ca3af',
                          whiteSpace: 'nowrap'
                        }}>
                          {new Date(log.occurredAt).toLocaleString('ko-KR')}
                        </span>
                      </div>
                    ))
                )}
            </div>

            </div>
          )}
        </div>
      )}

      {/* 기기 미선택 시 뜨는 경고 팝업 ("기기를 선택해주세요!") */}
      {modalType === 'alert_select' && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          backgroundColor: 'rgba(0, 0, 0, 0.4)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000
        }}>
          <div style={{
            width: '400px', backgroundColor: '#fff', borderRadius: '20px', padding: '35px 30px',
            boxShadow: '0 10px 25px rgba(0,0,0,0.1)', textAlign: 'center', boxSizing: 'border-box'
          }}>
            <div style={{
              width: '50px', height: '50px', backgroundColor: '#fef7e0', borderRadius: '12px',
              display: 'flex', justifyContent: 'center', alignItems: 'center', margin: '0 auto 20px auto', fontSize: '22px'
            }}>
              ⚠️
            </div>

            <div style={{ fontSize: '18px', fontWeight: 'bold', color: '#1f2937', marginBottom: '25px' }}>
              기기를 선택해주세요!
            </div>

            <button 
              onClick={() => setModalType('none')}
              style={{ width: '100%', padding: '12px', borderRadius: '10px', border: 'none', background: '#2d6a4f', color: '#fff', fontSize: '15px', fontWeight: '500', cursor: 'pointer' }}
            >
              확인
            </button>
          </div>
        </div>
      )}

      {/* 센서 테스트 팝업창 */}
      {modalType === 'sensor_test' && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          backgroundColor: 'rgba(0, 0, 0, 0.4)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000
        }}>
          <div style={{
            width: '420px', backgroundColor: '#fff', borderRadius: '20px', padding: '30px',
            boxShadow: '0 10px 25px rgba(0,0,0,0.1)', boxSizing: 'border-box'
          }}>
            <div style={{ fontSize: '18px', fontWeight: 'bold', color: '#1f2937', marginBottom: '6px', textAlign: 'center' }}>
              센서 작동 상태 테스트
            </div>
            <div style={{ fontSize: '13px', color: '#6b7280', marginBottom: '20px', textAlign: 'center' }}>
              &lt;{getCurrentTargetRoomName()}&gt; 실시간 센서 수신 상태
            </div>

            {/* 센서 목록 리스트 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '25px', backgroundColor: '#f8f9fa', padding: '16px', borderRadius: '12px', border: '1px solid #e5e8eb' }}>
              {[
                
                {
                  name: '카메라',
                  status: occupancyData?.cameraFresh === true
                    ? '정상'
                    : '확인 필요'
                },

                
                {...(() => {
                  const pir = pirData?.sensors?.find(
                    sensor => sensor.sensorCode === 'PIR-1'
                  );
                  return {
                    name: 'PIR 1',
                    status: pir?.isFresh === true ? '정상' : '확인 필요'
                  };
                })()},
                {...(() => {
                  const pir = pirData?.sensors?.find(
                    sensor => sensor.sensorCode === 'PIR-2'
                  );
                  return {
                    name: 'PIR 2',
                    status: pir?.isFresh === true ? '정상' : '확인 필요'
                  };
                })()},
                {...(() => {
                  const pir = pirData?.sensors?.find(
                    sensor => sensor.sensorCode === 'PIR-3'
                  );
                  return {
                    name: 'PIR 3',
                    status: pir?.isFresh === true ? '정상' : '확인 필요'
                  };
                })()},
                {...(() => {
                  const pir = pirData?.sensors?.find(
                    sensor => sensor.sensorCode === 'PIR-4'
                  );
                  return {
                    name: 'PIR 4',
                    status: pir?.isFresh === true ? '정상' : '확인 필요'
                  };
                })()},

                {
                  name: '온도(송풍구)',
                  status:
                    ventData?.measuredAt &&
                    Date.now() - new Date(ventData.measuredAt).getTime() >= 0 &&
                    Date.now() - new Date(ventData.measuredAt).getTime() <= 30000
                      ? '정상'
                      : '확인 필요'
                },

                {
                  name: '온도(실내)',
                  status: sensorData?.measuredAt &&
                    Date.now() - new Date(sensorData.measuredAt).getTime() >= 0 &&
                    Date.now() - new Date(sensorData.measuredAt).getTime() <= 30000
                      ? '정상'
                      : '확인 필요'
                },

                {
                  name: '가속도·자이로(MPU6050)',
                  status: mpuData?.isFresh === true
                    ? '정상'
                    : '확인 필요'
                }

              ].map((sensor, idx) => (
                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '14px', borderBottom: idx < 7 ? '1px solid #eef0f2' : 'none', paddingBottom: idx < 7 ? '6px' : '0' }}>
                  <span style={{ color: '#374151', fontWeight: '500' }}>{sensor.name}</span>
                  
                  <span style={{
                    color: sensor.status === '정상'
                      ? '#137333'
                      : sensor.status === '미설치'
                      ? '#6b7280'
                      : '#b06000',
                    backgroundColor: sensor.status === '정상'
                      ? '#e6f4ea'
                      : sensor.status === '미설치'
                      ? '#f3f4f6'
                      : '#fef7e0',
                    fontWeight: 'bold',
                    padding: '2px 8px',
                    borderRadius: '4px',
                    fontSize: '12px'
                  }}>
                    {sensor.status}
                  </span>

                </div>
              ))}
            </div>

            <button 
              onClick={() => setModalType('none')}
              style={{ width: '100%', padding: '12px', borderRadius: '10px', border: 'none', background: '#2d6a4f', color: '#fff', fontSize: '15px', fontWeight: '500', cursor: 'pointer' }}
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {/* 에너지 누출 경고 / 선택 기기 전원 차단 확인 팝업 */}
      {(modalType === 'leak' || modalType === 'shutdown') && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          backgroundColor: 'rgba(0, 0, 0, 0.4)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000
        }}>
          <div style={{
            width: '450px', backgroundColor: '#fff', borderRadius: '20px', padding: '35px 30px',
            boxShadow: '0 10px 25px rgba(0,0,0,0.1)', textAlign: 'center', boxSizing: 'border-box'
          }}>
            <div style={{
              width: '50px', height: '50px', backgroundColor: '#fef7e0', borderRadius: '12px',
              display: 'flex', justifyContent: 'center', alignItems: 'center', margin: '0 auto 20px auto', fontSize: '22px'
            }}>
              {modalType === 'leak' ? '⚠️' : '❓'}
            </div>

            <div style={{ fontSize: '16px', fontWeight: 'bold', color: '#2d6a4f', marginBottom: '10px' }}>
              &lt;{getCurrentTargetRoomName()}&gt;
            </div>

            {!isSignalSent ? (
              <>
                {modalType === 'leak' && (
                  <div style={{ fontSize: '18px', fontWeight: 'bold', color: '#1f2937', marginBottom: '8px' }}>
                    에너지 누출이 감지되었습니다.
                  </div>
                )}
                <div style={{ fontSize: modalType === 'leak' ? '14px' : '18px', fontWeight: modalType === 'leak' ? 'normal' : 'bold', color: modalType === 'leak' ? '#6b7280' : '#1f2937', marginBottom: '30px' }}>
                  전원 차단 신호를 보낼까요?
                </div>

                <div style={{ display: 'flex', gap: '12px' }}>
                  <button 
                    onClick={() => setModalType('none')}
                    style={{ flex: 1, padding: '12px', borderRadius: '10px', border: '1px solid #d1d5db', background: '#fff', color: '#374151', fontSize: '15px', fontWeight: '500', cursor: 'pointer' }}
                  >
                    아니오
                  </button>
                  <button 
                    onClick={sendPowerOffCommand}
                    style={{ flex: 1, padding: '12px', borderRadius: '10px', border: 'none', background: '#2d6a4f', color: '#fff', fontSize: '15px', fontWeight: '500', cursor: 'pointer' }}
                  >
                    예
                  </button>
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: '18px', fontWeight: 'bold', color: '#1f2937', marginBottom: '30px' }}>
                  IR 신호 송신이 완료되었습니다.
                </div>
                <button 
                  onClick={() => setModalType('none')}
                  style={{ width: '100%', padding: '12px', borderRadius: '10px', border: 'none', background: '#2d6a4f', color: '#fff', fontSize: '15px', fontWeight: '500', cursor: 'pointer' }}
                >
                  확인
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* 온도 조절 확인용 팝업 (온도 올림 / 온도 내림 신호 확인) */}
      {modalType === 'temp_confirm' && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          backgroundColor: 'rgba(0, 0, 0, 0.4)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000
        }}>
          <div style={{
            width: '450px', backgroundColor: '#fff', borderRadius: '20px', padding: '35px 30px',
            boxShadow: '0 10px 25px rgba(0,0,0,0.1)', textAlign: 'center', boxSizing: 'border-box'
          }}>
            <div style={{
              width: '50px', height: '50px', backgroundColor: '#fef7e0', borderRadius: '12px',
              display: 'flex', justifyContent: 'center', alignItems: 'center', margin: '0 auto 20px auto', fontSize: '22px'
            }}>
              ❓
            </div>

            <div style={{ fontSize: '16px', fontWeight: 'bold', color: '#2d6a4f', marginBottom: '10px' }}>
              &lt;{getCurrentTargetRoomName()}&gt;
            </div>

            {!isSignalSent ? (
              <>
                <div style={{ fontSize: '18px', fontWeight: 'bold', color: '#1f2937', marginBottom: '30px' }}>
                  {pendingAction === 'up' ? '온도 올림 신호를 보낼까요?' : '온도 내림 신호를 보낼까요?'}
                </div>

                <div style={{ display: 'flex', gap: '12px' }}>
                  <button 
                    onClick={() => setModalType('overcool')}
                    style={{ flex: 1, padding: '12px', borderRadius: '10px', border: '1px solid #d1d5db', background: '#fff', color: '#374151', fontSize: '15px', fontWeight: '500', cursor: 'pointer' }}
                  >
                    아니오
                  </button>
                  <button 
                    onClick={sendTemperatureCommand}
                    style={{ flex: 1, padding: '12px', borderRadius: '10px', border: 'none', background: '#2d6a4f', color: '#fff', fontSize: '15px', fontWeight: '500', cursor: 'pointer' }}
                  >
                    예
                  </button>
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: '18px', fontWeight: 'bold', color: '#1f2937', marginBottom: '30px' }}>
                  IR 신호 송신이 완료되었습니다.
                </div>
                <button 
                  onClick={() => setModalType('none')}
                  style={{ width: '100%', padding: '12px', borderRadius: '10px', border: 'none', background: '#2d6a4f', color: '#fff', fontSize: '15px', fontWeight: '500', cursor: 'pointer' }}
                >
                  확인
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* 과냉(난)방 경고 팝업 */}
      {modalType === 'overcool' && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          backgroundColor: 'rgba(0, 0, 0, 0.4)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000
        }}>
          <div style={{
            width: '460px', backgroundColor: '#fff', borderRadius: '20px', padding: '35px 30px 30px 30px',
            boxShadow: '0 10px 25px rgba(0,0,0,0.1)', textAlign: 'center', boxSizing: 'border-box', position: 'relative'
          }}>
            <button 
              onClick={() => setModalType('none')}
              style={{
                position: 'absolute', top: '20px', right: '20px', background: 'none', border: 'none',
                fontSize: '18px', color: '#9ca3af', cursor: 'pointer', fontWeight: 'bold'
              }}
            >
              ✕
            </button>

            <div style={{
              width: '50px', height: '50px', backgroundColor: '#fef7e0', borderRadius: '12px',
              display: 'flex', justifyContent: 'center', alignItems: 'center', margin: '0 auto 20px auto', fontSize: '22px'
            }}>
              ⚠️
            </div>

            <div style={{ fontSize: '16px', fontWeight: 'bold', color: '#2d6a4f', marginBottom: '15px' }}>
              &lt;{getCurrentTargetRoomName()}&gt;
            </div>

            <div style={{
              padding: '12px', backgroundColor: '#f8f9fa', borderRadius: '8px', fontSize: '14px', color: '#374151', marginBottom: '20px', fontWeight: '500', lineHeight: '1.6'
            }}>
              
            외기 기온:{' '}
            <span style={{ color: '#111827', fontWeight: 'bold' }}>
              {outdoorTemperature !== null
                ? `${outdoorTemperature}℃`
                : '조회 불가'}
            </span>
            {' / '}
            실내 온도:{' '}
            <span style={{ color: '#111827', fontWeight: 'bold' }}>
              {sensorData?.temperature != null
                ? `${sensorData.temperature}℃`
                : '확인 불가'}
            </span>
            <br />

              혼잡도:{' '}
              <span style={{
                color: congestionLevel === '높음'
                  ? '#dc2626'
                  : congestionLevel === '보통'
                  ? '#b06000'
                  : congestionLevel === '낮음'
                  ? '#2d6a4f'
                  : '#6b7280',
                fontWeight: 'bold'
              }}>
                {occupancyPercent !== null
                  ? `${congestionLevel} (${occupancyPercent}%, ${detectedPersonCount}명/32명)`
                  : '확인 불가'}
              </span>

            </div>

            <div style={{ fontSize: '18px', fontWeight: 'bold', color: '#1f2937', marginBottom: '12px' }}>
              외부 날씨 대비 과도한 냉(난)방 중입니다.
            </div>
            <div style={{ fontSize: '13px', color: '#6b7280', marginBottom: '25px', lineHeight: '1.5' }}>
              냉난방기 희망온도를 조절하거나,<br />
              사용하지 않는다면 전원을 차단하세요.
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px' }}>
              <button 
                onClick={() => { setPendingAction('down'); setModalType('temp_confirm'); setIsSignalSent(false); }}
                style={{ padding: '12px 6px', borderRadius: '10px', border: '1px solid #2d6a4f', background: '#fff', color: '#2d6a4f', fontSize: '13px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                온도 내림
              </button>
              <button 
                onClick={() => { setPendingAction('up'); setModalType('temp_confirm'); setIsSignalSent(false); }}
                style={{ padding: '12px 6px', borderRadius: '10px', border: '1px solid #2d6a4f', background: '#fff', color: '#2d6a4f', fontSize: '13px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                온도 올림
              </button>
              <button 
                onClick={() => { setModalType('shutdown'); setIsSignalSent(false); }}
                style={{ padding: '12px 6px', borderRadius: '10px', border: 'none', background: '#3f6251', color: '#fff', fontSize: '13px', fontWeight: '500', cursor: 'pointer' }}
              >
                전원 끄기
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

export default App;