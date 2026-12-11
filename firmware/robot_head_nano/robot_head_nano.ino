#include <Wire.h>
#include <stdlib.h>
#include <string.h>

// Nano A4=SDA, A5=SCL. Logic VCC = 5V. Use an independent high-current
// 5–6V servo supply on V+ and common GND with the Nano and both boards.
// With power OFF, check A0 jumpers (factory B0 = 0x40, B1 = 0x41) before connecting V+.
// Center at 50% with horns removed, then fit the horns and check mechanical limits.
const uint8_t MODE1 = 0, PRESCALE = 0xFE, LED0 = 6;
uint8_t address[2] = {0x40, 0x41};
bool ready[2], stopped = true, homing, overflow, invalidLine;
uint8_t expectedMask, homedMask;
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
  homing = false;
  expectedMask = homedMask = 0;
}

void boardError(uint8_t b) {
  lockMotion();
  ready[b] = false;
  Serial.print(F("ERR:I2C,B")); Serial.println(b);
}

void probe(uint8_t b) {
  Wire.beginTransmission(address[b]);
  ready[b] = Wire.endTransmission() == 0;
}

bool boardsOnline(uint8_t required, uint8_t scan) {
  for (uint8_t b = 0; b < 2; ++b)
    if (scan & (1 << b)) probe(b);
  for (uint8_t b = 0; b < 2; ++b)
    if ((required & (1 << b)) && !ready[b]) { boardError(b); return false; }
  return true;
}

bool initBoard(uint8_t b) {
  ready[b] = writeReg(b, MODE1, 0x10) && writeReg(b, PRESCALE, 121)
             && writeReg(b, MODE1, 0x20);
  delay(1);
  return ready[b] && writeReg(b, MODE1, 0xA0);
}

void status() {
  Serial.print(F("PONG,B0:")); Serial.print(ready[0]);
  Serial.print(F(",B1:")); Serial.print(ready[1]);
  Serial.print(F(",STOP:")); Serial.print(stopped);
  Serial.println(F(",PWM:500-2500"));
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

bool motion(char *p, char command) {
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
  if (!boardsOnline(expectedMask, expectedMask)) return true;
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
      if ((expectedMask & (1 << b)) && !ready[b]) lockMotion();
    status(); return;
  }
  if (!strcmp(p, "STOP")) {
    lockMotion(); // Hold current PWM.
    Serial.println(F("OK:STOP"));
    return;
  }
  if (!strcmp(p, "HOME") || !strncmp(p, "HOME,", 5)) {
    lockMotion();
    uint8_t mask = 3;
    if (p[4]) {
      if (p[5] < '1' || p[5] > '3' || p[6]) { Serial.println(F("ERR:FORMAT")); return; }
      mask = p[5] - '0';
    }
    if (!boardsOnline(mask, 3)) return;
    for (uint8_t b = 0; b < 2; ++b)
      if ((mask & (1 << b)) && !initBoard(b)) { boardError(b); return; }
    expectedMask = mask;
    homing = true;
    Serial.println(F("OK:HOME"));
    return;
  }
  if (!strcmp(p, "RESUME")) {
    if (homing && expectedMask && (homedMask & expectedMask) == expectedMask) {
      if (!boardsOnline(expectedMask, expectedMask)) return;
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
  Serial.begin(115200);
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
