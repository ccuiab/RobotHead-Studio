// Runtime shared by all standalone sketches. Configuration and motion data live in flash.
export const arduinoPlayer = String.raw`
enum PlayerState : uint8_t { IDLE, AUTO_WAIT, PLAYING, PAUSED, STOPPED };
PlayerState state = IDLE;
bool ready[2];
uint8_t requiredMask = 0;
const uint8_t *cursor;
uint32_t groupTime, pausedAt, buttonChanged, remainingDelay;
bool rawButton, stableButton;
char command[8];
uint8_t used;
bool overflow;

void beginRegister(uint8_t board, uint8_t reg) {
  Wire.beginTransmission(address[board]);
  Wire.write(reg);
}

bool writeReg(uint8_t board, uint8_t reg, uint8_t value) {
  beginRegister(board, reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

bool selectRegister(uint8_t b, uint8_t reg) {
  beginRegister(b, reg);
  return Wire.endTransmission() == 0;
}

// A shared responder would have its pointer moved from PRE_SCALE to MODE2.
// Test both directions before configuring either board, outside the show clock.
bool boardFault(uint8_t b);

bool independentBoards() {
  for (uint8_t b = 0; b < 2; ++b) {
    if (!selectRegister(b, 1) || Wire.requestFrom(address[b], (uint8_t)1) != 1 ||
        Wire.read() != 4) return boardFault(b);
  }
  for (uint8_t b = 0; b < 2; ++b) {
    if (!selectRegister(b, 0xFE) || !selectRegister(1-b, 1) ||
        Wire.requestFrom(address[b], (uint8_t)1) != 1) return boardFault(b);
    // An AND with MODE2 (0x04) can only leave zero or bit 2.
    if (!(Wire.read() & 0xFB)) {
      ready[0] = ready[1] = false;
      Serial.println(F("ERR:ALIAS"));
      return false;
    }
  }
  return true;
}

void initBoard(uint8_t b) {
  ready[b] = writeReg(b, 0, 0x10) && writeReg(b, 0xFE, 121) && writeReg(b, 0, 0x20);
  delay(1);
  ready[b] = ready[b] && writeReg(b, 0, 0xA0);
}

bool boardFault(uint8_t b) {
  ready[b] = false;
  state = STOPPED;
  Serial.println(b ? F("ERR:I2C,B1") : F("ERR:I2C,B0"));
  return false;
}

bool writeAngle(uint8_t boardAndCh, uint8_t angle) {
  uint8_t b = boardAndCh >> 4;
  if (!ready[b]) return boardFault(b);
  // Preserve both truncations: 0..180 degrees -> 500..2500 us -> 50 Hz PWM.
  uint16_t us = 500 + (uint16_t)angle * 100 / 9;
  uint16_t ticks = us * 128UL / 625;  // 4096 * 50 / 1000000
  beginRegister(b, 6 + 4 * (boardAndCh & 15));
  Wire.write((uint8_t)0); Wire.write((uint8_t)0);
  Wire.write((uint8_t)ticks); Wire.write((uint8_t)(ticks >> 8));
  if (Wire.endTransmission() != 0) return boardFault(b);
  return true;
}

bool writeRest() {
  for (uint8_t i = 0; i < sizeof(REST_POSE); i += 2)
    if (!writeAngle(pgm_read_byte(REST_POSE + i), pgm_read_byte(REST_POSE + i + 1))) return false;
  return true;
}

void goHome() {
  state = STOPPED;
  if (requiredMask == 3 && !independentBoards()) return;
  for (uint8_t b = 0; b < 2; ++b)
    if (requiredMask & (1 << b)) initBoard(b);
  for (uint8_t b = 0; b < 2; ++b)
    if ((requiredMask & (1 << b)) && !ready[b]) { boardFault(b); return; }
  if (!writeRest()) return;
  state = IDLE;
}

void startShow() {
  if (state == STOPPED) return;
  // Sparse events are relative to the calibrated baseline on every run.
  if (!writeRest()) return;
  cursor = EVENTS + 1;  // The first byte is the default sample interval.
  groupTime = millis();
  state = PLAYING;
}

void tickPlayer() {
  if (state == AUTO_WAIT) {
    uint32_t now = millis();
    uint32_t elapsed = now - groupTime;
    if (elapsed < remainingDelay) {
      remainingDelay -= elapsed;
      groupTime = now;
      return;
    }
    startShow();
  }
  if (state != PLAYING) return;
  const uint8_t *next = cursor;
  uint8_t header = pgm_read_byte(next++);
  uint16_t dt;
  if (header & 0x40) {
    dt = pgm_read_word(next);
    next += 2;
  } else if (header & 0x20) {
    dt = pgm_read_byte(next++);
  } else {
    dt = pgm_read_byte(EVENTS);
  }
  if (millis() - groupTime < dt) return;
  groupTime += dt;
  uint8_t runs = header & 31;
  while (runs--) {
    uint8_t run = pgm_read_byte(next++);
    uint8_t ch = run & 31;
    uint8_t count = (run >> 5) + 1;
    while (count--)
      if (!writeAngle(ch++, pgm_read_byte(next++))) return;
  }
  cursor = next;
  if (cursor == EVENTS + sizeof(EVENTS)) {
    if (pgm_read_byte(&LOOP_SHOW)) startShow();
    else state = IDLE;
  }
}

void status() {
  Serial.print(F("STATE:"));
  switch (state) {
    case AUTO_WAIT: Serial.print(F("AUTO_WAIT")); break;
    case PLAYING: Serial.print(F("PLAYING")); break;
    case PAUSED: Serial.print(F("PAUSED")); break;
    case STOPPED: Serial.print(F("STOPPED")); break;
    default: Serial.print(F("IDLE"));
  }
  Serial.print(F(",B0:")); Serial.print(ready[0] ? '1' : '0');
  Serial.print(F(",B1:")); Serial.println(ready[1] ? '1' : '0');
}

void handleCommand() {
  if (!strcmp_P(command, PSTR("GO"))) startShow();
  else if (!strcmp_P(command, PSTR("STOP"))) state = STOPPED;
  else if (!strcmp_P(command, PSTR("HOME"))) goHome();
  else if (!strcmp_P(command, PSTR("PAUSE"))) {
    if (state == PLAYING) { pausedAt = millis(); state = PAUSED; }
    else if (state == PAUSED) { groupTime += millis() - pausedAt; state = PLAYING; }
  } else if (strcmp_P(command, PSTR("STATUS"))) { Serial.println(F("ERR:COMMAND")); return; }
  status();
}

void readSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      if (overflow) Serial.println(F("ERR:LONG"));
      else if (used) { command[used] = 0; handleCommand(); }
      overflow = false;
      used = 0;
    } else if (used < sizeof(command) - 1 && !overflow) command[used++] = c;
    else overflow = true;
  }
}

void readTrigger() {
  bool level = digitalRead(2);
  if (level != rawButton) { rawButton = level; buttonChanged = millis(); }
  if (level != stableButton && millis() - buttonChanged >= 30) {
    stableButton = level;
    if (level == LOW) startShow();
  }
}

void setup() {
  Serial.begin(115200);
  Wire.begin();
  Wire.setClock(400000UL);
  Wire.setWireTimeout(3000, true);
  for (uint8_t i = 0; i < sizeof(REST_POSE); i += 2)
    requiredMask |= 1 << (pgm_read_byte(REST_POSE + i) >> 4);
  goHome();
  if (pgm_read_byte(&AUTO_START)) {
    if (state == STOPPED) return;
    state = AUTO_WAIT;
    remainingDelay = pgm_read_dword(&START_DELAY_MS);
    groupTime = millis();
  } else {
    pinMode(2, INPUT_PULLUP);
    stableButton = rawButton = digitalRead(2);
  }
}

void loop() {
  readSerial();
  if (!pgm_read_byte(&AUTO_START)) readTrigger();
  tickPlayer();
}
`;
