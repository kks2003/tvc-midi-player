#!/usr/bin/env python3
# tvc-midi-player - MIDI-lejátszó és konverter Videoton TVC-re
# Copyright (C) 2026 kks2003 és a közreműködők
#
# Ez a program szabad szoftver: terjeszthető és módosítható a Free Software
# Foundation által kiadott GNU General Public License 2. vagy (választás
# szerint) bármely későbbi változata szerint. A programot a hasznosság
# reményében adjuk közre, de MINDENFÉLE GARANCIA NÉLKÜL. Részletek: COPYING.
#
# A HVSC Songlengths.txt (vagy Songlengths.md5) -> web/songlengths.txt: csak a
# „lenyomat=hosszak” sorok (a megjegyzések, az útvonalak nélkül), a webes felület
# ebből veszi a SID-ek alapértelmezett hosszát (sid2midi.js lookupLength).
#   python3 tools/songlengths.py Songlengths.txt
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    if len(sys.argv) != 2:
        sys.exit("használat: %s Songlengths.txt" % sys.argv[0])
    out = []
    for line in open(sys.argv[1], encoding="latin-1"):
        m = re.match(r"^([0-9a-fA-F]{32})=(.*)$", line.strip())
        if m:
            out.append(m.group(1).lower() + "=" + " ".join(m.group(2).split()))
    path = os.path.join(ROOT, "web", "songlengths.txt")
    with open(path, "w", encoding="ascii", newline="\n") as f:
        f.write("\n".join(out) + "\n")
    print("kész: %s (%d dal, %d bájt)" % (path, len(out), os.path.getsize(path)))


if __name__ == "__main__":
    main()
