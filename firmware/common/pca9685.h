// Both sketches declare address[2] before including this driver.
const uint8_t MODE1 = 0, PRESCALE = 0xFE, LED0 = 6;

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

// Callers validate or clamp commands to 0..180 before writing.
bool setAngle(uint8_t b, uint8_t ch, uint8_t angle) {
  // Preserve both truncations: 0..180 degrees -> 500..2500 us -> 50 Hz PWM.
  uint16_t us = 500 + (uint16_t)angle * 100 / 9;
  uint16_t ticks = us * 128UL / 625;  // 4096 * 50 / 1000000
  beginRegister(b, LED0 + 4 * ch);
  Wire.write((uint8_t)0); Wire.write((uint8_t)0);
  Wire.write((uint8_t)ticks); Wire.write((uint8_t)(ticks >> 8));
  return Wire.endTransmission() == 0;
}
