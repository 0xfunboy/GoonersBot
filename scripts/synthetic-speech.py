"""Generate 100 original synthetic speech checks without recording or sending audio."""
import ctypes as c
import json
from pathlib import Path
import subprocess
import sys

out = Path(sys.argv[1])
out.mkdir(mode=0o700, exist_ok=False)
engine = c.CDLL('libespeak-ng.so.1')
rate = engine.espeak_Initialize(2, 0, None, 0)
assert rate > 0
pcm = bytearray()

@c.CFUNCTYPE(c.c_int, c.POINTER(c.c_short), c.c_int, c.c_void_p)
def receive(samples, size, events):
    if samples and size:
        pcm.extend(c.string_at(samples, size*2))
    return 0

engine.espeak_SetSynthCallback(receive)
names = ['Anna','Chiara','Bruno','Matteo','Elisa','Giorgio','Lucia','Pietro','Sofia','Marco']
hours = ['otto','nove','dieci','undici','dodici','tredici','quattordici','quindici','sedici','diciassette']
cases = []
for i in range(100):
    n, h = names[i%10], hours[(i*3+i//10)%10]
    group = i//10
    language = 'it' if group < 7 else 'en' if group==7 else 'es'
    text = [
        f'{n} ci vediamo domani alle {h} davanti alla stazione',
        f'La partita inizia alle {h} di sabato e {n} porta il pallone',
        ['sì','no','va bene','grazie','ciao','pronto','più tardi','domani','forse','eccomi'][i%10],
        f'Ricorda a {n} di ritirare il pacco alle {h}',
        f'Il treno per Bologna parte alle {h} dal secondo binario',
        f'Non cancellare la riunione delle {h} con {n}',
        f'Ho mandato a {n} il nuovo calendario della squadra',
        f'Please ask {n} about the new schedule for Monday',
        f'Mañana vamos a visitar a {n} para hablar del proyecto',
        '',
    ][group]
    pcm.clear()
    if text:
        assert engine.espeak_SetVoiceByName(language.encode()) == 0
        assert engine.espeak_SetParameter(1, 138 + i%5 * 12, 0) == 0
        b = text.encode('utf8')
        assert engine.espeak_Synth(b, len(b)+1, 0, 1, 0, 1, None, None) == 0
        assert len(pcm)>1000
    else:
        pcm.extend(bytes(rate*(2+i%4)))
    file = f'{i:03}.ogg'
    processing = ['-af', 'highpass=f=180,lowpass=f=3200'] if group==5 else []
    subprocess.run(['/usr/bin/ffmpeg','-loglevel','error','-f','s16le','-ar',str(rate),'-ac','1','-i','pipe:0',*processing,'-c:a','libopus',str(out/file)],input=pcm,check=True)
    cases.append(dict(file=file,language=language if text else 'silence',text=text,name=n if n in text else '',hour=h if h in text else '',split='holdout' if i%10>=7 else 'dev'))
(out/'manifest.json').write_text(json.dumps(cases,ensure_ascii=False,indent=2))
