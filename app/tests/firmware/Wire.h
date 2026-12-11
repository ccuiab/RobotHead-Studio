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
  void begin() {}
  void setClock(long) {}
  void setWireTimeout(long, bool) {}
  void beginTransmission(int address) { board = address - 0x40; packet.clear(); }
  void write(uint8_t n) { packet.push_back(n); }
  int endTransmission() {
    assert(board == 0 || board == 1);
    if (packet.empty()) ++probes[board];
    else if (packet.size() == 5) {
      int channel = board * 16 + (packet[0] - 6) / 4;
      pwm.push_back(channel);
      if (failChannel == channel) return 3;
    } else ++setupWrites[board];
    return online[board] ? 0 : 2;
  }
} Wire;
