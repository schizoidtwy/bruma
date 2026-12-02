# Bruma

Gerador minimalista, ultra-leve e 100% client-side (PWA em TypeScript puro) de **ruído branco**, **ruído rosa** e **ruído marrom**, com **timer de descanso** resistente a tela bloqueada e **modo debug com telemetria completa**.

## Destaques
- **Zero bloat:** TypeScript puro + Vite + Vitest, sem frameworks pesados de UI e sem dependências em runtime.
- **Processamento ultra-leve no browser:** buffers PCM/WAV sem costura (*equal-power crossfade* + normalização perceptual **BS.1770 K-weighting** em `-22 LUFS`) gerados uma única vez em **Web Worker** (~20–60 ms) e reproduzidos com CPU contínua próxima de `0%`.
- **Feito para celular e tela bloqueada:** motor principal `<audio src="blob:wav" loop>` isolado de `AudioContext` (evita suspensão no iOS Safari ao bloquear a tela), `navigator.audioSession.type = "playback"` (iOS 17+), controles na tela de bloqueio via **Media Session API**, timer guiado por relógio de parede (`timeupdate` + `visibilitychange`) e *fade-out* pré-renderizado em WAV para iOS.
- **Acessível na rede doméstica (LAN):** funciona imediatamente em `http://<ip-local>:5173` (e vira PWA instalável offline em HTTPS).
- **Portável por design:** `src/core/` é 100% TypeScript puro sem imports de DOM/Browser, pronto para futuros adaptadores nativos (Capacitor / Tauri).
- **Modo Debug para humanos e agentes:** ative com `?debug=1`, `Ctrl+Shift+D` ou pelo botão `DBG`, e inspecione `window.__BRUMA_DEBUG__.getSnapshot()`.

## Como rodar

```bash
npm install
npm run dev          # acessível na LAN em http://<seu-ip>:5173
```

### Build, testes e tamanho do bundle

```bash
npm test             # suíte completa de testes unitários (DSP, FFT, loudness, WAV, timer, store, telemetria)
npm run build        # typecheck estrito + build de produção em dist/
npm run size         # relatório de tamanho raw e gzip de cada artefato
npm run preview      # serve dist/ na rede doméstica (porta 4173)
```

## Documentação completa (orientada a humanos e agentes de IA)
- [AGENTS.md](./AGENTS.md) — Manual principal de onboarding para agentes (invariantes, contratos e comandos)
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — Arquitetura hexagonal, diagramas Mermaid e plano de portabilidade
- [docs/PROJECT_MAP.md](./docs/PROJECT_MAP.md) — Mapa arquivo por arquivo com responsabilidades, exports e receitas de alteração
- [docs/DSP_AND_MOBILE_AUDIO.md](./docs/DSP_AND_MOBILE_AUDIO.md) — Matemática DSP, normalização K-weighting, áudio com tela bloqueada e HTTPS na LAN
- [docs/DEBUG_TELEMETRY.md](./docs/DEBUG_TELEMETRY.md) — Contrato completo de telemetria e API `window.__BRUMA_DEBUG__`
