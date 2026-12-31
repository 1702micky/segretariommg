# Riproduzione QA sintetica (Linux offline dopo provisioning)

Checkout rilascio v0.16.119 in repo/. Installare in directory separate Python 3.12 transcribe-cpp e transcribe-cpp-native 0.6.0 in deps/, numpy e scipy, Piper TTS 1.3.0 in piperdeps/, opzionalmente faster-whisper 1.2.1/CTranslate2 4.9.5 in whisperdeps/. Non usare credenziali o dati reali. Modelli/pesi non inclusi; download manuale da fonte pubblica verificata e uso locale, rispettando le licenze.

GGUF in models/:
- cohere-transcribe-2.0-nano-Q4_K_M.gguf / handy-computer/cohere-transcribe-2.0-nano-gguf revisione e964315c3683c5c767418452ccce0819f455ac11 / SHA256 96685bb54510d43e6cd7c729d02931a232466721cc4de3cec5d5d4f3438bcf81
- Q8_0 ASR stessa revisione / SHA256 2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89
- Nemotron-3-Diarization-Q8_0.gguf / handy-computer/Nemotron-3-Diarization-gguf revisione dfb4385f5adcd8a108821404b787dbf3835b4590 / SHA256 8bb6dbb3de10c94f2b413e83e0219f6a7c4a86e3a9be3074e2b46e17b9770028.
Licenze Cohere Apache-2.0, Nemotron OpenMDW 1.1.

Piper voices/ source rhasspy/piper-voices rev 8d2c956a41f53fda9e69322732b123196795ab29: it/it_IT/paola/medium/it_IT-paola-medium.onnx SHA256 f9b8658aa8c01f8280aa88488f6e7643a639b6225a81514c40440a01f6364a20; it/it_IT/riccardo/x_low/it_IT-riccardo-x_low.onnx SHA256 1368de15f123275a7ef951c9e5e30be0f58a032daa14a0da44037443c1d1d21b; it/it_IT/serena/medium/it_IT-serena-medium.onnx SHA256 fe4e26b2c1236e2a44d2e295cad564d94a0d8b0a9fca1ccdfd70dd4af3116eb5, con .onnx.json alla stessa revisione. Verificare licenza delle singole voci; nessuna redistribuzione qui.

Whisper opzionale: [Systran/faster-whisper-small](https://huggingface.co/Systran/faster-whisper-small), MIT, rev 536b0662742c02347bc0e980a01041f333bce120, model.bin 483546902 B SHA256 3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671, config.json/tokenizer.json/vocabulary.txt git blob ID e5047537059bd8f182d9ca64c470201585015187/7818adb6de9fa3064d3ff81226fdd675be1f6344/c9074644d9d1205686f16d411564729461324b75. [Motore ufficiale MIT](https://github.com/SYSTRAN/faster-whisper). Directory whisper-small/.

In una copia separata della cartella QA predisposta:
```bash
PYTHONPATH="$PWD/piperdeps" python synthetic_visits.py
PYTHONPATH="$PWD/piperdeps" python synthetic_visits_alt.py
PYTHONPATH="$PWD/deps:$PWD/repo" python benchmark_visits.py
PYTHONPATH="$PWD/deps:$PWD/repo" python benchmark_alt.py
PYTHONPATH="$PWD/deps:$PWD/whisperdeps:$PWD/repo" HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 python benchmark_whisper.py
python metrics_v2.py
```
Genera solo PCM sintetico, no audio reale, modelli già locali. I WAV non sono inclusi; hash del run originale nell'evidenza, la rigenerazione Piper può differire. Mantenere i JSON originali in una directory separata. Il benchmark misura condizioni artificiali; non prova accuratezza clinica e non autorizza uso su dati reali.
