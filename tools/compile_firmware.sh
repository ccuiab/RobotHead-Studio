#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export ARDUINO_DIRECTORIES_DATA="$PWD/.cache/arduino/data"
export ARDUINO_DIRECTORIES_DOWNLOADS="$PWD/.cache/arduino/downloads"
export ARDUINO_DIRECTORIES_USER="$PWD/.cache/arduino/user"
export ARDUINO_BUILD_CACHE_PATH="$PWD/.cache/arduino/build"
export TMPDIR="$PWD/.cache/tmp"
mkdir -p "$TMPDIR"
sketch="$PWD/.cache/arduino/live"
mkdir -p "$sketch"
cp firmware/live/live.ino firmware/common/pca9685.h "$sketch/"
arduino-cli compile --fqbn arduino:avr:nano --build-path "$PWD/.cache/arduino/nano" "$sketch"
