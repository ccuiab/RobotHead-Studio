// Runtime shared by all standalone sketches. Configuration and motion data live in flash.
export const arduinoPlayer = String.raw`
enum PlayerState { IDLE, AUTO_WAIT, PLAYING, PAUSED, STOPPED };
PlayerState state = IDLE;
bool ready[2], faulted = false;
uint8_t requiredMask = 0;
uint16_t cursor = 0;
uint32_t groupTime, pausedAt, buttonChanged, remainingDelay;
bool rawButton, stableButton;
char command[8];
uint8_t used;
bool overflow;

bool writeReg(uint8_t board, uint8_t reg, uint8_t value) {
  Wire.beginTransmission(address[board]);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

void initBoard(uint8_t b) {
  ready[b] = writeReg(b, 0, 0x10) && writeReg(b, 0xFE, 121) && writeReg(b, 0, 0x20);
  delay(1);
  ready[b] = ready[b] && writeReg(b, 0, 0xA0);
}

bool boardFault(uint8_t b) {
  ready[b] = false;
  faulted = true;
  state = STOPPED;
  Serial.print(F("ERR:I2C,B")); Serial.println(b);
  return false;
}

bool writeAngle(uint8_t boardAndCh, uint8_t angle) {
  uint8_t b = boardAndCh >> 4;
  if (!ready[b]) return boardFault(b);
  long us = map(angle, 0, 180, 500, 2500);
  uint16_t ticks = us * 4096L * 50 / 1000000L;
  Wire.beginTransmission(address[b]);
  Wire.write(6 + 4 * (boardAndCh & 15));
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
  for (uint8_t b = 0; b < 2; ++b)
    if (requiredMask & (1 << b)) initBoard(b);
  for (uint8_t b = 0; b < 2; ++b)
    if ((requiredMask & (1 << b)) && !ready[b]) { boardFault(b); return; }
  if (!writeRest()) return;
  faulted = false;
  state = IDLE;
}

void startShow() {
  if (state == STOPPED || faulted) return;
  // Sparse events are relative to the calibrated baseline on every run.
  if (!writeRest()) return;
  cursor = 0;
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
  uint16_t dt = pgm_read_word(EVENTS + cursor);
  if (millis() - groupTime < dt) return;
  groupTime += dt;
  cursor += 2;
  uint8_t count = pgm_read_byte(EVENTS + cursor++);
  while (count--) {
    uint8_t ch = pgm_read_byte(EVENTS + cursor++);
    if (!writeAngle(ch, pgm_read_byte(EVENTS + cursor++))) return;
  }
  if (cursor == sizeof(EVENTS)) {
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
  Serial.print(F(",B0:")); Serial.print(ready[0]);
  Serial.print(F(",B1:")); Serial.println(ready[1]);
}

void handleCommand() {
  if (!strcmp(command, "GO")) startShow();
  else if (!strcmp(command, "STOP")) state = STOPPED;
  else if (!strcmp(command, "HOME")) goHome();
  else if (!strcmp(command, "PAUSE")) {
    if (state == PLAYING) { pausedAt = millis(); state = PAUSED; }
    else if (state == PAUSED) { groupTime += millis() - pausedAt; state = PLAYING; }
  } else if (strcmp(command, "STATUS")) { Serial.println(F("ERR:COMMAND")); return; }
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
    if (faulted) return;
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
