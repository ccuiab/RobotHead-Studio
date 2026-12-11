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
#ifdef LIVE
  setup();
  assert(Serial.take() == "PONG,B0:1,B1:1,STOP:1,PWM:500-2500\n");
  if (scenario == "collision") {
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
    assert(issue("PING") == "PONG,B0:1,B1:1,STOP:1,PWM:500-2500\n");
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
    assert(requiredMask == 2 && !faulted && state == IDLE);
    assert(Wire.setupWrites[0] == 0 && Wire.setupWrites[1] > 0);
    assert((Wire.pwm == std::vector<int>{16}));
  } else if (scenario == "missing") {
    assert(requiredMask == 3 && faulted && state == STOPPED && Wire.pwm.empty());
    assert(Serial.take() == "ERR:I2C,B1\n");
    issue("GO");
    assert(state == STOPPED && Wire.pwm.empty());
    Wire.online[1] = true;
    issue("HOME");
    assert(!faulted && state == IDLE && Wire.pwm.size() == 2);
  } else if (scenario == "recovery") {
    issue("GO");
    Wire.pwm.clear();
    Wire.failChannel = 0;
    now += 40;
    loop();
    assert(faulted && !ready[0] && state == STOPPED);
    assert(Serial.take() == "ERR:I2C,B0\n");
    assert((Wire.pwm == std::vector<int>{0}));
    issue("GO"); issue("PAUSE");
    button = false; loop(); now += 31; loop();
    assert(state == STOPPED && Wire.pwm.size() == 1);
    Wire.failChannel = 16;
    assert(issue("HOME").find("ERR:I2C,B1\n") == 0);
    assert(state == STOPPED && faulted);
    Wire.failChannel = -1;
    assert(issue("HOME") == "STATE:IDLE,B0:1,B1:1\n");
    assert(!faulted && Wire.setupWrites[0] == 12 && Wire.setupWrites[1] == 12);
    issue("GO"); now += 40; loop();
    assert(state == IDLE && !faulted);
  } else return 2;
#endif
}
