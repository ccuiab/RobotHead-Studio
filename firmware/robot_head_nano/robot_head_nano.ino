#include <Wire.h>
#include <stdlib.h>
#include <string.h>

// Nano A4=SDA, A5=SCL. No motion on startup or address changes.
const uint8_t MODE1 = 0, PRESCALE = 0xFE, LED0 = 6;
uint8_t address[2] = {0x40, 0x41};
bool ready[2], stopped = false, overflow = false;
char input[144]; // 16 channel assignments fit in a single board frame
uint8_t used = 0;

bool writeReg(uint8_t b, uint8_t reg, uint8_t value) {
  Wire.beginTransmission(address[b]);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

void initBoard(uint8_t b) {
  Wire.beginTransmission(address[b]);
  ready[b] = Wire.endTransmission() == 0;
  if (!ready[b]) return;
  ready[b] = writeReg(b, MODE1, 0x10) && writeReg(b, PRESCALE, 121)
             && writeReg(b, MODE1, 0x20);
  delay(1);
  ready[b] = ready[b] && writeReg(b, MODE1, 0xA0);
}

void status() {
  Serial.print(F("PONG,B0:")); Serial.print(ready[0]);
  Serial.print(F(",B1:")); Serial.println(ready[1]);
}

bool number(char *&p, long &value, char delimiter, uint8_t base = 10) {
  char *end;
  value = strtol(p, &end, base);
  if (end == p || *end != delimiter) return false;
  p = end + (delimiter != 0);
  return true;
}

void setAngle(uint8_t b, uint8_t ch, long angle) {
  long us = map(constrain(angle, 0L, 180L), 0, 180, 1000, 2000);
  uint16_t ticks = us * 4096L * 50 / 1000000L;
  Wire.beginTransmission(address[b]);
  Wire.write(LED0 + ch * 4);
  Wire.write((uint8_t)0); Wire.write((uint8_t)0);
  Wire.write((uint8_t)ticks); Wire.write((uint8_t)(ticks >> 8));
  if (Wire.endTransmission()) {
    ready[b] = false;
    Serial.println(F("ERR:I2C"));
  }
}

bool motion(char *p, bool frame) {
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
  if (stopped) Serial.println(F("ERR:STOPPED"));
  else if (!ready[b]) {
    if (!frame) Serial.println(F("ERR:BOARD_OFFLINE"));
  } else {
    for (uint8_t i = 0; i < 16 && ready[b]; ++i)
      if (mask & ((uint16_t)1 << i)) setAngle(b, i, angles[i]);
  }
  return true;
}

void handle(char *p) {
  if (!strcmp(p, "PING")) { status(); return; }
  if (!strcmp(p, "STOP")) {
    stopped = true;  // hold current PWM; reject even queued motion commands
    Serial.println(F("OK:STOP"));
    return;
  }
  if (!strcmp(p, "HOME")) {
    // Host immediately supplies calibrated neutral F frames for mapped channels.
    stopped = false;
    Serial.println(F("OK:HOME"));
    return;
  }
  if (!strncmp(p, "ADDR,", 5)) {
    p += 5;
    long first, second;
    if (number(p, first, ',', 16) && number(p, second, 0, 16)
        && first >= 8 && first <= 119 && second >= 8 && second <= 119 && first != second) {
      address[0] = first; address[1] = second;
      initBoard(0); initBoard(1); status(); return;
    }
  } else if (!strncmp(p, "J,", 2) && motion(p + 2, false)) return;
  else if (!strncmp(p, "F,", 2) && motion(p + 2, true)) return;
  Serial.println(F("ERR:FORMAT"));
}

void setup() {
  Serial.begin(115200);
  Wire.begin();
  Wire.setClock(400000UL);
  Wire.setWireTimeout(3000, true);
  initBoard(0); initBoard(1);
  status();
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      if (overflow) Serial.println(F("ERR:LONG"));
      else if (used) { input[used] = 0; handle(input); }
      used = 0; overflow = false;
    } else if (used < sizeof(input) - 1 && !overflow) input[used++] = c;
    else overflow = true;
  }
}
