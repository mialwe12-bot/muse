"""Zeichnet die ByteMusic-Emojis nach src/assets/emojis (128x128).

Aufruf: python assets/emojis/generate.py [Pfad zu chrome]
Braucht Pillow und Chrome/Chromium. Der Bot lädt neue oder geänderte Bilder
beim Start selbst zu Discord hoch (src/utils/custom-emojis.ts).
"""
import math
import pathlib
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / 'src' / 'assets' / 'emojis'
CHROME = sys.argv[1] if len(sys.argv) > 1 else r'C:\Program Files\Google\Chrome\Application\chrome.exe'
SIZE, SCALE, COLUMNS = 128, 2, 8

BLUE, GREEN, RED, ORANGE = '#6571FF', '#2FBF71', '#F04A4F', '#FF8A1F'
YELLOW, PINK, TEAL, GREY = '#FFCB1F', '#F0509B', '#1FB5AC', '#A3AEBF'
WHITE = '#FFFFFF'
# Deckkraft der dunklen Grundform; so passt sie auf helle und dunkle Oberflächen.
DIM = .42


def solid(path, opacity=1):
    """Gefüllte Form mit leicht runden Ecken."""
    return f'<path d="{path}" fill="C" stroke="C" stroke-width="8" stroke-linejoin="round" opacity="{opacity}"/>'


def line(path, width=12, opacity=1, color='C'):
    return f'<path d="{path}" fill="none" stroke="{color}" stroke-width="{width}" stroke-linecap="round" stroke-linejoin="round" opacity="{opacity}"/>'


def disc(x=64, y=64, r=56, opacity=DIM):
    return f'<circle cx="{x}" cy="{y}" r="{r}" fill="C" opacity="{opacity}"/>'


def with_badge(base, glyph, name):
    """Kleines rundes Badge unten rechts, mit freigestelltem Rand zur Grundform."""
    return (f'<mask id="{name}"><path d="M0 0h128v128H0z" fill="#fff"/><circle cx="96" cy="96" r="36" fill="#000"/></mask>'
            f'<g mask="url(#{name})">{base}</g><circle cx="96" cy="96" r="29" fill="C"/>{glyph}')


SHIELD = solid('M64 12l44 15v33c0 28-18 46-44 56-26-10-44-28-44-56V27z', DIM)
PLAY = disc() + solid('M50 40l38 24-38 24z')
PAUSE = disc() + solid('M44 42h10v44H44z M74 42h10v44H74z')
STOP = disc() + solid('M46 46h36v36H46z')
LOOP_TOP = line('M18 60v-8a22 22 0 0 1 22-22h64 M88 12l18 18-18 18', 13)
LOOP_BOTTOM = line('M110 68v8a22 22 0 0 1-22 22H24 M40 80L22 98l18 18', 13, DIM)
SPEAKER = solid('M14 48h20l28-24v80L34 80H14z', .6)


def loop_one(name):
    one = '#5865F2' if name.endswith('plain') else '#fff'
    # Nur der Pfeil: den Rest der unteren Linie verdeckt das Badge.
    arrow = line('M62 98H24 M40 80L22 98l18 18', 13, DIM)
    return with_badge(LOOP_TOP + arrow, line('M89 87l9-7v32', 9, 1, one), name)


GLYPHS = {
    'play': (BLUE, PLAY),
    'pause': (BLUE, PAUSE),
    'stop': (RED, STOP),
    'previous': (BLUE, solid('M106 24v80L44 64z') + line('M20 24v80', 14, DIM)),
    'next': (BLUE, solid('M22 24v80l62-40z') + line('M108 24v80', 14, DIM)),
    'rewind': (BLUE, solid('M62 28v72L12 64z') + solid('M116 28v72L78 73V55z', DIM)),
    'forward': (BLUE, solid('M66 28v72l50-36z') + solid('M12 28v72l38-27V55z', DIM)),
    'left': (BLUE, disc() + line('M74 40L50 64l24 24', 14)),
    'right': (BLUE, disc() + line('M54 40l24 24-24 24', 14)),
    'queue': (TEAL, with_badge(solid('M18 16h84v92H18z', DIM) + line('M32 38h56 M32 62h56 M32 86h30', 10),
                               '<path d="M89 84l18 12-18 12z" fill="#fff" stroke="#fff" stroke-width="5" stroke-linejoin="round"/>', 'queue')),
    'shuffle': (BLUE, line('M12 92h16c34 0 38-56 72-56h12 M96 18l18 18-18 18', 13)
                + line('M12 36h16c10 0 17 5 23 12 M77 80c6 7 13 12 23 12h12 M96 74l18 18-18 18', 13, DIM)),
    'loop': (BLUE, LOOP_TOP + LOOP_BOTTOM),
    'loop_one': (BLUE, loop_one('loop_one')),
    'restart': (BLUE, disc() + line('M42 50a27 27 0 1 1-4 22 M38 34v19h19', 11)),
    'mute': (GREY, SPEAKER + line('M84 48l32 32 M116 48L84 80', 13, 1, RED)),
    'volume_low': (GREY, SPEAKER + line('M82 46a26 26 0 0 1 0 36', 12)),
    'volume_high': (GREY, SPEAKER + line('M82 46a26 26 0 0 1 0 36 M98 26a54 54 0 0 1 0 76', 12)),
    'music': (PINK, '<path d="M46 96V30l62-14v66" fill="none" stroke="C" stroke-width="13" stroke-linejoin="round" opacity=".5"/>'
              + disc(32, 98, 20, 1) + disc(94, 84, 20, 1)),
    'lyrics': (PINK, solid('M22 14h84v100H22z', DIM) + line('M38 36h52 M38 56h52 M38 76h52 M38 96h26', 9)),
    'star': (YELLOW, '<path d="M64 10l17 35 39 5-29 27 8 39-35-19-35 19 8-39L8 50l39-5z" fill="C" stroke="C" stroke-width="8" stroke-linejoin="round"/>'
             '<path d="M64 6v93l35 19 5-3-9-37 27-26-2-5-37-6z" fill="#D98F00" opacity=".45"/>'),
    'settings': (GREY, line('M16 30h96 M16 64h96 M16 98h96', 11, DIM) + disc(86, 30, 15, 1) + disc(40, 64, 15, 1) + disc(76, 98, 15, 1)),
    'key': (YELLOW, line('M62 64h52v22 M92 66v16', 13, .5) + '<circle cx="38" cy="64" r="22" fill="none" stroke="C" stroke-width="15"/>'),
    'plus': (GREEN, with_badge(''.join(solid(f'M16 {y}h96v18H16z', DIM) + disc(30, y + 9, 5, 1) + line(f'M50 {y + 9}h40', 7) for y in (16, 54, 92)),
                               line('M96 82v28 M82 96h28', 9, 1, WHITE), 'plus')),
    'trash': (RED, solid('M26 44h76l-7 70H33z', DIM) + line('M16 32h96 M48 30V16h32v14 M50 60v38 M64 60v38 M78 60v38', 10)),
    'flag': (GREEN, line('M24 14v102', 13, DIM) + solid('M36 20h74L94 45l16 25H36z')),
    'lock': (RED, solid('M20 56h88v56H20z', DIM) + line('M38 54V38a26 26 0 0 1 52 0v16', 13) + disc(64, 78, 9, 1) + line('M64 80v16', 8)),
    'success': (GREEN, SHIELD + line('M42 64l16 16 30-32', 15)),
    'error': (RED, SHIELD + line('M46 46l36 36 M82 46L46 82', 15)),
    'warning': (ORANGE, solid('M64 16l52 92H12z', DIM) + line('M64 46v28', 14) + disc(64, 95, 8.5, 1)),
    'clock': (ORANGE, disc() + line('M64 32v34l22 14', 13)),
}
# Weiße Fassung für farbige Buttons.
PLAIN = {'play_plain': PLAY, 'pause_plain': PAUSE, 'stop_plain': STOP, 'loop_one_plain': loop_one('loop_one_plain')}


def icon(color, glyph):
    return f'<svg viewBox="0 0 128 128">{glyph}</svg>'.replace('"C"', f'"{color}"')


def bar(part, step):
    """Stück des Fortschrittsbalkens; `step` Viertel davon sind gefüllt."""
    shape = {'start': 'M128 46H30a18 18 0 0 0 0 36h98z', 'middle': 'M0 46h128v36H0z', 'end': 'M0 46h98a18 18 0 0 1 0 36H0z'}[part]
    left, right = {'start': (12, 128), 'middle': (0, 128), 'end': (0, 116)}[part]
    clip = f'{part}{step}'
    return (f'<svg viewBox="0 0 128 128"><clipPath id="{clip}"><path d="{shape}"/></clipPath><g clip-path="url(#{clip})">'
            f'<path d="{shape}" fill="#80848E" fill-opacity=".45"/>'
            f'<rect x="{left}" y="40" width="{(right - left) * step / 4}" height="48" fill="{BLUE}"/></g></svg>')


def equalizer():
    """Vier hüpfende Balken vor einer dunklen Spur (GIF kennt keine Halbtransparenz)."""
    frames = []
    count = 12
    for index in range(count):
        frame = Image.new('P', (SIZE, SIZE), 0)
        frame.putpalette([0, 0, 0, 0x65, 0x71, 0xFF, 0x3B, 0x41, 0x86] + [0] * 747)
        draw = ImageDraw.Draw(frame)
        for column, (phase, speed) in enumerate(((0, 1), (.35, 2), (.7, 1), (.15, 2))):
            level = .5 + .5 * math.sin(2 * math.pi * (index * speed / count + phase))
            x = 8 + column * 30
            draw.rounded_rectangle((x, 10, x + 21, 118), 10, fill=2)
            draw.rounded_rectangle((x, 118 - 30 - round(74 * level), x + 21, 118), 10, fill=1)
        frames.append(frame)
    frames[0].save(OUT / 'equalizer.gif', save_all=True, append_images=frames[1:], duration=90, loop=0, transparency=0, disposal=2)


def main():
    images = {name: icon(*spec) for name, spec in GLYPHS.items()}
    images |= {name: icon(WHITE, glyph) for name, glyph in PLAIN.items()}
    images |= {f'bar_{part}_{step}': bar(part, step) for part in ('start', 'middle', 'end') for step in range(5)}

    rows = math.ceil(len(images) / COLUMNS)
    html = ('<style>*{margin:0}body{width:%dpx;display:flex;flex-wrap:wrap}svg{width:%dpx;height:%dpx;display:block}</style>' % (SIZE * COLUMNS, SIZE, SIZE)) + ''.join(images.values())
    with tempfile.TemporaryDirectory() as folder:
        page, sheet = pathlib.Path(folder, 'sheet.html'), pathlib.Path(folder, 'sheet.png')
        page.write_text(html, encoding='utf-8')
        subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000',
                        f'--user-data-dir={pathlib.Path(folder, "profile")}', f'--force-device-scale-factor={SCALE}',
                        f'--window-size={SIZE * COLUMNS},{SIZE * rows}', f'--screenshot={sheet}', page.as_uri()],
                       check=True, capture_output=True, timeout=60)
        with Image.open(sheet) as opened:
            rendered = opened.convert('RGBA')
    edge = SIZE * SCALE
    OUT.mkdir(parents=True, exist_ok=True)
    for index, name in enumerate(images):
        x, y = index % COLUMNS * edge, index // COLUMNS * edge
        rendered.crop((x, y, x + edge, y + edge)).resize((SIZE, SIZE), Image.LANCZOS).save(OUT / f'{name}.png', optimize=True)
    equalizer()
    print(f'{len(images) + 1} Emojis in {OUT}')


if __name__ == '__main__':
    main()
