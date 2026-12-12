#include <Wire.h>
#include <stdlib.h>
#include <string.h>

// Nano A4=SDA, A5=SCL. Logic VCC = 5V. Use an independent high-current
// 5–6V servo supply on V+ and common GND with the Nano and both boards.
// With power OFF, check A0 jumpers (factory B0 = 0x40, B1 = 0x41) before connecting V+.
// Verify each calibrated rest command with horns removed before fitting the linkage.
const uint8_t MODE1 = 0, PRESCALE = 0xFE, LED0 = 6;
uint8_t address[2] = {0x40, 0x41};
bool ready[2], stopped = true, homing, calibrating, overflow, invalidLine;
uint8_t expectedMask, homedMask, calibratedBoards;
char input[144]; // 16 channel assignments fit in a single board frame
uint8_t used = 0;

bool writeReg(uint8_t b, uint8_t reg, uint8_t value) {
  Wire.beginTransmission(address[b]);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

void lockMotion() {
  stopped = true;
  calibrating = false;
  homing = false;
  expectedMask = homedMask = calibratedBoards = 0;
}

void boardError(uint8_t b) {
  lockMotion();
  ready[b] = false;
  Serial.print(F("ERR:I2C,B")); Serial.println(b);
}

void probe(uint8_t b) {
  // Default PCA9685 ALLCALL can acknowledge even with only one physical board.
  if (address[b] == 0x70) { ready[b] = false; return; }
  Wire.beginTransmission(address[b]);
  ready[b] = Wire.endTransmission() == 0;
}

bool selectRegister(uint8_t b, uint8_t reg) {
  Wire.beginTransmission(address[b]);
  Wire.write(reg);
  return Wire.endTransmission() == 0;
}

bool readSelected(uint8_t b, uint8_t &value) {
  if (Wire.requestFrom(address[b], (uint8_t)1) != 1) return false;
  value = Wire.read();
  return true;
}

bool readReg(uint8_t b, uint8_t reg, uint8_t &value) {
  return selectRegister(b, reg) && readSelected(b, value);
}

bool aliasError(uint8_t b) {
  lockMotion();
  ready[b] = false;
  Serial.print(F("ERR:ALIAS,B")); Serial.println(b);
  return false;
}

// A read from the target alone can return the wired AND of two responders.
// Check the other board too before any configuration or position write.
bool boardsOnline(uint8_t required) {
  probe(0); probe(1);
  for (uint8_t b = 0; b < 2; ++b)
    if ((required & (1 << b)) && !ready[b]) { boardError(b); return false; }
  for (uint8_t b = 0; b < 2; ++b) {
    if (!ready[b]) continue;
    uint8_t mode;
    if (!readReg(b, MODE1, mode)) { boardError(b); return false; }
    // MODE1 bits 3..0 enable SUBADR1..3 and ALLCALLADR (registers 2..5).
    for (uint8_t reg = 2; reg <= 5; ++reg) {
      if (!(mode & (1 << (5 - reg)))) continue;
      uint8_t alias;
      if (!readReg(b, reg, alias)) { boardError(b); return false; }
      alias >>= 1;
      if (alias == address[0] || alias == address[1]) return aliasError(b);
    }
  }
  // Reciprocal aliases can mask both enable bits. Select different pointers
  // without writing data, then check that B1 did not redirect B0 to MODE2.
  if (ready[0] && ready[1]) {
    uint8_t scale, output;
    if (!selectRegister(0, PRESCALE)) { boardError(0); return false; }
    if (!selectRegister(1, 1)) { boardError(1); return false; }
    if (!readSelected(0, scale)) { boardError(0); return false; }
    if (!readReg(1, 1, output)) { boardError(1); return false; }
    if (scale == output) return aliasError(0);
  }
  return true;
}

// A Nano reset need not reset the PWM chips. Reuse a running Studio board
// without sleeping it. Never wake or retime a board with retained PWM values.
bool prepareBoard(uint8_t b) {
  uint8_t mode, output, scale;
  if (!readReg(b, MODE1, mode) || !readReg(b, 1, output) || !readReg(b, PRESCALE, scale))
    return false;
  if (output != 0x04 || (mode & 0x40)) return false;
  if (mode == 0x20 && scale == 121) return true;
  // A board already used in this session lost its configuration between jogs.
  if (calibratedBoards & (1 << b)) return false;
  for (uint8_t ch = 0; ch < 16; ++ch) {
    uint8_t off;
    if (!readReg(b, LED0 + 4 * ch + 3, off) || !(off & 0x10)) return false;
  }
  if (!writeReg(b, MODE1, 0x10) || !writeReg(b, PRESCALE, 121)
      || !writeReg(b, MODE1, 0x20)) return false;
  delay(1);
  return writeReg(b, MODE1, 0xA0);
}

void status() {
  Serial.print(F("PONG,B0:")); Serial.print(ready[0]);
  Serial.print(F(",B1:")); Serial.print(ready[1]);
  Serial.print(F(",STOP:")); Serial.print(stopped);
  Serial.println(F(",PWM:500-2500,CAL:2"));
}

bool number(char *&p, long &value, char delimiter, uint8_t base = 10) {
  char *end;
  value = strtol(p, &end, base);
  if (end == p || *end != delimiter) return false;
  p = end + (delimiter != 0);
  return true;
}

bool setAngle(uint8_t b, uint8_t ch, long angle) {
  long us = map(constrain(angle, 0L, 180L), 0, 180, 500, 2500);
  uint16_t ticks = us * 4096L * 50 / 1000000L;
  Wire.beginTransmission(address[b]);
  Wire.write(LED0 + ch * 4);
  Wire.write((uint8_t)0); Wire.write((uint8_t)0);
  Wire.write((uint8_t)ticks); Wire.write((uint8_t)(ticks >> 8));
  return Wire.endTransmission() == 0;
}

// Validate the decimal request ID without AVR strtol's saturation on overflow.
bool sequenceValid(const char *p) {
  if (*p < '1' || *p > '9') return false;
  uint8_t digits = 0;
  while (p[digits]) {
    if (p[digits] < '0' || p[digits] > '9' || digits == 10) return false;
    ++digits;
  }
  return digits < 10 || strcmp(p, "2147483647") <= 0;
}

bool calibrate(char *p) {
  long b, ch, angle;
  for (char *c = p; *c; ++c)
    if (*c != ',' && (*c < '0' || *c > '9')) return false;
  char *fields = p;
  if (!number(p, b, ',') || b > 1 || !number(p, ch, ',') || ch > 15
      || !number(p, angle, ',') || angle > 180 || !sequenceValid(p)) return false;
  if (!calibrating || !stopped || homing) {
    Serial.println(F("ERR:STOPPED"));
    return true;
  }
  if (!boardsOnline(3)) return true;
  if (!prepareBoard(b) || !setAngle(b, ch, angle)) {
    boardError(b);
    return true;
  }
  calibratedBoards |= 1 << b;
  Serial.print(F("OK:CAL,")); Serial.println(fields);
  return true;
}

bool motion(char *p, char command) {
  if (calibrating) lockMotion();
  bool frame = command != 'J';
  long b, ch, angle;
  if (!number(p, b, frame ? ':' : ',') || b < 0 || b > 1) return false;
  // Parse and validate the entire frame before touching any output.
  int angles[16];
  uint16_t mask = 0;
  do {
    if (!number(p, ch, frame ? '=' : ',') || ch < 0 || ch > 15) return false;
    char *end;
    angle = strtol(p, &end, 10);
    if (end == p || (*end && (!frame || *end != ','))) return false;
    uint16_t bit = (uint16_t)1 << ch;
    if (mask & bit) return false;
    mask |= bit;
    angles[ch] = constrain(angle, 0L, 180L);
    if (!*end) break;
    p = end + 1;
    if (!*p) return false;
  } while (true);
  if ((command == 'H' ? !homing : stopped) || !(expectedMask & (1 << b))) {
    Serial.println(F("ERR:STOPPED"));
    return true;
  }
  // The other board can disappear after HOME or between the two board frames.
  if (!boardsOnline(expectedMask)) return true;
  for (uint8_t i = 0; ready[b] && i < 16; ++i)
    if (mask & ((uint16_t)1 << i)) ready[b] = setAngle(b, i, angles[i]);
  if (!ready[b]) {
    boardError(b);
  } else {
    if (command == 'H') homedMask |= 1 << b;
    Serial.print(F("OK:")); Serial.print(command); Serial.print(F(",B")); Serial.println(b);
  }
  return true;
}

void handle(char *p) {
  if (!strcmp(p, "PING")) {
    probe(0); probe(1);
    for (uint8_t b = 0; b < 2; ++b)
      if ((calibrating || (expectedMask & (1 << b))) && !ready[b]) lockMotion();
    status(); return;
  }
  if (!strcmp(p, "STOP") || !strncmp(p, "STOP,", 5)) {
    lockMotion(); // Hold current PWM.
    if (p[4] && !sequenceValid(p + 5)) Serial.println(F("ERR:FORMAT"));
    else { Serial.print(F("OK:")); Serial.println(p); }
    return;
  }
  if (!strncmp(p, "CALBEGIN,", 9) && sequenceValid(p + 9)) {
    if (!stopped || homing) { Serial.println(F("ERR:STOPPED")); return; }
    if (!boardsOnline(3)) return;
    calibrating = true;
    Serial.print(F("OK:CALBEGIN,")); Serial.println(p + 9);
    return;
  }
  if (!strncmp(p, "CAL,", 4) && calibrate(p + 4)) return;
  if (!strcmp(p, "HOME") || !strncmp(p, "HOME,", 5)) {
    lockMotion();
    uint8_t mask = 3;
    if (p[4]) {
      if (p[5] < '1' || p[5] > '3' || p[6]) { Serial.println(F("ERR:FORMAT")); return; }
      mask = p[5] - '0';
    }
    if (!boardsOnline(mask)) return;
    for (uint8_t b = 0; b < 2; ++b)
      if ((mask & (1 << b)) && !prepareBoard(b)) { boardError(b); return; }
    expectedMask = mask;
    homing = true;
    Serial.println(F("OK:HOME"));
    return;
  }
  if (!strcmp(p, "RESUME")) {
    if (calibrating) lockMotion();
    if (homing && expectedMask && (homedMask & expectedMask) == expectedMask) {
      if (!boardsOnline(expectedMask)) return;
      homing = stopped = false;
      Serial.println(F("OK:READY"));
    } else Serial.println(F("ERR:HOME"));
    return;
  }
  if (!strncmp(p, "ADDR,", 5)) {
    p += 5;
    long first, second;
    if (number(p, first, ',', 16) && number(p, second, 0, 16)
        && first >= 8 && first <= 119 && second >= 8 && second <= 119 && first != second) {
      lockMotion();
      address[0] = first; address[1] = second;
      probe(0); probe(1); status(); Serial.println(F("OK:ADDR")); return;
    }
  } else if ((*p == 'J' || *p == 'F' || *p == 'H') && p[1] == ',' && motion(p + 2, *p)) return;
  lockMotion();
  Serial.println(F("ERR:FORMAT"));
}

void setup() {
  lockMotion();
  Serial.begin(115200);
  Serial.println(F("BOOT"));
  Wire.begin();
  Wire.setClock(400000UL);
  Wire.setWireTimeout(3000, true);
  probe(0); probe(1);
  status();
}

void loop() {
  while (Serial.available()) {
    uint8_t c = Serial.read();
    if (c == '\n' || c == '\r') {
      if (invalidLine || overflow) {
        lockMotion();
        Serial.println(invalidLine ? F("ERR:FORMAT") : F("ERR:LONG"));
      } else if (used) { input[used] = 0; handle(input); }
      used = 0; invalidLine = overflow = false;
    } else if (c < 0x20) invalidLine = true;
    else if (invalidLine) continue;
    else if (used < sizeof(input) - 1 && !overflow) input[used++] = c;
    else overflow = true;
  }
}
