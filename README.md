# Bruma (`v1.0.0`)

Gerador minimalista, ultra-leve e 100% client-side (PWA em TypeScript puro) de **ruído branco**, **ruído rosa**, **ruído marrom** e **mascaramento de fala**, com **Modo Sono**, **Modo Foco**, **modo quarto escuro (OLED)** e **telemetria completa para debug**.

**Acesse ao vivo (PWA instalável com HTTPS):** https://schizoidtwy.github.io/bruma/

## Destaques
- **Zero bloat:** TypeScript puro + Vite + Vitest, sem frameworks pesados de UI e sem dependências em runtime.
- **Processamento ultra-leve no browser:** buffers PCM/WAV sem costura (*equal-power crossfade* + normalização perceptual **BS.1770 K-weighting** em `-22 LUFS`) gerados uma única vez em **Web Worker** (~20–60 ms) e reproduzidos com CPU contínua próxima de `0%`.
- **Feito para celular e tela bloqueada:** motor principal `<audio src="blob:wav" loop>` isolado de `AudioContext` (evita suspensão no iOS Safari ao bloquear a tela), `navigator.audioSession.type = "playback"` (iOS 17+), controles na tela de bloqueio via **Media Session API**, timer guiado por relógio de parede (`timeupdate` + `visibilitychange`) e *fade-out* pré-renderizado em WAV para iOS.
- **Acessível na rede doméstica (LAN):** funciona imediatamente em `http://<ip-local>:5173` (e vira PWA instalável offline em HTTPS).
- **Portável por design:** `src/core/` é 100% TypeScript puro sem imports de DOM/Browser, pronto para futuros adaptadores nativos (Capacitor / Tauri).
- **Parâmetros baseados em literatura de sono ([docs/SLEEP_SCIENCE.md](./docs/SLEEP_SCIENCE.md)):** perfil padrão **Sono** com filtros Butterworth de 2ª ordem (HPF 30/40 Hz removendo pressão sub-grave inútil em celulares e LPF 8 kHz no branco / 13 kHz no rosa para eliminar chiado fatigante), trims perceptuais sobre BS.1770 K-weighting e **Modo Sono automático** (30/45/60/90 min: mascaramento inicial em Rosa -> crossfade imperceptível de 2 min -> Marrom suave a −4 dB -> fade-out linear em dB de 10 min até silêncio antes do 1º ciclo REM).
- **Modo Foco baseado em evidências ([docs/FOCUS_SCIENCE.md](./docs/FOCUS_SCIENCE.md)):** espectro dedicado **Mascarar fala** (`Rosa` + HPF `110 Hz` + LPF `5 kHz` inspirado em mascaramento acústico de escritório), blocos **`25/5`**, **`50/10`** e **`Contínuo`**, fade-out suave de `6 s`, botão **`+5 min`** para não cortar o *flow* e retomada por toque após pausas silenciosas.
- **Texturas, ajuste fino e mixer (modo Manual):** texturas procedurais **Ondas** e **Chuva** (loops de 2 min sem repetição perceptível), **cor contínua** de 0 a 6 dB/oitava (branco → rosa → marrom), **graves/agudos** ±6 dB e **segunda camada** (ex.: Marrom + Chuva), tudo pré-renderizado no Worker.
- **Português e inglês, histórico local e atalhos:** interface pt-BR/en, resumo do histórico no aparelho (ex.: “7 de 9 noites terminaram em silêncio”) e atalhos do PWA / links diretos (`?mode=sleep&min=45`, `?mode=focus&preset=25-5`, `?mode=manual&sound=rain`).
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

### Publicação gratuita com HTTPS (GitHub Pages / Cloudflare Pages)
O repositório já inclui [.github/workflows/deploy-pages.yml](./.github/workflows/deploy-pages.yml) e usa caminhos relativos (`base: "./"`):
- **GitHub Pages (gratuito em repositório público, ou privado no GitHub Pro):** basta ativar *Settings → Pages → Source: GitHub Actions* para publicar em `https://<usuario>.github.io/bruma/` com HTTPS automático (desbloqueando PWA offline e Clipboard API no celular).
- **Para manter o repositório privado sem custos:** conecte este repo no **Cloudflare Pages** ou **Vercel** (build command: `npm run build`, output: `dist`), ambos gratuitos com HTTPS automático.

## Documentação completa (orientada a humanos e agentes de IA)
- [AGENTS.md](./AGENTS.md) — Manual principal de onboarding para agentes (invariantes, contratos e comandos)
- [docs/SLEEP_SCIENCE.md](./docs/SLEEP_SCIENCE.md) — Evidências científicas (Riedy 2021, Basner 2026, Ebben 2021, Hugh 2014), filtros DSP e desenho do Modo Sono
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — Arquitetura hexagonal, diagramas Mermaid e plano de portabilidade
- [docs/PROJECT_MAP.md](./docs/PROJECT_MAP.md) — Mapa arquivo por arquivo com responsabilidades, exports e receitas de alteração
- [docs/DSP_AND_MOBILE_AUDIO.md](./docs/DSP_AND_MOBILE_AUDIO.md) — Matemática DSP, normalização K-weighting, áudio com tela bloqueada e HTTPS na LAN
- [docs/DEBUG_TELEMETRY.md](./docs/DEBUG_TELEMETRY.md) — Contrato completo de telemetria e API `window.__BRUMA_DEBUG__`
