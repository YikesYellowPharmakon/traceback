"""Cut the recording into scenes, speed up the waiting scene (labelled on screen), lay narration over each scene.

    python3 scripts/video/assemble.py <recording dir> <audio dir> <output.mp4>
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path


def run(*args):
    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', *args], check=True)


def main():
    rec, audio, output = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    marks = json.loads((rec / 'marks.json').read_text())
    durations = json.loads((audio / 'durations.json').read_text())
    parts = []
    with tempfile.TemporaryDirectory() as tmp:
        for scene, following in zip(marks, marks[1:], strict=False):
            if scene['id'] == 'stop':
                break
            length = following['start'] - scene['start']
            target = durations[scene['id']] + 0.9
            video = f'trim=start={scene["start"]:.3f}:duration={length:.3f},setpts=PTS-STARTPTS'
            if scene.get('speedup') and length > target:
                factor = length / target
                video += f',setpts=PTS/{factor:.4f}'  # The recording shows an on-screen 'sped up' badge.
                print(f'{scene["id"]}: sped up {factor:.1f}x')
                length = target
            part = Path(tmp) / f'{len(parts):02d}.mp4'
            run('-i', str(rec / 'video.webm'), '-i', str(audio / f'{scene["id"]}.aiff'),
                '-filter_complex', f'[0:v]{video},fps=30,format=yuv420p[v];[1:a]apad,atrim=0:{length:.3f}[a]',
                '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-crf', '20', '-c:a', 'aac', '-ar', '48000',
                '-t', f'{length:.3f}', str(part))
            parts.append(part)
        listing = Path(tmp) / 'parts.txt'
        listing.write_text(''.join(f"file '{p}'\n" for p in parts))
        run('-f', 'concat', '-safe', '0', '-i', str(listing), '-c', 'copy', '-movflags', '+faststart', str(output))
    probe = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(output)],
                           capture_output=True, text=True).stdout.strip()
    print(f'{output} {float(probe):.1f}s')


if __name__ == '__main__':
    main()
