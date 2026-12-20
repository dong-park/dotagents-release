"""<프로젝트>/script.json 의 줄마다 edge-tts 로 읽어 장면별 mp3 와 줄 타이밍을 만든다.

사용: python3 tts.py <프로젝트 폴더>
  읽기: <프로젝트>/script.json  [{"id": "hook", "lines": ["…", "…"]}, …]
  쓰기: <프로젝트>/public/audio/<id>.mp3, <프로젝트>/src/timing.json
환경: VOICE(기본 ko-KR-SunHiNeural) RATE(+22%) GAP(0.1) LEAD(0.15) TAIL(0.35)
"""
import asyncio, json, os, subprocess, sys, tempfile

import edge_tts

R = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else '.')
VOICE = os.environ.get('VOICE', 'ko-KR-SunHiNeural')
RATE = os.environ.get('RATE', '+22%')
GAP = float(os.environ.get('GAP', '0.1'))
LEAD = float(os.environ.get('LEAD', '0.15'))
TAIL = float(os.environ.get('TAIL', '0.35'))


def dur(p):
    return float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p]).decode())


async def main():
    script = json.load(open(os.path.join(R, 'script.json')))
    os.makedirs(os.path.join(R, 'public', 'audio'), exist_ok=True)
    timing, tmp = [], tempfile.mkdtemp()
    for sc in script:
        lines, inputs, filt, t = [], [], [], LEAD
        for i, text in enumerate(sc['lines']):
            p = os.path.join(tmp, f"{sc['id']}-{i}.mp3")
            await edge_tts.Communicate(text, VOICE, rate=RATE).save(p)
            d = dur(p)
            lines.append({'text': text, 'start': round(t, 3), 'end': round(t + d, 3)})
            ms = int(t * 1000)
            inputs += ['-i', p]
            filt.append(f'[{i}:a]adelay={ms}|{ms},aresample=44100[a{i}]')
            t += d + GAP
        total = t - GAP + TAIL
        mix = ''.join(f'[a{k}]' for k in range(len(lines)))
        filt.append(f'{mix}amix=inputs={len(lines)}:normalize=0,apad,atrim=0:{total:.3f}[out]')
        out = os.path.join(R, 'public', 'audio', f"{sc['id']}.mp3")
        subprocess.run(['ffmpeg', '-y', '-v', 'error', *inputs, '-filter_complex', ';'.join(filt),
                        '-map', '[out]', '-b:a', '160k', out], check=True)
        timing.append({'id': sc['id'], 'duration': round(total, 3), 'lines': lines})
        print(f"{sc['id']} {total:.1f}s")
    json.dump(timing, open(os.path.join(R, 'src', 'timing.json'), 'w'), ensure_ascii=False, indent=1)
    print('total', round(sum(x['duration'] for x in timing), 1))


asyncio.run(main())
