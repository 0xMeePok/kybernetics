#!/bin/bash
# Rebuilds every layout and renders it (renders/), with the fit reports beside the script.
set -e
cd "$(dirname "$0")"
python3 gen.py > fit-report.txt
python3 gen_c3.py > c3-fit-report.txt
mkdir -p renders
for board in option-*/hairclip.kicad_pcb; do
  name=$(dirname "$board")
  kicad-cli pcb render --rotate '-55,0,-30' --perspective --quality high -w 1400 -h 900 -o "renders/$name-angle.png" "$board" > /dev/null
  kicad-cli pcb render --side front --zoom 2.2 --quality high -w 1400 -h 500 -o "renders/$name-side.png" "$board" > /dev/null
  kicad-cli pcb render --side bottom --quality high -w 1400 -h 900 -o "renders/$name-under.png" "$board" > /dev/null
done
board=c3-option-1-70x30/hairclip.kicad_pcb; name=c3-option-1-70x30
kicad-cli pcb render --rotate '-55,0,-30' --perspective --quality high -w 1400 -h 900 -o "renders/$name-angle.png" "$board" > /dev/null
kicad-cli pcb render --rotate '-55,0,150' --perspective --quality high -w 1400 -h 900 -o "renders/$name-ports.png" "$board" > /dev/null
kicad-cli pcb render --side front --zoom 2.0 --quality high -w 1400 -h 500 -o "renders/$name-side.png" "$board" > /dev/null
kicad-cli pcb render --side bottom --quality high -w 1400 -h 900 -o "renders/$name-under.png" "$board" > /dev/null
rm -f "renders/$name-end.png"
python3 sheet.py
python3 sheet_c3.py
