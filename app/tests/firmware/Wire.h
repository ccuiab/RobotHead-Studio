// Host-side substitutes for the Arduino I/O used by the real sketches.
#pragma once
#include <algorithm>
#include <cassert>
#include <cstdint>
#include <cstring>
#include <sstream>
#include <string>
#include <vector>

#define F(text) text
#define PSTR(text) text
#define strcmp_P std::strcmp
constexpr bool LOW = false;
constexpr int INPUT_PULLUP = 2;
static uint32_t now;
static bool button = true;
inline uint32_t millis() { return now; }
inline void delay(unsigned ms) { now += ms; }
inline void pinMode(int, int) {}
inline bool digitalRead(int) { return button; }
inline long constrain(long n, long low, long high) { return std::clamp(n, low, high); }
inline long map(long n, long low, long high, long a, long b) { return a + (n-low)*(b-a)/(high-low); }
inline uint8_t pgm_read_byte(const uint8_t *p) { return *p; }
inline uint16_t pgm_read_word(const uint8_t *p) { return p[0] | (p[1] << 8); }
inline uint32_t pgm_read_dword(const uint32_t *p) { return *p; }

struct {
  std::string incoming;
  std::ostringstream out;
  void begin(int) {}
  int available() { return !incoming.empty(); }
  char read() { auto c = incoming.front(); incoming.erase(0, 1); return c; }
  void print(uint8_t n) { out << unsigned(n); }
  template<typename T> void print(T value) { out << value; }
  template<typename T> void println(T value) { print(value); out << '\n'; }
  std::string take() { auto s = out.str(); out.str(""); return s; }
} Serial;

struct {
  bool online[2] = {true, true};
  int board, failChannel = -1, probes[2] = {}, setupWrites[2] = {};
  std::vector<int> packet, pwm;
  uint8_t registers[2][256] = {};
  int physical[2] = {0x40, 0x41}, pointer[2] = {}, failRead = -1;
  void resetBoard(int b) {
    std::memset(registers[b], 0, sizeof registers[b]);
    registers[b][0] = 1;
    registers[b][1] = 4;
    registers[b][2] = 0xE2;
    registers[b][3] = 0xE4;
    registers[b][4] = 0xE8;
    registers[b][5] = 0xE0;
    registers[b][0xFE] = 30;
    for (int i = 0; i < 16; ++i) registers[b][9 + 4*i] = 0x10;
  }
  bool responds(int b) const {
    if (!online[b]) return false;
    if (physical[b] == board) return true;
    for (int reg = 2; reg <= 5; ++reg)
      if ((registers[b][0] & (1 << (5-reg))) && registers[b][reg] >> 1 == board)
        return true;
    return false;
  }
  int requestFrom(uint8_t address, uint8_t count) {
    assert(count == 1);
    board = address;
    for (int b = 0; b < 2; ++b)
      if (responds(b) && pointer[b] == failRead) return 0;
    return responds(0) || responds(1) ? 1 : 0;
  }
  int read() {
    int value = 255;
    for (int b = 0; b < 2; ++b)
      if (responds(b)) {
        value &= registers[b][pointer[b]];
        if (registers[b][0] & 0x20) pointer[b] = (pointer[b]+1) & 255;
      }
    return value;
  }
  void begin() {}
  void setClock(long) {}
  void setWireTimeout(long, bool) {}
  void beginTransmission(int address) { board = address; packet.clear(); }
  void write(uint8_t n) { packet.push_back(n); }
  int endTransmission(bool stop = true) {
    if (packet.empty()) {
      for (int b = 0; b < 2; ++b)
        if (physical[b] == board) ++probes[b];
    } else if (packet.size() == 1) {
      for (int b = 0; b < 2; ++b)
        if (responds(b)) pointer[b] = packet[0];
    } else {
      bool acknowledged = false;
      for (int b = 0; b < 2; ++b) {
        if (!responds(b)) continue;
        acknowledged = true;
        if (packet.size() == 5) {
          int channel = b * 16 + (packet[0] - 6) / 4;
          pwm.push_back(channel);
          if (failChannel == channel) return 3;
          std::copy(packet.begin()+1, packet.end(), registers[b]+packet[0]);
        } else {
          ++setupWrites[b];
          registers[b][packet[0]] = packet[0] == 0 ? packet[1] & 127 : packet[1];
        }
      }
      return acknowledged ? 0 : 2;
    }
    return responds(0) || responds(1) ? 0 : 2;
  }
} Wire;
