; tvc-midi-player - MIDI-lejátszó és konverter Videoton TVC-re
; Copyright (C) 2026 kks2003 és a közreműködők
;
; Ez a program szabad szoftver: terjeszthető és módosítható a Free Software
; Foundation által kiadott GNU General Public License 2. vagy (választás
; szerint) bármely későbbi változata szerint. A programot a hasznosság
; reményében adjuk közre, de MINDENFÉLE GARANCIA NÉLKÜL. Részletek: COPYING.
;
; ============================================================================
; player_poly.asm - többszólamú MIDI-lejátszó Videoton TVC-re (sjasmplus)
;
; A hangoszcillátor helyett a 06h amplitúdóregiszter 4 bites DAC-ként szól
; (05h b4 = 0: a hangerő-szabályzó bemenetén állandó "1" szint van). A
; hangszámláló közben mintaóraként jár: a hang-IT (05h b5 = 1) minden
; mintánál megszakítást kér (195312,5 / osztó Hz, az osztó a dal fejlécében).
;
; A megszakítás (it_handler, ~253 ciklus a belépéssel együtt):
;   - 3 szólam: 16 bites fázisakkumulátor (IX, IY, HL'), a fázisnövekmény
;     önmódosító operandus (f1..f3)
;   - szólamonként egy 256 bájtos tábla a fázis felső bájtjával címezve
;     (w1..w3: a tábla lapja); a tábla a hullámformát és a hangerőt is
;     tartalmazza (hullámforma x 8 hangerőszint, induláskor számoljuk ki)
;   - a három érték összege (0..45) egy 64 bájtos keverőtáblán át (lágy
;     telítés, a dal adataiban) megy ki a 06h-ra
;   - TICKN mintánként (~50 Hz) a tick: ESC/SPACE, események, lecsengés,
;     hangcsúszás. Ez engedélyezett megszakítással fut, tehát a minták közben
;     is mennek: a hang nem áll meg, a hangmagasság pontos.
;
; Az ötlet (hang-IT mint mintaóra, hullámtáblák, a zenefeldolgozás a
; megszakításból, EI mellett) Szalontai Béla "Többcsatornás hanggeneráló
; programcsomag"-jából való (MIT licenc).
;
; Lejátszás közben a ROM megszakításkezelője nem fut (a 0038h-n a mi
; kezelőnk van), a kurzor-IT tiltva; a végén minden visszaáll.
; A .cas fejléc és a BASIC indító sorok: cas.inc.
; ============================================================================

P_PITCHLO   equ 04h
P_PITCHHI   equ 05h
P_AMP       equ 06h
P_IRQCLR    equ 07h
P_KBDROW    equ 03h
P_KBDIN     equ 58h
P_CRTCREG   equ 70h
P_CRTCDAT   equ 71h

V_PORT03    equ 0B11h
V_PORT05    equ 0B12h
V_PORT06    equ 0B13h
V_HIMEM     equ 0B19h
P_SAVE      equ 0003h               ; a 02h port (lapozás) utoljára kiírt értéke
P_MEM       equ 02h
; FEAT_BIGMEM: a BASIC verme a HIMEM (BFFFh) alatt van; ezt a területet (HOLE_LO..
; HOLE_HI) a fájlban a dal átugorja, a lejátszás alatt a tartalmát az U3 tetejére
; mentjük (SAVE_AREA), és saját vermet használunk (OWN_SP alatt); a táblák legfeljebb
; OWN_SP - 256-ig érhetnek (midi2tvc.py BIG_TOP)
HOLE_LO     equ 0BE00h
HOLE_HI     equ 0C000h
SAVE_AREA   equ 0FE00h
OWN_SP      equ 0FE00h
IRQVEC      equ 0038h

KEYMASK     equ 28h                 ; 7. sor: b3 ESC, b5 SPACE (0 = lenyomva)
LEVELS      equ 8                   ; hangerőszint hullámformánként
MAX_SLOTS   equ 5

; ---- dal adatformátum (midi2tvc.py --mode poly) ---------------------------
; +0   flags: b0 = ismétlés, b1 = gyors keverés (FEAT_FASTMIX)
; +1   lecsengés (tick / hangerőlépés, 0 = nincs)
; +2   lecsengés alsó szintje
; +3   a mintaóra osztója (mintafrekvencia = 195312,5 / osztó)
; +4   dw ismétlési pont (az eseménylista elejéhez képest)
; +6   minta / tick
; +7   a hullámforma-helyek száma (1..5)
; +8   5 bájt: helyenként a hullámforma (0 négyszög, 1 impulzus 25%,
;      2 háromszög, 3 fűrész, 4 zaj, 5 szinusz, 6 impulzus 12,5%)
; +13  a szólamok legnagyobb hangereje (vmax; a hangkártyák skálázásához)
; +14  dw a burkológörbe-tábla helye a dal elejéhez képest (FEAT_ENVPLAY, különben 0)
; +16  64 bájt keverőtábla: összeg (0..45) -> kimenet (0..15); gyors keverésnél
;      (flags b1, FEAT_FASTMIX) szólamonként: érték (0..15) -> kimenet (0..5)
; +80  128 x dw fázisnövekmény (MIDI hangjegy -> f * 65536 / mintafrekvencia)
; +336 eseménylista:
;   80+16*s+h  n        hang a szólamon (s = 0..2, h = hangerő 0..15), n = hangjegy
;   B0+s                a szólam elhallgat
;   B3+s lo hi          a szólam fázisnövekménye (hajlítás, vibrato; FEAT_PITCH)
;   B8+s n vd lo hi     csúszó / lecsengő hang (dob): n = kezdőhang, v/d hangerő
;                       és lecsengés (0-ig), lo hi = fázisnövekmény-változás / tick
;   B6 sv n e           hang burkológörbével (FEAT_ENVPLAY): s = szólam (felső 4 bit),
;                       v = hangerő (alsó 4 bit), n = hangjegy, e = a görbe sorszáma
;   B7 s                a szólam hangszerét elengedik (a görbe az elengedési részre lép)
;   BB+s h              a szólam hullámforma-helye (h = 0..4)
;   BF lo hi            várakozás lo+256*hi tick
;   C0..FE              várakozás 1..63 tick
;   FF                  vége (ismétléskor ugrás az ismétlési pontra)
SONG_FLAGS  equ song+0
SONG_DECAY  equ song+1
SONG_FLOOR  equ song+2
SONG_DIV    equ song+3
SONG_LOOP   equ song+4
SONG_TICKN  equ song+6
SONG_NSLOTS equ song+7
SONG_WAVES  equ song+8
SONG_VMAX   equ song+13
SONG_ENVTAB equ song+14
SONG_MIX    equ song+16
SONG_FREQ   equ song+80
SONG_EVENTS equ song+336

; szólamonkénti állapot (9 bájt)
VS_F        equ 0                   ; dw fázisnövekmény
VS_SLIDE    equ 2                   ; dw változás / tick
VS_VOL      equ 4
VS_DEC      equ 5                   ; lecsengés (tick / lépés)
VS_CNT      equ 6
VS_FLOOR    equ 7
VS_SLOT     equ 8                   ; hullámforma-hely
VS_SIZE     equ 9

            include "build/features.inc"   ; a dalhoz kellő részek (midi2tvc)
            include "cas.inc"

; ---- belépés ----------------------------------------------------------------
start:
            ; a BASIC az IX-et, az IY-t és az árnyékregisztereket használja
            ; (USR: csak HL, BC, DE, AF, DE', AF' szabad), ezeket a végén
            ; visszaállítjuk
            push ix
            push iy
            exx
            push bc
            push de
            push hl
            exx
            ex af, af'
            push af
            ex af, af'
            IF FEAT_CARDS
            call detect_card        ; hangkártya: azon szól (chips.inc)
            ENDIF
            IF FEAT_SHOWOUT
            call show_out           ; kiírja, min szól (a ROM-mal, még a lapozás előtt)
            ENDIF
            di
            IF FEAT_BIGMEM
            ; nagy dal: a C000h..FFFFh lapra a ROM helyett az U3 RAM (a lejátszás
            ; alatt a ROM nem kell: a megszakítás a 0038h-n a mi kezelőnk), a
            ; végén (exit) a P_SAVE szerinti lapozás vissza
            ld a, (P_SAVE)
            and 3Fh
            or 80h
            out (P_MEM), a
            ld (saved_sp), sp       ; a BASIC verme (a fenti PUSH-okkal) félre
            ld hl, HOLE_LO
            ld de, SAVE_AREA
            ld bc, HOLE_HI - HOLE_LO
            ldir
            ld sp, OWN_SP
            ld bc, (split_len)      ; ha a dal a lyukon át ér: a második fele
            ld a, b                 ; a lyukhoz, így újra folytonos
            or c
            jr z, .nosplit
            ld hl, HOLE_HI
            ld de, HOLE_LO
            ldir
.nosplit:
            ENDIF
            IF FEAT_CARDS
            ld a, (card_type)
            or a
            jp nz, chip_main
            ENDIF
            call build_tables
            jr nc, .mem_ok
            ld hl, -1               ; nincs elég memória a tábláknak
            jp exit
.mem_ok:
            call init_song
            ld a, (V_PORT06)        ; keverőtábla a 06h többi bitjével
            and 0C3h
            ld c, a
            ld hl, SONG_MIX
            ld a, (mix_page)        ; a keverőtábla lapja (build_tables)
            ld d, a
            ld e, 0
            ld b, 64
.mt:        ld a, (hl)
            add a, a
            add a, a
            or c
            ld (de), a
            inc hl
            inc de
            djnz .mt
            IF FEAT_FASTMIX
            ; gyors keverés: a szólamtáblákba közvetlenül a kimenet kerül
            ; (keverőtábla[érték] << 2, legfeljebb 5 << 2), a kezelő csak összead
            ld a, (tab_base)
            inc a                   ; a 0. lap a csend: marad 0
            ld h, a
            ld l, 0
            ld a, (SONG_NSLOTS)
            add a, a
            add a, a
            add a, a
            ld b, a                 ; B = lapok
.fp:        ld a, (hl)
            ld e, a
            ld d, 0
            push hl
            ld hl, SONG_MIX
            add hl, de
            ld a, (hl)
            pop hl
            cp 6
            jr c, .f5
            ld a, 5
.f5:        add a, a
            add a, a
            ld (hl), a
            inc l
            jr nz, .fp
            inc h
            djnz .fp
            ENDIF
            ld a, (V_PORT03)        ; billentyűzet: a 7. sor marad kiválasztva
            and 0F0h
            or 07h
            out (P_KBDROW), a
            ld a, 10                ; a CRTC kurzor-IT tiltása (mint a ROM a
            out (P_CRTCREG), a      ; magnókezelésnél: 10. regiszter = 23h)
            ld a, 23h
            out (P_CRTCDAT), a
            IF FEAT_IRQ0038
            ld hl, IRQVEC           ; a 0038h-tól a terület mentése, és oda
            ld de, saved_irq        ; a kezelő (ugrás nélkül: -10 ciklus/minta)
            ld bc, IRQ_LEN
            ldir
            ld hl, irq_code
            ld de, IRQVEC
            ld bc, IRQ_LEN
            ldir
            ELSE
            ld hl, IRQVEC           ; a megszakítás a mi kezelőnkre ugrik
            ld de, saved_irq
            ld bc, 3
            ldir
            ld a, 0C3h
            ld (IRQVEC), a
            ld hl, it_handler
            ld (IRQVEC + 1), hl
            ENDIF
            ld a, (SONG_TICKN)
            ld (tickn + 1), a
            IF FEAT_FASTMIX
            ld a, (V_PORT06)        ; a kezelő bemásolása után (FEAT_IRQ0038)
            and 0C3h
            ld (fmc + 1), a
            ELSE
            ld a, (mix_page)        ; a kezelő bemásolása után (FEAT_IRQ0038)
            ld (mixpg + 1), a
            ENDIF
            call tick_work          ; az első események
            ld ix, 0
            ld iy, 0
            exx
            ld hl, 0
            ld a, (SONG_TICKN)
            ld e, a
            exx
            ld a, (SONG_DIV)        ; mintaóra: PITCH = 4096 - osztó
            neg
            out (P_PITCHLO), a
            ld a, (V_PORT05)
            and 0C0h
            or 2Fh                  ; hang-IT be, hangjel ki (DAC), PITCH b8..b11 = F
            out (P_PITCHHI), a
            in a, (5Bh)             ; a számlánc törlése
            out (P_IRQCLR), a
            ei
.wait:      halt
            ld a, (done)
            or a
            jr z, .wait

; ---- vége -------------------------------------------------------------------
            di
the_end:
            ld a, (V_PORT05)        ; hang-IT ki
            and 0C0h
            ld (V_PORT05), a
            out (P_PITCHHI), a
            ld a, (V_PORT06)        ; csend
            and 0C3h
            ld (V_PORT06), a
            out (P_AMP), a
            ld hl, saved_irq
            ld de, IRQVEC
            IF FEAT_IRQ0038
            ld bc, IRQ_LEN          ; a 0038h-tól az eredeti (a 0. kártyahely területe is)
            ELSE
            ld bc, 3
            ENDIF
            ldir
            ld a, 10                ; a kurzor-IT vissza
            out (P_CRTCREG), a
            ld a, 03h
            out (P_CRTCDAT), a
.release:   in a, (P_KBDIN)         ; megvárjuk, hogy elengedjék a gombot
            and KEYMASK
            cp KEYMASK
            jr nz, .release
            ld a, (V_PORT03)
            out (P_KBDROW), a
            out (P_IRQCLR), a
            ld hl, 0
exit:
            IF FEAT_BIGMEM
            di
            ld (ret_hl), hl
            ld hl, SAVE_AREA        ; a BASIC verme vissza
            ld de, HOLE_LO
            ld bc, HOLE_HI - HOLE_LO
            ldir
            ld sp, (saved_sp)
            ld a, (P_SAVE)          ; a ROM vissza a 3. lapra
            out (P_MEM), a
            ld hl, (ret_hl)
            ENDIF
            ex af, af'
            pop af
            ex af, af'
            exx
            pop hl
            pop de
            pop bc
            exx
            pop iy
            pop ix
            ei
            ret

; ---- mintamegszakítás -------------------------------------------------------
; árnyékregiszterek: HL' = 3. fázis, BC' munka, D' összeg, E' tickszámláló;
; IX, IY = 1. és 2. fázis.  Ciklus: 13 (IM 1) + 10 (JP) + 230
; (FEAT_FASTMIX: keverőtábla nélkül, 219)
; FEAT_IRQ0038: a kezelő (a tick belépőjével együtt) a 0038h-ra fordítva, ide
; csak bemásoljuk (a 0038h..0038h+IRQ_LEN terület a végén visszaáll), így az
; ugrás elmarad: 13 + 230 ciklus
            IF FEAT_IRQ0038
irq_code:
            DISP IRQVEC
            ENDIF
it_handler:
            ex af, af'              ; 4
            exx                     ; 4
            out (P_IRQCLR), a       ; 11
f1:         ld bc, 0                ; 10
            add ix, bc              ; 15
f2:         ld bc, 0                ; 10
            add iy, bc              ; 15
f3:         ld bc, 0                ; 10
            add hl, bc              ; 11
            ld c, ixh               ; 8
w1:         ld b, 0                 ; 7   a tábla lapja (hullámforma + hangerő)
            ld a, (bc)              ; 7
            ld d, a                 ; 4
            ld c, iyh               ; 8
w2:         ld b, 0                 ; 7
            ld a, (bc)              ; 7
            add a, d                ; 4
            ld d, a                 ; 4
            ld c, h                 ; 4
w3:         ld b, 0                 ; 7
            ld a, (bc)              ; 7
            add a, d                ; 4
            IF FEAT_FASTMIX
fmc:        or 0                    ; 7   a 06h többi bitje (induláskor írjuk be)
            ELSE
            ld c, a                 ; 4
mixpg:      ld b, 0                 ; 7   a keverőtábla lapja (induláskor írjuk be)
            ld a, (bc)              ; 7
            ENDIF
            out (P_AMP), a          ; 11
            dec e                   ; 4
            jr z, tick_entry        ; 7
            exx                     ; 4
            ex af, af'              ; 4
            ei                      ; 4
            ret                     ; 10

; tick: a főregiszterekkel, engedélyezett megszakítással (a minták mennek)
tick_entry:
tickn:      ld e, 0                 ; minta / tick (induláskor írjuk be)
            exx
            ex af, af'
            push af
            ld a, (in_tick)         ; ha az előző tick még fut, kihagyjuk
            or a
            jr nz, .skip
            inc a
            ld (in_tick), a
            ei
            push bc
            push de
            push hl
            call tick_work
            pop hl
            pop de
            pop bc
            xor a
            ld (in_tick), a
.skip:
            pop af
            ei
            ret
            IF FEAT_IRQ0038
            ENT
irq_code_end:
IRQ_LEN     equ irq_code_end - irq_code
            ENDIF

tick_work:
            in a, (P_KBDIN)
            and KEYMASK
            cp KEYMASK
            jr z, .keys_ok
            ld a, 1
            ld (done), a
            ret
.keys_ok:
            call events
            jp voices

init_song:
            ld hl, SONG_EVENTS
            ld (ptr), hl
            IF FEAT_LOOP
            ld de, (SONG_LOOP)
            add hl, de
            ld (loop_ptr), hl
            ENDIF
            ld hl, 0
            ld (wait), hl
            xor a
            ld (done), a
            ld (in_tick), a
            ld hl, vstate
            ld b, 3 * VS_SIZE
.clr:       ld (hl), a
            inc hl
            djnz .clr
            ret

; HL = a szólam állapota (A = 0..2); BC, DE marad
voice_hl:
            push de
            ld e, a
            add a, a
            add a, a
            add a, a
            add a, e                ; * 9
            ld e, a
            ld d, 0
            ld hl, vstate
            add hl, de
            pop de
            ret

; DE = a hangjegy (A) fázisnövekménye; HL marad
note_freq:
            push hl
            ld l, a
            ld h, 0
            add hl, hl
            ld de, SONG_FREQ
            add hl, de
            ld e, (hl)
            inc hl
            ld d, (hl)
            pop hl
            ret

; ---- események --------------------------------------------------------------
events:
            ld hl, (wait)
            ld a, h
            or l
            jr z, .parse
            dec hl
            ld (wait), hl
            ld a, h
            or l
            ret nz
.parse:
            ld hl, (ptr)
.next:
            ld a, (hl)
            inc hl
            cp 0C0h
            jp nc, .short
            cp 80h
            jr c, .next             ; 00..7F: fenntartott
            cp 0B0h
            jr c, .note
            cp 0B3h
            jp c, .off
            IF FEAT_PITCH
            cp 0B6h
            jp c, .freq
            ENDIF
            IF FEAT_ENVPLAY
            cp 0B6h
            jr c, .next
            cp 0B7h
            jp c, .envnote
            jp z, .envrel
            ENDIF
            cp 0B8h
            jr c, .next
            cp 0BBh
            IF FEAT_DRUMS
            jp c, .slide
            ELSE
            jr c, .next
            ENDIF
            cp 0BEh
            jp c, .wave
            cp 0BFh
            jr nz, .next
            ld e, (hl)              ; BF lo hi: hosszú várakozás
            inc hl
            ld d, (hl)
            inc hl
            ld (ptr), hl
            ld (wait), de
            ret
.short:
            cp 0FFh
            jr z, .end
            sub 0BFh
            ld (ptr), hl
            ld l, a
            ld h, 0
            ld (wait), hl
            ret
.end:
            IF FEAT_LOOP
            ld a, (SONG_FLAGS)
            rrca
            jr nc, .finish
            ld hl, (loop_ptr)
            jr .next
            ENDIF
.finish:
            dec hl
            ld (ptr), hl
            ld a, 1
            ld (done), a
            ret
.note:                              ; 80+16*s+h, n
            ld b, a
            rrca
            rrca
            rrca
            rrca
            and 03h
            IF FEAT_ENVPLAY
            call env_off
            ENDIF
            ld c, (hl)              ; hangjegy
            inc hl
            push hl
            call voice_hl
            ld a, c
            call note_freq
            ld (hl), e              ; VS_F
            inc hl
            ld (hl), d
            inc hl
            xor a
            ld (hl), a              ; VS_SLIDE
            inc hl
            ld (hl), a
            inc hl
            ld a, b
            and 0Fh
            ld (hl), a              ; VS_VOL
            inc hl
            ld a, (SONG_DECAY)
            ld (hl), a              ; VS_DEC
            inc hl
            ld (hl), a              ; VS_CNT
            inc hl
            ld a, (SONG_FLOOR)
            ld (hl), a              ; VS_FLOOR
            pop hl
            jp .next
.off:
            sub 0B0h
            IF FEAT_ENVPLAY
            call env_off
            ENDIF
            push hl
            call voice_hl
            ld de, VS_VOL
            add hl, de
            ld (hl), 0
            pop hl
            jp .next
            IF FEAT_PITCH
.freq:                              ; B3+s lo hi: fázisnövekmény (hajlítás, vibrato)
            sub 0B3h
            ld c, (hl)
            inc hl
            ld b, (hl)
            inc hl
            push hl
            call voice_hl           ; HL = VS_F
            ld (hl), c
            inc hl
            ld (hl), b
            pop hl
            jp .next
            ENDIF
            IF FEAT_ENVPLAY
.envnote:                           ; B6 sv n e: hang burkológörbével
            ld a, (hl)
            inc hl
            ld b, a                 ; B = sv
            ld c, (hl)              ; C = hangjegy
            inc hl
            ld e, (hl)              ; E = a görbe sorszáma
            inc hl
            push hl
            push de
            rrca
            rrca
            rrca
            rrca
            and 03h
            push af                 ; a szólam
            call voice_hl
            ld a, c
            call note_freq
            ld (hl), e              ; VS_F
            inc hl
            ld (hl), d
            inc hl
            xor a
            ld (hl), a              ; VS_SLIDE
            inc hl
            ld (hl), a
            inc hl
            ld (hl), a              ; VS_VOL (a görbe lépése állítja be)
            inc hl
            ld (hl), a              ; VS_DEC: nincs lecsengés
            inc hl
            ld (hl), a              ; VS_CNT
            pop af
            add a, a
            add a, a
            add a, a
            ld e, a
            ld d, 0
            ld hl, env_v
            add hl, de
            ex (sp), hl             ; a szólam görbe-állapota a verembe, HL = görbe sorszáma (E)
            ld a, b
            and 0Fh
            ld b, a                 ; B = alaphangerő
            ld a, l                 ; a görbe címe: song + táblázat[2 * e]
            ld hl, (SONG_ENVTAB)
            ld de, song
            add hl, de
            ld e, a
            ld d, 0
            add hl, de
            add hl, de
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld hl, song
            add hl, de              ; HL = a görbe: jelzők, majd a képkockák
            ld a, (hl)
            and 0B0h
            ld c, a                 ; C = állapot
            inc hl
            ex de, hl               ; DE = az első képkocka
            pop hl                  ; a görbe-állapot
            ld (hl), e              ; +0 mutató
            inc hl
            ld (hl), d
            inc hl
            xor a
            ld (hl), a              ; +2 ismétlés eleje: nincs
            inc hl
            ld (hl), a
            inc hl
            ld (hl), c              ; +4 állapot
            inc hl
            ld (hl), b              ; +5 alaphangerő
            inc hl
            ld (hl), a              ; +6 elengedés: még nincs
            pop hl
            jp .next
.envrel:                            ; B7 s: elengedés
            ld a, (hl)
            inc hl
            push hl
            add a, a
            add a, a
            add a, a
            ld e, a
            ld d, 0
            ld hl, env_v + 6
            add hl, de
            ld (hl), 1              ; kérés: a következő lépésnél
            pop hl
            jp .next
            ENDIF
.wave:                              ; BB+s h
            IF FEAT_WAVECHG
            sub 0BBh
            ld c, (hl)
            inc hl
            push hl
            call voice_hl
            ld de, VS_SLOT
            add hl, de
            ld (hl), c
            pop hl
            jp .next
            ELSE
            inc hl                  ; egy hullámforma-hely: nincs váltás
            jp .next
            ENDIF
            IF FEAT_DRUMS
.slide:                             ; B8+s n vd lo hi
            sub 0B8h
            IF FEAT_ENVPLAY
            call env_off
            ENDIF
            ld c, (hl)              ; hangjegy
            inc hl
            ld b, (hl)              ; vd
            inc hl
            push hl
            call voice_hl
            ld a, c
            call note_freq
            ld (hl), e              ; VS_F
            inc hl
            ld (hl), d
            inc hl
            ex de, hl               ; DE = VS_SLIDE
            pop hl
            ld a, (hl)
            inc hl
            ld (de), a
            inc de
            ld a, (hl)
            inc hl
            ld (de), a
            inc de
            ld a, b
            rrca
            rrca
            rrca
            rrca
            and 0Fh
            ld (de), a              ; VS_VOL
            inc de
            ld a, b
            and 0Fh
            ld (de), a              ; VS_DEC
            inc de
            ld (de), a              ; VS_CNT
            inc de
            xor a
            ld (de), a              ; VS_FLOOR = 0
            jp .next

            ENDIF
; ---- lecsengés, csúszás, majd a megszakítás operandusai -------------------
voices:
            IF FEAT_ENVPLAY
            call env_tick
            ENDIF
            ld hl, vstate
            ld bc, w1 + 1
            call voice1
            ld bc, w2 + 1
            call voice1
            ld bc, w3 + 1
            call voice1
            ld hl, (vstate + 0 * VS_SIZE + VS_F)    ; egy-egy utasítás: a
            ld (f1 + 1), hl                         ; megszakítás nem lát
            ld hl, (vstate + 1 * VS_SIZE + VS_F)    ; félig átírt értéket
            ld (f2 + 1), hl
            ld hl, (vstate + 2 * VS_SIZE + VS_F)
            ld (f3 + 1), hl
            ret
; HL = a szólam állapota, BC = a táblalap operandusa; kilépéskor HL a következő
voice1:
            push bc
            IF FEAT_DRUMS
            ld e, (hl)              ; F += csúszás
            inc hl
            ld d, (hl)
            inc hl
            ld c, (hl)
            inc hl
            ld b, (hl)
            ex de, hl
            add hl, bc
            ex de, hl               ; DE = az új F, HL = VS_SLIDE + 1
            dec hl
            dec hl
            ld (hl), d
            dec hl
            ld (hl), e
            ld de, VS_VOL
            add hl, de              ; HL = VS_VOL
            ELSE
            ld de, VS_VOL
            add hl, de              ; HL = VS_VOL (csúszás nincs: dob nélkül)
            ENDIF
            ld a, (hl)
            ld c, a                 ; C = hangerő
            inc hl
            IF FEAT_DECAY
            ld a, (hl)              ; VS_DEC
            inc hl                  ; VS_CNT
            or a
            jr z, .nodec
            dec (hl)
            jr nz, .nodec
            ld (hl), a
            inc hl                  ; VS_FLOOR
            ld a, c
            cp (hl)
            dec hl
            jr z, .nodec
            jr c, .nodec
            dec c
            dec hl
            dec hl
            ld (hl), c              ; VS_VOL
            inc hl
            inc hl
            ELSE
            inc hl                  ; VS_CNT (lecsengés nincs a dalban)
            ENDIF
.nodec:
            inc hl                  ; VS_FLOOR
            inc hl                  ; VS_SLOT
            ld a, c                 ; lap: 0 (csend) vagy 1 + hely * 8 + szint
            or a
            jr z, .page
            inc a
            rrca
            and 0Fh                 ; szint 1..8
            ld c, a
            ld a, (hl)
            add a, a
            add a, a
            add a, a
            add a, c
.page:
            ld c, a
            ld a, (tab_base)
            add a, c
            inc hl                  ; a következő szólam
            pop de                  ; a táblalap operandusa
            ld (de), a
            ret

; ---- hullámtáblák -----------------------------------------------------------
; lap 0: csend; utána helyenként 8 lap (hangerőszint 1..8 -> csúcs 1,3,..15):
; érték = minta (0..255) * csúcs / 256, kerekítve.  CY = 1: nincs elég hely.
build_tables:
            ld hl, (song_len)       ; a táblák a program után, lapra igazítva
            ld de, song + 255
            add hl, de
            ld l, 0
            ld a, h
            ld (tab_base), a
            ld a, (SONG_NSLOTS)     ; lapok száma: 1 + helyek * 8
            add a, a
            add a, a
            add a, a
            inc a
            add a, h
            IF FEAT_BIGMEM
            ret c                   ; FFFFh fölé érne
            ENDIF
            ld (mix_page), a        ; a táblák után a keverőtábla lapja
            inc a
            ld b, a                 ; B = a táblák utáni lap
            IF !FEAT_BIGMEM         ; (nagy dalnál az U3 is RAM: a konverter ellenőrzi,
                                    ; hogy a táblák FFFFh-ig elférnek)
            ld a, (V_HIMEM + 1)     ; a BASIC verme alatt maradjon 2 lap
            sub 2
            cp b
            ret c
            ENDIF
            xor a                   ; lap 0: csend
.zero:      ld (hl), a
            inc l
            jr nz, .zero
            inc h
            ld ix, SONG_WAVES
            ld a, (SONG_NSLOTS)
            ld b, a
.slot:      push bc
            ld a, (ix + 0)
            ld (wave_id), a
            ld de, 0ACE1h           ; a zaj LFSR-je
            ld (lfsr), de
            ld c, 0                 ; C = index
.sample:    push hl
            call wave_sample        ; A = minta 0..255
            ld e, a
            ld d, 0                 ; DE = minta
            ld b, LEVELS
            push de
            pop iy                  ; IY = minta * csúcs (csúcs = 1)
.level:     push bc
            push iy
            pop bc
            ld a, c                 ; kerekítés: (minta * csúcs + 128) / 256
            add a, 80h
            ld a, b
            adc a, 0
            ld (hl), a
            inc h                   ; a következő szint lapja
            add iy, de
            add iy, de              ; csúcs += 2
            pop bc
            djnz .level
            pop hl
            inc l
            inc c
            jr nz, .sample
            ld a, h
            add a, LEVELS
            ld h, a
            inc ix
            pop bc
            djnz .slot
            or a
            ret

; A = a wave_id hullámforma C. mintája (0..255)
wave_sample:
            ld a, (wave_id)
            IF FEAT_WAVE_PULSE
            cp 1
            jr z, .pulse
            ENDIF
            IF FEAT_WAVE_TRI
            cp 2
            jr z, .triangle
            ENDIF
            IF FEAT_WAVE_SAW
            cp 3
            jr z, .saw
            ENDIF
            IF FEAT_WAVE_SINE
            cp 5
            jr z, .sine
            ENDIF
            IF FEAT_WAVE_PULSE12
            cp 6
            jr z, .pulse12
            ENDIF
            IF FEAT_WAVE_NOISE
            cp 4
            jr nz, .square
            ld de, (lfsr)           ; zaj
            ld b, 8
.n:         srl d
            rr e
            jr nc, .nx
            ld a, d
            xor 0B4h
            ld d, a
.nx:        djnz .n
            ld (lfsr), de
            ld a, e
            ret
            ENDIF
.square:    ld a, c
            rlca
            sbc a, a
            cpl                     ; 0..127: 255, 128..255: 0
            ret
            IF FEAT_WAVE_PULSE
.pulse:     ld a, c
            cp 64
            sbc a, a                ; 0..63: 255
            ret
            ENDIF
            IF FEAT_WAVE_PULSE12
.pulse12:   ld a, c
            cp 32
            sbc a, a                ; 0..31: 255
            ret
            ENDIF
            IF FEAT_WAVE_TRI
.triangle:  ld a, c
            add a, a
            ret nc
            cpl                     ; 128..255: lefelé
            ret
            ENDIF
            IF FEAT_WAVE_SAW
.saw:       ld a, c
            ret
            ENDIF
            IF FEAT_WAVE_SINE
.sine:      push hl                 ; negyed-szinusz táblából, tükrözve
            ld a, c
            bit 6, a
            jr z, .s1
            cpl                     ; 2. és 4. negyed: 63 - q
.s1:        and 63
            ld e, a
            ld d, 0
            ld hl, sine_q
            add hl, de
            ld a, (hl)
            bit 7, c
            jr z, .s2
            cpl                     ; 2. félhullám: 255 - érték
.s2:        pop hl
            ret

; round(127,5 + 127,5 * sin(2 * pi * (i + 0,5) / 256)), i = 0..63
sine_q:
            db 129, 132, 135, 138, 142, 145, 148, 151, 154, 157, 160, 163, 166, 169, 172, 175
            db 178, 181, 183, 186, 189, 192, 194, 197, 200, 202, 205, 207, 210, 212, 214, 217
            db 219, 221, 223, 225, 227, 229, 231, 233, 234, 236, 238, 239, 241, 242, 243, 245
            db 246, 247, 248, 249, 250, 251, 252, 252, 253, 253, 254, 254, 255, 255, 255, 255

            ENDIF
            IF FEAT_CARDS
            include "chips.inc"
            ENDIF

            IF FEAT_ENVPLAY
; ---- hangszer-burkológörbék a lejátszóban ----------------------------------------
; A görbe képkockái (a konverter compile_envelopes / env_table szerint): 00..3F
; hangerő; 40 h: ismétlés eleje (L), 80 h: ismétlés vége (R), C0 h: kitart (S), a
; második bájt a hangerő; FF: vége.  A léptetés a midiplay daveplay-ével azonos
; (midi2tvc.py envelope_frames): a hang hangereje = (szint * alap * 2 + 63) / 126.
; Szólamonként 8 bájt: +0 mutató (0 = nincs görbe), +2 ismétlés eleje, +4
; állapot (b4: van elengedési rész / kitart), +5 alaphangerő, +6 elengedés
; (0 = lenyomva, 1 = most engedték el, 2 = elengedve)

; A = a szólam: a görbe ki (A, BC, HL marad)
env_off:
            push hl
            push de
            push af
            add a, a
            add a, a
            add a, a
            ld e, a
            ld d, 0
            ld hl, env_v
            add hl, de
            xor a
            ld (hl), a
            inc hl
            ld (hl), a
            pop af
            pop de
            pop hl
            ret

env_tick:
            ld hl, env_v
            ld de, vstate + VS_VOL
            ld b, 3
.v:         push bc
            push de
            push hl
            ld (e_vol), de
            ld (e_entry), hl
            call env_step
            pop hl
            pop de
            ld bc, 8
            add hl, bc
            ex de, hl
            ld bc, VS_SIZE
            add hl, bc
            ex de, hl
            pop bc
            djnz .v
            ret

env_step:
            ld de, e_ptr            ; munkapéldány
            ld bc, 7
            ldir
            ld hl, (e_ptr)
            ld a, h
            or l
            ret z                   ; nincs görbe
            ld a, (e_rel)
            dec a
            jr nz, .go
            ld a, (e_state)         ; most engedték el
            and 10h
            jr z, .end              ; nincs elengedési rész: vége
            ld a, 2
            ld (e_rel), a
            ld a, (hl)
            cp 0C0h                 ; a kitartó képkocka kimarad
            jr nz, .go
            inc hl
            inc hl
.go:        ld a, (hl)
            cp 40h
            jr c, .plain
            cp 0FFh
            jr z, .end
            ld b, a                 ; B = jelző
            inc hl
            ld c, (hl)              ; C = hangerő
            inc hl
            ld a, (e_rel)
            or a
            jr nz, .lev             ; elengedés után: tovább
            ld a, b
            cp 40h
            jr z, .loop
            cp 80h
            jr z, .rep
            ld a, 10h               ; kitart (S): marad ezen a képkockán
            ld (e_state), a
            dec hl
            dec hl
            jr .lev
.loop:      dec hl                  ; L: az ismétlés eleje
            dec hl
            ld (e_loop), hl
            inc hl
            inc hl
            jr .lev
.rep:       ld hl, (e_loop)         ; R: vissza az ismétlés elejére
            ld a, h
            or l
            jr z, .end
            inc hl
            ld c, (hl)
            inc hl
            jr .lev
.plain:     ld c, a
            inc hl
.lev:       ld (e_ptr), hl
            ld a, (e_base)          ; hangerő = (szint * alap * 2 + 63) / 126
            ld b, a
            ld e, c
            ld d, 0
            ld hl, 0
            or a
            jr z, .mz
.ml:        add hl, de
            djnz .ml
.mz:        add hl, hl
            ld de, 63
            add hl, de
            ld de, 126
            xor a
.dv:        or a
            sbc hl, de
            jr c, .dd
            inc a
            jr .dv
.dd:        ld hl, (e_vol)
            ld (hl), a
            jr .save
.end:       ld hl, (e_vol)          ; a görbe vége: a hang elhallgat
            ld (hl), 0
            ld hl, 0
            ld (e_ptr), hl
.save:      ld hl, e_ptr
            ld de, (e_entry)
            ld bc, 7
            ldir
            ret

env_v:      ds 3 * 8
e_ptr:      dw 0
e_loop:     dw 0
e_state:    db 0
e_base:     db 0
e_rel:      db 0
e_vol:      dw 0
e_entry:    dw 0
            ENDIF

            IF FEAT_SHOWOUT
; ---- kiírás: min szól a zene (FEAT_SHOWOUT) ---------------------------------------
; a ROM ED_CHOUT rutinjával (RST 30h, 21h; C = karakter), mint a BASIC PRINT: a
; szöveg-képernyő kurzorához; a magyar ékezetesek a TVC kódjaival (á 90h, é 91h,
; í 92h, ő 95h)
show_out:
            ld de, so_pre
            ld b, so_pre_end - so_pre
            call so_puts
            IF FEAT_CARDS
            ld a, (card_type)
            or a
            jr nz, .card
            ENDIF
            ld de, so_int
            ld b, so_int_end - so_int
            jr so_puts
            IF FEAT_CARDS
.card:      dec a                   ; a kártya neve: so_names[típus - 1] (cím, hossz)
            add a, a
            add a, a
            ld e, a
            ld d, 0
            ld hl, so_names
            add hl, de
            ld e, (hl)
            inc hl
            ld d, (hl)
            inc hl
            ld b, (hl)
            call so_puts
            ld a, (card_port)       ; a bővítőhely: (port >> 4) - 1, 0..3
            rrca
            rrca
            rrca
            rrca
            and 0Fh
            dec a
            add a, '0'
            ld (so_slot + 2), a
            ld de, so_slot
            ld b, so_slot_end - so_slot
            ENDIF
; DE = szöveg, B = hossz (> 0)
so_puts:    ld a, (de)
            ld c, a
            push bc
            push de
            rst 30h
            db 21h                  ; ED_CHOUT
            pop de
            pop bc
            inc de
            djnz so_puts
            ret
so_pre:     db "Lej", 90h, "tsz", 90h, "s: "
so_pre_end:
so_int:     db "be", 91h, "p", 92h, "tett hang", 0Dh, 0Ah
so_int_end:
            IF FEAT_CARDS
so_slot:    db ", 0. hely", 0Dh, 0Ah
so_slot_end:
; a kártyák neve (chips.inc CARD_SN, CARD_SID, CARD_SAA, CARD_OPL sorrendjében)
so_names:   dw so_sn
            db so_sid - so_sn, 0
            dw so_sid
            db so_saa - so_sid, 0
            dw so_saa
            db so_opl - so_saa, 0
            dw so_opl
            db so_end - so_opl, 0
so_sn:      db "SN76489"                ; (egy sorba férjen: 32 karakter)
so_sid:     db "vSID 256k++"
so_saa:     db "SAA1099"
so_opl:     db "OPL2 YM3812"
so_end:
            ENDIF
            ENDIF

; ---- változók ---------------------------------------------------------------
; a dal hossza (a weboldal buildCas-a is ide írja be)
            IF FEAT_BIGMEM
saved_sp:   dw 0
ret_hl:     dw 0
split_len:  dw SPLIT_LEN            ; a lyuk utáni rész hossza (0: nincs lyuk)
song_len:   dw SONG_BYTES           ; a lyuk nélkül (induláskor összehúzzuk)
            ELSE
song_len:   dw song_end - song
            ENDIF
            IF FEAT_IRQ0038
saved_irq:  ds IRQ_LEN
            ELSE
saved_irq:  ds 3
            ENDIF
tab_base:   db 0
mix_page:   db 0
wave_id:    db 0
lfsr:       dw 0
ptr:        dw 0
loop_ptr:   dw 0
wait:       dw 0
done:       db 0
in_tick:    db 0
vstate:     ds 3 * VS_SIZE
; a keverőtábla (a 06h többi bitjével) futás közben a hullámtáblák utáni lapon

song:
            IF FEAT_BIGMEM
            IF $ + SONG_BYTES > HOLE_LO
            incbin "build/song.bin", 0, HOLE_LO - song
            ds HOLE_HI - HOLE_LO    ; a BASIC verme: itt a dal kimarad
            incbin "build/song.bin", HOLE_LO - song
SPLIT_LEN   equ SONG_BYTES - (HOLE_LO - song)
            ELSE
            incbin "build/song.bin"
SPLIT_LEN   equ 0
            ENDIF
            ELSE
            incbin "build/song.bin"
            ENDIF
song_end:
prog_end:
