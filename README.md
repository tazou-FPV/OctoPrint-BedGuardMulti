# BedGuard Multi

*Your bed's sentinel — la sentinelle de votre plateau.*

An OctoPrint plugin that checks the print bed is **clear before every print, before anything heats up**.
It compares a camera snapshot with one or more reference images of the empty bed and pauses (or cancels)
the job if something is left on it: a forgotten part, a purge line, a tool…

| Bed clear → the print starts | Something left on the bed → the print is paused |
|---|---|
| ![Bed clear](docs/popup-ok.png) | ![Bed not clear](docs/popup-fail.png) |

*Interface in English and French — [version française](#en-français).*

## Why another bed checker?

Single-reference checkers struggle when the room lighting changes (ceiling light on/off, daylight, the hotend
LED glowing when the nozzle is still hot…). BedGuard Multi was built to handle that:

- **Multiple reference images** — e.g. *room light on*, *room light off*, *hot head*. The bed is considered
  clear if **any** reference matches.
- **Light-tolerant global score** — brightness and contrast are normalised inside the zone, so a lighting
  change barely affects the score.
- **Local score (small-object detection)** — the zone is scanned with a sliding window; the score is driven by
  the *worst* small square, so a small part or a thin purge line is not diluted by the rest of the bed.
- **Clear feedback** — a pop-up on the right shows the score, the closest reference and the tested view with a
  **red box on the most different spot**.

## Features

![BedGuard tab: monitoring, zone, settings and references](docs/tab.png)

- Zone editor: click 4 corners on the camera image, then drag any corner to fine-tune.
- **Photo position** button: moves the head aside and the bed to the photo position (disabled while printing).
- **Monitoring panel**: last bed check (score, time), whether PiNozCam is watching the print,
  and whether [BedGuard Notify](https://github.com/tazou-FPV/OctoPrint-BedGuardNotify) Telegram alerts are set up.
- Unlimited named reference images, with thumbnails and delete buttons.
- Threshold and action on failure (**pause** or **cancel**).
- `@BEDGUARD` command for the slicer start G-code — the job is held while the check runs, so **heating only
  starts once the bed is confirmed clear**.
- Works fully locally (OpenCV), no cloud, no account.
- Interface in **English and French**, following the OctoPrint language (*Settings → Appearance*).
- Update notifications through OctoPrint's Software Update.

## Installation

Plugin Manager → *Get More…* → *…from URL*:

```
https://github.com/tazou-FPV/OctoPrint-BedGuardMulti/archive/main.zip
```

Requires OctoPrint ≥ 1.9 and Python 3. OpenCV (`opencv-python-headless`) and NumPy are installed automatically.
On some Raspberry Pi OS images OpenCV also needs `sudo apt install libopenblas0`.

## Setup

1. **Snapshot URL** — by default `http://127.0.0.1:8080/?action=snapshot` (first OctoPi camera).
2. **Photo position** — choose a repeatable position: head out of the camera view, bed always at the same place.
   Example for an Artillery Sidewinder X2: `G28 X`, `G28 Y`, `G1 Y197`. The **Photo position** button uses this
   sequence (edit it in the JS if your printer differs).
3. **Zone** — *New photo*, then click the 4 corners of the area to watch. Keep the zone **inside the bed**,
   a few millimetres away from shiny edges and from the hotend glow. Save.
4. **References** — with the bed **completely empty**, add one reference per lighting situation
   (e.g. `light_off`, `light_on`, `hot_head`).
5. **Threshold** — run *Test now* on an empty bed and with an object on it, in each lighting situation,
   then set the threshold half-way between the lowest "empty" score and the highest "object" score
   (70–80 is typical).

## Slicer start G-code

Put the check **before any heating**, for example (Cura):

```gcode
G90
M82
M107
G91
G1 Z5 F600          ; lift the nozzle
G90
G28 X               ; head aside
G28 Y
G1 Y197 F3000       ; photo position (adapt to your printer)
G4 P1000            ; wait for the bed to settle
@BEDGUARD           ; check — pauses the job if the bed is not clear
; ... heating, homing, probing, purge ...
```

`@BEDGUARD 75` uses a one-off threshold of 75.

### Terminal commands

| Command | Action |
|---|---|
| `@BEDGUARD [threshold]` | check the bed and pause/cancel if not clear |
| `@BEDGUARD_TEST` | check and show the result without acting |
| `@BEDGUARD_REF name` | save the current view as a reference |
| `@BEDGUARD_LIST` | list the references |

## Tips

- A smart plug that powers both the printer and an LED strip above the bed gives a **constant light** at photo
  time: fewer references needed.
- A steep camera angle (looking down at the bed) sees flat leftovers much better than a grazing angle.
- If a false alarm happens in a new lighting situation, just add the current view (bed empty!) as a new reference.

## Upgrading from "BedCheck Multi"

References and settings are migrated automatically on first start. The old `@BEDCHECK…` commands still work
(with a warning in the log) — replace them with `@BEDGUARD…` when convenient.

---

## En français

**BedGuard Multi** vérifie que le plateau est **vide avant chaque impression, avant toute chauffe**. Il compare
la photo de la caméra à une ou plusieurs images de référence du plateau vide et met l'impression en pause
(ou l'annule) s'il reste quelque chose : pièce oubliée, ligne de purge, outil…

| Plateau vide → l'impression démarre | Objet oublié → l'impression est mise en pause |
|---|---|
| ![Plateau vide](docs/fr/popup-ok.png) | ![Plateau non vide](docs/fr/popup-fail.png) |

- **Plusieurs références** (plafonnier allumé / éteint, tête chaude…) : le plateau est validé si l'une correspond.
- **Score global** insensible aux changements de luminosité, **score local** qui repère les petits objets.
- **Popup** avec le score, la référence la plus proche et la vue testée (cadre rouge sur l'endroit suspect).
- Éditeur de zone à la souris, bouton **Position photo** (désactivé pendant une impression), seuil et action réglables.
- Encart **Surveillance** : dernier contrôle du plateau, surveillance PiNozCam pendant l'impression, alertes Telegram (BedGuard Notify).
- Interface en **français et en anglais**, selon la langue d'OctoPrint (*Réglages → Appearance*).
- Tout fonctionne en local, sans cloud.

Mise en place : ajoutez `@BEDGUARD` dans le G-code de démarrage du slicer, **avant la chauffe**, après avoir
placé le plateau en position photo. Prenez une référence par situation d'éclairage (plateau bien vide), puis
réglez le seuil entre le score le plus bas « vide » et le plus haut « avec objet ».

![Onglet BedGuard : surveillance, zone, réglages et références](docs/fr/tab.png)

## Credits

Inspired by [BedReady](https://github.com/jneilliii/OctoPrint-BedReady) by jneilliii, which pioneered
camera-based bed checking in OctoPrint. BedGuard Multi is an independent implementation.

## License

[AGPL-3.0-or-later](LICENSE) — like OctoPrint itself.
