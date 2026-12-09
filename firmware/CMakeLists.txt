# ESP-IDF project for the ESPER screen: a 1.9-inch ST7789 on an ESP32 DevKit.
# Build with:  idf.py set-target esp32 && idf.py build
cmake_minimum_required(VERSION 3.16)

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
# The version in the image (esp_app_desc_t), which a screen compares before taking an update:
# the player's own from main/version.h, not git's ("b9f3a5b-dirty" reads as version 0).
file(STRINGS "${CMAKE_CURRENT_LIST_DIR}/main/version.h" ESPER_VERSION_LINE REGEX "#define ESPER_FIRMWARE_VERSION ")
string(REGEX REPLACE ".*\"([0-9.]+)\".*" "\\1" PROJECT_VER "${ESPER_VERSION_LINE}")
project(esper_player)
