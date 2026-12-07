set(srcs "main.c" "screen.c" "test_card.c" "media.c" "media_format.c" "gif_decoder.c"
         "scene.c" "scene_format.c" "shots.c" "shots_core.c" "serial_cmd.c" "usb_port.c" "clock.c" "clock_core.c"
         "imu.c" "imu_core.c" "guess_core.c" "guess_screen.c"
         "bottle_core.c" "bottle_screen.c")
set(pages "")
# Wi-Fi (ESPER_WIFI, off for now): joining it, its setup hotspot and the pages
# the website sends through. Left out, none of the Wi-Fi stack is linked in.
if(CONFIG_ESPER_WIFI)
    list(APPEND srcs "network.c" "improv.c" "web.c" "dns.c" "logbuf.c")
    list(APPEND pages "receiver.html" "setup.html")
endif()

# The screen's own Wi-Fi (ESPER_WIFI_UPDATE): the page the website talks
# through, for pictures, commands and signed updates.
if(CONFIG_ESPER_WIFI_UPDATE)
    list(APPEND srcs "wifi_update.c" "wifi_update_core.c" "logbuf.c")
    list(APPEND pages "update.html")
endif()

# Several screens run from one (ESPER_LINK): the radio link between boards.
if(CONFIG_ESPER_LINK)
    list(APPEND srcs "link.c" "link_core.c" "near.c" "near_core.c" "near_screen.c")
endif()

idf_component_register(
    SRCS ${srcs}
    INCLUDE_DIRS "."
    EMBED_TXTFILES ${pages}
)

# These loops run for every pixel of every frame: build them for speed, not size.
set_source_files_properties(scene.c scene_format.c screen.c gif_decoder.c shots_core.c bottle_core.c
    PROPERTIES COMPILE_OPTIONS "-O2")
