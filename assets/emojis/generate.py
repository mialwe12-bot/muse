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

PURPLE = ('#B57BEE', '#7B3FC4')
GREEN = ('#4FD68A', '#1F9D57')
RED = ('#FF7A7D', '#D9363B')
AMBER = ('#FFC857', '#E08E0B')

LINE = 'fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"'
SPEAKER = '<path d="M30 53h15l21-18v58L45 75H30z" fill="#fff" stroke="#fff" stroke-width="6" stroke-linejoin="round"/>'


def solid(path):
    return f'<path d="{path}" fill="#fff" stroke="#fff" stroke-width="8" stroke-linejoin="round"/>'


def line(path, extra=''):
    return f'<path d="{path}" {LINE} {extra}/>'


PLAY = solid('M48 36l42 28-42 28z')
PAUSE = solid('M43 38h11v52H43z M74 38h11v52H74z')
STOP = solid('M42 42h44v44H42z')
LOOP = line('M34 60v-4a14 14 0 0 1 14-14h42 M80 30l12 12-12 12 M94 68v4a14 14 0 0 1-14 14H38 M48 98L36 86l12-12')
LOOP_ONE = LOOP + '<path d="M59 60l7-5v20" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>'

GLYPHS = {
    'play': (PURPLE, PLAY),
    'pause': (PURPLE, PAUSE),
    'stop': (RED, STOP),
    'previous': (PURPLE, solid('M88 38v52L52 64z') + line('M38 38v52')),
    'next': (PURPLE, solid('M40 38v52l36-26z') + line('M90 38v52')),
    'rewind': (PURPLE, solid('M62 42v44L34 64z M94 42v44L66 64z')),
    'forward': (PURPLE, solid('M34 42v44l28-22z M66 42v44l28-22z')),
    'queue': (PURPLE, line('M34 42h60 M34 64h34 M34 86h34') + solid('M82 66l16 11-16 11z')),
    'shuffle': (PURPLE, line('M30 44h12c20 0 22 40 42 40h12 M30 84h12c8 0 13-6 17-13 M67 57c4-7 9-13 17-13h12 M88 32l12 12-12 12 M88 72l12 12-12 12')),
    'loop': (PURPLE, LOOP),
    'loop_one': (PURPLE, LOOP_ONE),
    'mute': (PURPLE, SPEAKER + line('M80 54l20 20 M100 54L80 74')),
    'volume_low': (PURPLE, SPEAKER + line('M80 52a17 17 0 0 1 0 24')),
    'volume_high': (PURPLE, SPEAKER + line('M80 52a17 17 0 0 1 0 24 M91 40a34 34 0 0 1 0 48')),
    'music': (PURPLE, line('M52 86V42l38-8v44') + '<circle cx="42" cy="86" r="13" fill="#fff"/><circle cx="80" cy="78" r="13" fill="#fff"/>'),
    'lyrics': (PURPLE, line('M36 40h56 M36 56h40 M36 72h56 M36 88h28')),
    'star': (PURPLE, solid('M64 32l10 21 23 3-17 16 4 23-20-11-20 11 4-23-17-16 23-3z')),
    'settings': (PURPLE, line('M34 44h60 M34 64h60 M34 84h60') + ''.join(
        f'<circle cx="{x}" cy="{y}" r="10" fill="#fff" stroke="#8E50D2" stroke-width="5"/>' for x, y in ((78, 44), (48, 64), (70, 84)))),
    'key': (PURPLE, '<circle cx="47" cy="64" r="15" fill="none" stroke="#fff" stroke-width="11"/>' + line('M64 64h34v14 M82 64v11')),
    'plus': (GREEN, line('M64 38v52 M38 64h52', 'style="stroke-width:13"')),
    'trash': (PURPLE, line('M36 44h56 M54 44v-9h20v9 M43 46l4 47h34l4-47 M57 60v19 M71 60v19', 'style="stroke-width:8"')),
    'flag': (PURPLE, line('M42 34v62') + solid('M46 38h44l-10 15 10 15H46z')),
    'success': (GREEN, line('M38 66l18 18 35-38', 'style="stroke-width:14"')),
    'error': (RED, line('M44 44l40 40 M84 44L44 84', 'style="stroke-width:14"')),
    'warning': (AMBER, line('M64 34v36', 'style="stroke-width:14"') + '<circle cx="64" cy="92" r="8.5" fill="#fff"/>'),
    'clock': (AMBER, '<circle cx="64" cy="64" r="31" fill="none" stroke="#fff" stroke-width="10"/>' + line('M64 47v18l12 8', 'style="stroke-width:9"')),
}
# Weiße Symbole ohne Hintergrund für farbige Buttons.
PLAIN = {'play_plain': PLAY, 'pause_plain': PAUSE, 'stop_plain': STOP, 'loop_one_plain': LOOP_ONE}


def badge(name, colors, glyph):
    return (f'<svg viewBox="0 0 128 128"><defs><linearGradient id="{name}" x1="0" y1="0" x2="0" y2="1">'
            f'<stop stop-color="{colors[0]}"/><stop offset="1" stop-color="{colors[1]}"/></linearGradient></defs>'
            f'<rect x="4" y="4" width="120" height="120" rx="34" fill="url(#{name})"/>{glyph}</svg>')


def bar(part, step):
    """Stück des Fortschrittsbalkens; `step` Viertel davon sind gefüllt."""
    shape = {'start': 'M128 46H30a18 18 0 0 0 0 36h98z', 'middle': 'M0 46h128v36H0z', 'end': 'M0 46h98a18 18 0 0 1 0 36H0z'}[part]
    left, right = {'start': (12, 128), 'middle': (0, 128), 'end': (0, 116)}[part]
    clip = f'{part}{step}'
    return (f'<svg viewBox="0 0 128 128"><clipPath id="{clip}"><path d="{shape}"/></clipPath><g clip-path="url(#{clip})">'
            f'<path d="{shape}" fill="#80848E" fill-opacity=".45"/>'
            f'<rect x="{left}" y="40" width="{(right - left) * step / 4}" height="48" fill="#A463E6"/></g></svg>')


def equalizer():
    frames = []
    count = 12
    for index in range(count):
        frame = Image.new('P', (SIZE, SIZE), 0)
        frame.putpalette([0, 0, 0, 0xA4, 0x63, 0xE6] + [0] * 750)
        draw = ImageDraw.Draw(frame)
        for column, (phase, speed) in enumerate(((0, 1), (.35, 2), (.7, 1), (.15, 2))):
            level = .5 + .5 * math.sin(2 * math.pi * (index * speed / count + phase))
            height = 26 + round(74 * level)
            x = 12 + column * 28
            draw.rectangle((x, 114 - height, x + 19, 114), fill=1)
        frames.append(frame)
    frames[0].save(OUT / 'equalizer.gif', save_all=True, append_images=frames[1:], duration=90, loop=0, transparency=0, disposal=2)


def main():
    images = {name: badge(name, *spec) for name, spec in GLYPHS.items()}
    images |= {name: f'<svg viewBox="0 0 128 128"><g transform="translate(64 64) scale(1.45) translate(-64 -64)">{glyph}</g></svg>' for name, glyph in PLAIN.items()}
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
