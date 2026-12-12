#include "Wire.h"
#ifdef LIVE
#include "robot_head_nano.ino"
#else
#include "player.inc"
#endif

std::string issue(std::string input) {
  Serial.take();
  Serial.incoming = input + "\n";
  loop();
  return Serial.take();
}

int main(int argc, char **argv) {
  assert(argc == 2);
  std::string scenario = argv[1];
  Wire.resetBoard(0);
  Wire.resetBoard(1);
  if (scenario == "angles") {
    setup();
    for (int b = 0; b < 2; ++b) {
      for (int angle = 0; angle <= 180; ++angle) {
#ifdef LIVE
        assert(setAngle(b, 15, angle));
#else
        assert(writeAngle(16*b + 15, angle));
#endif
        long us = map(angle, 0, 180, 500, 2500);
        int ticks = us * 4096L * 50 / 1000000L;
        assert((Wire.packet == std::vector<int>{66, 0, 0, ticks & 255, ticks >> 8}));
        assert(Wire.pwm.back() == 16*b + 15);
      }
    }
#ifndef LIVE
    assert(issue("STATUS") == "STATE:IDLE,B0:1,B1:1\n");
    assert(issue("STOP") == "STATE:STOPPED,B0:1,B1:1\n");
    assert(issue("GO") == "STATE:STOPPED,B0:1,B1:1\n");
    assert(issue("START") == "ERR:COMMAND\n");
#endif
    return 0;
  }
  if (scenario == "reciprocal") {
    Wire.physical[0] = 0x71;
    Wire.physical[1] = 0x72;
    Wire.registers[0][0] = 0x24;
    Wire.registers[1][0] = 0x28;
    Wire.registers[0][0xfe] = Wire.registers[1][0xfe] = 121;
    uint8_t before[2][256];
    std::memcpy(before, Wire.registers, sizeof before);
    setup();
#ifdef LIVE
    issue("ADDR,71,72");
    auto begin = issue("CALBEGIN,20");
    auto cal = issue("CAL,1,15,73,21");
    assert(Wire.pwm.empty());
    assert(begin == "ERR:ALIAS,B0\n" && cal == "ERR:STOPPED\n");
    assert(issue("HOME") == "ERR:ALIAS,B0\n");
#else
    issue("GO"); issue("HOME");
    assert(state == STOPPED);
    Wire.registers[0][0] = 0x20;
    assert(issue("HOME").find("ERR:ALIAS\n") == 0);
    Wire.registers[0][0] = 0x24;
    Wire.registers[1][0] = 0x20;
    assert(issue("HOME").find("ERR:ALIAS\n") == 0);
    Wire.registers[1][0] = 0x28;
#endif
    assert(!std::memcmp(before, Wire.registers, sizeof before));
    assert(Wire.pwm.empty() && !Wire.setupWrites[0] && !Wire.setupWrites[1]);
    Wire.registers[0][0] = Wire.registers[1][0] = 0x20;
#ifdef LIVE
    assert(issue("CALBEGIN,22") == "OK:CALBEGIN,22\n");
    assert(issue("CAL,1,15,73,23") == "OK:CAL,1,15,73,23\n");
    assert((Wire.pwm == std::vector<int>{31}));
#else
    issue("HOME");
    assert(state == IDLE && (Wire.pwm == std::vector<int>{0,16}));
#endif
    return 0;
  }
#ifdef LIVE
  if (scenario == "retained") {
    Wire.registers[0][0] = 0x20;
    Wire.registers[0][0xFE] = 121;
    Wire.registers[0][8] = 51;
    Wire.registers[0][9] = 1;
    Wire.registers[1][0] = 0x90;
    Wire.registers[1][69] = 1;
  }
  setup();
  const std::string locked = "PONG,B0:1,B1:1,STOP:1,PWM:500-2500,CAL:2\n";
  assert(Serial.take() == "BOOT\n" + locked);
  assert(Wire.pwm.empty() && Wire.setupWrites[0] == 0 && Wire.setupWrites[1] == 0);
  if (scenario == "alias") {
    for (int b = 0; b < 2; ++b) {
      Wire.registers[b][0] = 0x20;
      Wire.registers[b][0xFE] = 121;
    }
    for (int reg = 5; reg >= 2; --reg) {
      assert(issue("CALBEGIN,1") == "OK:CALBEGIN,1\n");
      Wire.registers[0][reg] = 0x41 << 1;
      Wire.registers[0][0] |= 1 << (5-reg);
      uint8_t mode;
      assert(readReg(1, 0, mode) && mode == 0x20);
      auto reply = issue("CAL,1,15,73,2");
      assert(Wire.pwm.empty());
      assert(reply == "ERR:ALIAS,B0\n");
      assert(issue("CALBEGIN,3") == "ERR:ALIAS,B0\n");
      assert(issue("HOME") == "ERR:ALIAS,B0\n");
      assert(!calibrating && stopped && !homing);
      assert(!Wire.setupWrites[0] && !Wire.setupWrites[1]);
      Wire.registers[0][0] = 0x20;
    }
    assert(issue("HOME") == "OK:HOME\n");
    Wire.registers[1][0] = 0x21;
    Wire.registers[1][5] = 0x40 << 1;
    assert(issue("H,0:1=45") == "ERR:ALIAS,B1\n");
    assert(Wire.pwm.empty());
    Wire.registers[1][0] = 0x20;
    assert(issue("HOME") == "OK:HOME\n");
    issue("H,0:1=45"); issue("H,1:1=45");
    assert(issue("RESUME") == "OK:READY\n");
    Wire.pwm.clear();
    Wire.registers[1][0] = 0x21;
    assert(issue("F,0:1=50") == "ERR:ALIAS,B1\n");
    assert(Wire.pwm.empty() && stopped);
    // Each address now reaches both boards. Neither merged MODE1 shows
    // an enable bit, since the two aliases use different registers.
    Wire.registers[0][0] = 0x28;
    Wire.registers[0][2] = 0x41 << 1;
    uint8_t merged;
    assert(readReg(0, 0, merged) && merged == 0x20);
    assert(readReg(1, 0, merged) && merged == 0x20);
    assert(issue("CALBEGIN,401") == "ERR:ALIAS,B0\n");
    assert(Wire.pwm.empty() && !Wire.setupWrites[0] && !Wire.setupWrites[1]);
  } else if (scenario == "sequence") {
    for (std::string id : {"", "0", "-1", "+2", "01", " 1", "1,2", "1x", "2147483648", "10000000000"}) {
      assert(issue("CALBEGIN," + id) == "ERR:FORMAT\n");
      assert(issue("CALBEGIN,1") == "OK:CALBEGIN,1\n");
      assert(issue("CAL,0,1,105," + id) == "ERR:FORMAT\n");
      assert(!calibrating && Wire.pwm.empty());
    }
    assert(issue("CALBEGIN") == "ERR:FORMAT\n");
    issue("CALBEGIN,2");
    assert(issue("CAL,0,1,105") == "ERR:FORMAT\n");
    assert(Wire.pwm.empty());
    assert(issue("CALBEGIN,2147483644") == "OK:CALBEGIN,2147483644\n");
    assert(issue("CAL,0,1,105,2147483645") == "OK:CAL,0,1,105,2147483645\n");
    assert(issue("CAL,0,1,104,2147483646") == "OK:CAL,0,1,104,2147483646\n");
    assert(issue("CAL,0,1,105,2147483647") == "OK:CAL,0,1,105,2147483647\n");
    assert((Wire.pwm == std::vector<int>{1,1,1}));
    assert(issue("STOP,2147483647") == "OK:STOP,2147483647\n");
    assert(!calibrating && stopped);
    assert(issue("CAL,0,1,104,1") == "ERR:STOPPED\n");
    assert(issue("HOME") == "OK:HOME\n");
    issue("H,0:1=105"); issue("H,1:0=90");
    assert(issue("RESUME") == "OK:READY\n");
    Wire.pwm.clear();
    assert(issue("STOP,2\nF,0:1=90") == "OK:STOP,2\nERR:STOPPED\n");
    assert(Wire.pwm.empty() && stopped && !homing);
    assert(issue("STOP,1") == "OK:STOP,1\n");
    assert(issue("STOP") == "OK:STOP\n");
    for (auto invalid : {"STOP,", "STOP,0", "STOP,+1", "STOP,2147483648"}) {
      issue("CALBEGIN,12");
      assert(calibrating);
      assert(issue(invalid) == "ERR:FORMAT\n");
      assert(!calibrating && stopped);
    }
  } else if (scenario == "cal") {
    assert(issue("CAL,1,15,73,4") == "ERR:STOPPED\n");
    assert(issue("ADDR,40,41") == locked + "OK:ADDR\n");
    assert(issue("CALBEGIN,5") == "OK:CALBEGIN,5\n");
    assert(Wire.pwm.empty() && !Wire.setupWrites[0] && !Wire.setupWrites[1]);
    assert(issue("CAL,1,15,73,6") == "OK:CAL,1,15,73,6\n");
    assert(Wire.registers[1][68] + 256 * Wire.registers[1][69] == 268);
    assert(issue("PING") == locked);
    assert(issue("CAL,1,15,74,7") == "OK:CAL,1,15,74,7\n");
    assert(Wire.registers[1][68] + 256 * Wire.registers[1][69] == 270);
    assert(Wire.setupWrites[0] == 0 && Wire.setupWrites[1] == 4);
    assert(stopped && !homing && !homedMask && !expectedMask);
    assert(issue("STOP\nCAL,1,15,75,8") == "OK:STOP\nERR:STOPPED\n");
    assert(issue("F,0:0=90") == "ERR:STOPPED\n");
    assert(issue("J,1,15,75") == "ERR:STOPPED\n");
    assert(issue("RESUME") == "ERR:HOME\n");
    assert((Wire.pwm == std::vector<int>{31,31}));
    issue("CALBEGIN,9");
    assert(issue("CAL,1,15,180,10") == "OK:CAL,1,15,180,10\n");
    Wire.resetBoard(1);
    assert(issue("CAL,1,15,179,11") == "ERR:I2C,B1\n");
    assert(issue("CAL,1,15,179,12") == "ERR:STOPPED\n");
    assert(Wire.pwm.size() == 3 && Wire.setupWrites[1] == 4);
    issue("ADDR,40,70");
    assert(issue("CALBEGIN,13") == "ERR:I2C,B1\n");
    assert(issue("HOME") == "ERR:I2C,B1\n");
  } else if (scenario == "retained") {
    assert(issue("CALBEGIN,14") == "OK:CALBEGIN,14\n");
    assert(issue("CAL,0,1,0,15") == "OK:CAL,0,1,0,15\n");
    assert(Wire.registers[0][8] == 51 && Wire.registers[0][9] == 1);
    assert(issue("CAL,1,2,90,16") == "ERR:I2C,B1\n");
    assert(issue("HOME") == "ERR:I2C,B1\n");
    assert(!Wire.setupWrites[0] && !Wire.setupWrites[1]);
    assert((Wire.pwm == std::vector<int>{1}));
  } else if (scenario == "calFault") {
    for (auto invalid : {"2,0,1","0,16,90","0,0,-1","1,1,181","0, 1,2","0,0,90,1","0,0,1.5"}) {
      issue("CALBEGIN,17");
      assert(issue(std::string("CAL,") + invalid + ",501") == "ERR:FORMAT\n");
      assert(issue("CAL,0,0,90,18") == "ERR:STOPPED\n");
    }
    issue("CALBEGIN,19"); setup();
    assert(issue("CAL,0,0,90,20") == "ERR:STOPPED\n");
    issue("CALBEGIN,21"); issue("ADDR,40,41");
    assert(issue("CAL,0,0,90,22") == "ERR:STOPPED\n");
    issue("CALBEGIN,23");
    Wire.online[1] = false;
    assert(issue("PING") == "PONG,B0:1,B1:0,STOP:1,PWM:500-2500,CAL:2\n");
    Wire.online[1] = true;
    assert(issue("PING") == locked);
    assert(issue("CAL,0,0,90,24") == "ERR:STOPPED\n");
    issue("CALBEGIN,25");
    Wire.online[1] = false;
    assert(issue("CAL,0,0,90,26") == "ERR:I2C,B1\n");
    assert(issue("CALBEGIN,27") == "ERR:I2C,B1\n");
    Wire.online[1] = true;
    assert(issue("CAL,0,0,90,28") == "ERR:STOPPED\n");
    issue("CALBEGIN,29");
    Wire.failRead = 0xFE;
    assert(issue("CAL,0,0,90,30") == "ERR:I2C,B0\n");
    Wire.failRead = -1;
    assert(Wire.pwm.empty());
    issue("CALBEGIN,31"); Wire.failChannel = 0;
    assert(issue("CAL,0,0,90,32") == "ERR:I2C,B0\n");
    assert(issue("CAL,1,0,90,33") == "ERR:STOPPED\n");
    Wire.failChannel = -1;
    issue("CALBEGIN,34"); issue("HOME");
    assert(issue("CALBEGIN,35") == "ERR:STOPPED\n");
    assert(issue("CAL,0,0,90,36") == "ERR:STOPPED\n");
    issue("H,0:0=90"); issue("H,1:0=90");
    assert(issue("RESUME") == "OK:READY\n");
    assert(issue("CALBEGIN,37") == "ERR:STOPPED\n");
    assert(issue("CAL,0,0,90,38") == "ERR:STOPPED\n");
  } else if (scenario == "collision") {
    Wire.online[1] = false;
    for (auto home : {"HOME", "HOME,3", "HOME,2"}) {
      assert(issue(home) == "ERR:I2C,B1\n");
      assert(issue("H,0:1=85") == "ERR:STOPPED\n");
      assert(issue("RESUME") == "ERR:HOME\n");
      assert(stopped && !homing && Wire.pwm.empty());
    }
    Wire.online[0] = false;
    assert(issue("HOME,1") == "ERR:I2C,B0\n");
    assert(Wire.probes[0] == 5 && Wire.probes[1] == 5);
    assert(Wire.setupWrites[0] == 0 && Wire.setupWrites[1] == 0);
  } else if (scenario == "interlock") {
    assert(issue("F,0:0=90") == "ERR:STOPPED\n");
    assert(issue("J,0,0,90") == "ERR:STOPPED\n");
    for (auto invalid : {"HOME,0", "HOME,4", "HOME,", "HOME,1x"})
      assert(issue(invalid) == "ERR:FORMAT\n");
    assert(Wire.pwm.empty());
    assert(issue("HOME") == "OK:HOME\n");
    assert(issue("RESUME") == "ERR:HOME\n");
    assert(issue("H,1:2=90,3=71") == "OK:H,B1\n");
    assert(issue("H,1:2=90,3=71") == "OK:H,B1\n");
    assert(issue("RESUME") == "ERR:HOME\n");
    assert(issue("H,0:0=90") == "OK:H,B0\n");
    assert(issue("RESUME") == "OK:READY\n");
    assert(issue("F,0:0=90") == "OK:F,B0\n");
    assert(issue("J,1,0,90") == "OK:J,B1\n");
    assert(issue("STOP") == "OK:STOP\n");
    assert(issue("RESUME") == "ERR:HOME\n");
    assert(issue("PING") == locked);
  } else if (scenario == "bench") {
    for (int b = 0; b < 2; ++b) {
      Wire.online[b] = true;
      Wire.online[1-b] = false;
      std::string own = std::to_string(b), other = std::to_string(1-b);
      assert(issue("HOME," + std::to_string(1 << b)) == "OK:HOME\n");
      Wire.pwm.clear();
      assert(issue("H," + other + ":0=90") == "ERR:STOPPED\n" && Wire.pwm.empty());
      assert(issue("H," + own + ":0=90") == "OK:H,B" + own + "\n");
      assert(issue("RESUME") == "OK:READY\n");
      assert(issue("J," + other + ",0,90") == "ERR:STOPPED\n");
      assert(issue("F," + own + ":0=78") == "OK:F,B" + own + "\n");
      assert((Wire.pwm == std::vector<int>{b*16, b*16}));
    }
  } else if (scenario == "unplug") {
    assert(issue("HOME,3") == "OK:HOME\n");
    Wire.online[1] = false;
    assert(issue("H,0:0=90") == "ERR:I2C,B1\n" && Wire.pwm.empty());
    Wire.online[1] = true;
    issue("HOME,3"); issue("H,0:0=90"); issue("H,1:0=90"); issue("RESUME");
    Wire.online[1] = false;
    Wire.pwm.clear();
    assert(issue("J,0,0,100") == "ERR:I2C,B1\n");
    assert(issue("F,0:0=80") == "ERR:STOPPED\n" && Wire.pwm.empty());
  } else if (scenario == "fault") {
    assert(issue("HOME,3") == "OK:HOME\n");
    assert(issue("H,0:0=95") == "OK:H,B0\n");
    Wire.failChannel = 17;
    assert(issue("H,1:0=92,1=60,2=70") == "ERR:I2C,B1\n");
    assert((Wire.pwm == std::vector<int>{0, 16, 17}));
    assert(!homing && stopped && homedMask == 0);
    assert(issue("RESUME") == "ERR:HOME\n");
    assert(issue("J,0,0,90") == "ERR:STOPPED\n");
  } else return 2;
#else
  if (scenario == "single") Wire.online[0] = false;
  else if (scenario == "missing") Wire.online[1] = false;
  setup();
  if (scenario == "single") {
    assert(requiredMask == 2 && state == IDLE);
    assert(Wire.setupWrites[0] == 0 && Wire.setupWrites[1] > 0);
    assert((Wire.pwm == std::vector<int>{16}));
  } else if (scenario == "missing") {
    assert(requiredMask == 3 && state == STOPPED && Wire.pwm.empty());
    assert(Serial.take() == "ERR:I2C,B1\n");
    issue("GO");
    assert(state == STOPPED && Wire.pwm.empty());
    Wire.online[1] = true;
    issue("HOME");
    assert(state == IDLE && Wire.pwm.size() == 2);
  } else if (scenario == "recovery") {
    issue("GO");
    Wire.pwm.clear();
    Wire.failChannel = 0;
    now += 40;
    loop();
    assert(!ready[0] && state == STOPPED);
    assert(Serial.take() == "ERR:I2C,B0\n");
    assert((Wire.pwm == std::vector<int>{0}));
    issue("GO"); issue("PAUSE");
    button = false; loop(); now += 31; loop();
    assert(state == STOPPED && Wire.pwm.size() == 1);
    Wire.failChannel = 16;
    assert(issue("HOME").find("ERR:I2C,B1\n") == 0);
    assert(state == STOPPED);
    Wire.failChannel = -1;
    assert(issue("HOME") == "STATE:IDLE,B0:1,B1:1\n");
    assert(Wire.setupWrites[0] == 12 && Wire.setupWrites[1] == 12);
    issue("GO"); now += 40; loop();
    assert(state == IDLE);
  } else if (scenario == "timing") {
    now = UINT32_MAX - 20;
    issue("GO");
    Wire.pwm.clear();
    now += 39; loop();
    assert(Wire.pwm.empty());
    ++now; loop();
    assert((Wire.pwm == std::vector<int>{0, 1}));
    ++now;
    issue("PAUSE");
    now += 100; loop();
    assert(Wire.pwm.size() == 2 && state == PAUSED);
    issue("PAUSE");
    ++now; loop();
    assert(Wire.pwm.size() == 2);
    ++now; loop();
    assert(Wire.pwm.back() == 16 && Wire.pwm.size() == 3);
    now += 599; loop();
    assert(Wire.pwm.size() == 3);
    ++now; loop();
    // The terminal write is followed by the two rest writes from loop restart.
    assert((Wire.pwm == std::vector<int>{0, 1, 16, 0, 0, 16}));
    assert(cursor == EVENTS + 1 && state == PLAYING);
  } else return 2;
#endif
}
