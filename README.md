# Open Voice Agent

[![CI](https://github.com/AI-07223/open-voice-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/AI-07223/open-voice-agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Open source under the [MIT license](LICENSE). **There is no hosted demo and no shared API key**: you run it yourself with your own local models or your own provider key. Keys are read from your local `.env.local` or the Settings panel and are never committed (`.env*`, `data/` and build output are git-ignored).

**Tests and evaluation.** `npm test` runs 68 unit tests (providers, config, memory index, chat, text, audio helpers, API routes). `npm run eval` runs an offline retrieval check of the memory search over a fixed fixture: recall@3 is 90% (9 of 10 queries). It uses a simple hashed bag-of-words embedder, so it checks the ranking code and the fixture, not the quality of a real embedding model; the one miss is a query that shares no words with its target fact.


A local personal AI that talks with you in the browser, thinks with **any model — local or cloud** (LM Studio, Ollama, vLLM, OpenAI, Anthropic, Gemini, Groq, OpenRouter…), speaks with **local neural TTS**, listens through **local whisper**, and remembers conversations as **meaning** — searchable across chats.

## Run it

1. **Chat model** — start any OpenAI-compatible server, e.g. **LM Studio**: load a chat model and start the local server on port `1234`. (Ollama, vLLM, OpenAI, Anthropic, Gemini also work — see [Providers](#providers).)
2. **Copy `.env.example` to `.env.local`** and adjust the model names.
3. From this folder:

```bash
npm install
npm run dev
```

4. Open [http://127.0.0.1:3000](http://127.0.0.1:3000).

Everything is configurable at runtime from the **⚙ Settings** panel (stored in `data/config.json`, which overrides env vars). No restart needed.

## What's under the hood

| Capability | Default | Options |
|---|---|---|
| **Chat LLM** | LM Studio (OpenAI-compatible, `http://127.0.0.1:1234/v1`) | Anthropic, Gemini, any OpenAI-compatible endpoint |
| **Speech-to-text** | faster-whisper-server (`http://127.0.0.1:8001/v1`) | LM Studio whisper, any OpenAI-compatible `/audio/transcriptions`, or the browser's Web Speech API (legacy) |
| **Text-to-speech** | Kokoro-82M — local neural TTS | OpenAI-compatible `/audio/speech`, browser `speechSynthesis` fallback |
| **Embeddings** (memory search) | LM Studio `text-embedding-nomic-embed-text-v1.5` | Any OpenAI-compatible `/embeddings` |

- **Any model**: every capability talks to a small provider interface (`src/lib/providers/`). A new backend is one adapter file.
- **Voice**: the mic is captured in the browser with **Silero VAD** (self-hosted, no CDN), utterances are transcribed locally, replies are synthesized per sentence and streamed to an `AudioContext` with barge-in (interrupt mid-sentence) and echo filtering.
- **Memory**: every turn is embedded and stored in `data/memory/index.json`. At chat time the latest message is matched against *everything said before, in every conversation* (cosine search, top-3), and the hits are injected into the system prompt as "Remembered from earlier conversations". Conversations also compress into a rolling **summary** + durable **facts** (editable in the UI).
- **Conversations**: JSON files under `data/conversations/`; browse, resume, rename, and delete from the **🗂 History** panel.

## Providers

`LLM_PROVIDER` selects the family; `.env.local` values are defaults, the Settings UI overrides them at runtime.

```bash
# OpenAI-compatible (LM Studio, Ollama, vLLM, OpenAI, Groq, OpenRouter, Together, Mistral…)
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=http://127.0.0.1:1234/v1
LLM_API_KEY=            # empty for local servers
LLM_MODEL=              # empty = auto-pick from the provider's model list

# Anthropic (native API)
LLM_PROVIDER=anthropic
LLM_API_KEY=sk-ant-...
LLM_MODEL=claude-sonnet-4-5

# Google Gemini (native API)
LLM_PROVIDER=google
LLM_API_KEY=...
LLM_MODEL=gemini-2.5-flash
```

Same pattern for `EMBED_*`, `STT_*`, `TTS_*` (e.g. `STT_PROVIDER=openai-compatible`, `STT_BASE_URL=http://127.0.0.1:8001/v1`, `STT_MODEL=tiny`).

### Local speech-to-text (whisper)

Recommended: [faster-whisper-server](https://github.com/fedirz/faster-whisper-server) — an OpenAI-compatible whisper server:

```bash
pip install faster-whisper-server
# first start downloads the model; the tiny/base models are good for voice chat
python -m faster_whisper_server tiny --port 8001
```

Then set `STT_BASE_URL=http://127.0.0.1:8001/v1`, `STT_MODEL=tiny` (leave `STT_MODEL` empty to auto-pick).

> Note: faster-whisper-server 0.0.2 has a packaging bug — it fails to start with `FileNotFoundError: pyproject.toml`. Fix: create a file `pyproject.toml` in the site-packages folder containing `[project]` + `version = "0.0.2"` (one line each).

LM Studio can also transcribe if you load a whisper model in its **Speech-to-Text** tab and point `STT_BASE_URL` at it.

### Local text-to-speech (Kokoro)

The default. On first use the ~330 MB ONNX model downloads from Hugging Face (cached afterwards — fully offline). Pick a voice with `TTS_VOICE` (e.g. `af_heart`, `am_michael`) or in Settings. If the TTS route ever fails, the app automatically falls back to the browser voice.

## Development

```bash
npm run dev          # dev server
npm test             # vitest (63 tests: providers, memory, routes, UI)
npm run typecheck    # tsc --noEmit
npm run lint         # eslint
npm run build        # production build
```

## Notes & known limitations

- **Barge-in with a local STT**: the mic hears the speakers, so mid-sentence interrupts are filtered by transcript echo-detection; for crisp interrupts use headphones or set STT to the browser's recognition.
- **Chrome/Edge** are the best-tested browsers; Firefox works for the local voice pipeline (no Web Speech API dependency).
- The `sharp` transitive dependency of kokoro-js ships known CVEs (image parsing only — unused by TTS); watch [GHSA-f88m-g3jw-g9cj](https://github.com/advisories/GHSA-f88m-g3jw-g9cj) and swap the TTS package when a patched upstream appears.
- Conversation data is plain JSON in `data/` (gitignored). `node:sqlite` is the documented upgrade path if the index outgrows in-memory cosine search.
- Single-user, localhost/LAN: there is intentionally no auth on the API routes.
