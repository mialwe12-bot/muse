"""Erzeugt src/assets/audio/neustart.ogg (Ansage vor einem Neustart).

Aufruf: python assets/audio/generate.py <pfad zu de_DE-thorsten-high.onnx>
Braucht piper-tts, numpy und av.
"""
import sys
from pathlib import Path

import av
import numpy as np
from piper import PiperVoice

# „Bott“, weil die Stimme „Bot“ wie „Boot“ ausspricht.
TEXT = "Achtung: Der Bott wird jetzt kurz neu gestartet. Danach geht es gleich weiter."
RATE = 48000
TARGET = Path(__file__).resolve().parents[2] / "src" / "assets" / "audio" / "neustart.ogg"

voice = PiperVoice.load(sys.argv[1])
chunks = list(voice.synthesize(TEXT))
source_rate = chunks[0].sample_rate
audio = np.concatenate([chunk.audio_float_array for chunk in chunks])
audio = np.concatenate([np.zeros(source_rate // 3), audio, np.zeros(source_rate // 2)])
positions = np.arange(0, len(audio) - 1, source_rate / RATE)
audio = np.interp(positions, np.arange(len(audio)), audio)
audio = audio / np.abs(audio).max() * 0.8
stereo = np.repeat((audio * 32767).astype(np.int16), 2).reshape(1, -1)

with av.open(str(TARGET), "w", format="ogg") as container:
    stream = container.add_stream("libopus", rate=RATE, layout="stereo")
    stream.bit_rate = 96000
    frame = av.AudioFrame.from_ndarray(stereo, format="s16", layout="stereo")
    frame.sample_rate = RATE
    for packet in stream.encode(frame):
        container.mux(packet)
    for packet in stream.encode(None):
        container.mux(packet)
print(f"{TARGET} ({len(audio) / RATE:.1f} s, {TARGET.stat().st_size} Bytes)")
