"""Generates the small fixtures the Phase 0 spike benchmarks run on (nothing here is committed).

  python make_fixtures.py            # -> spike/fixtures/sample-1080x1920.mp4 and speech-60s.wav
"""
import json, os, shutil, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, 'fixtures')
DURATION = 20  # seconds; matches the 20 s 1080x1920 target in docs/browser-only.md


def run(cmd, **kw):
    print('>', ' '.join(str(c) for c in cmd))
    subprocess.run(cmd, check=True, **kw)


def video(path):
    # 9:16 H.264 + AAC, 30 fps, moving pattern, so decode/composite/encode are all exercised.
    run([
        'ffmpeg', '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', f'testsrc2=size=1080x1920:rate=30:duration={DURATION}',
        '-f', 'lavfi', '-i', f'sine=frequency=440:sample_rate=48000:duration={DURATION}',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', path,
    ])


def speech(path):
    ps1 = os.path.join(HERE, 'make_speech.ps1')
    raw = os.path.join(FIX, 'speech-raw.wav')
    run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Out', raw, '-TargetSeconds', '60'])
    # Trim to 60 s exactly, mono 16 kHz, which is what the transcriber consumes.
    run(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-i', raw, '-t', '60', '-ac', '1', '-ar', '16000', path])
    os.remove(raw)


def main():
    os.makedirs(FIX, exist_ok=True)
    video(os.path.join(FIX, 'sample-1080x1920.mp4'))
    speech(os.path.join(FIX, 'speech-60s.wav'))
    meta = {f: os.path.getsize(os.path.join(FIX, f)) for f in os.listdir(FIX) if os.path.isfile(os.path.join(FIX, f))}
    print(json.dumps(meta, indent=2))


if __name__ == '__main__':
    main()
