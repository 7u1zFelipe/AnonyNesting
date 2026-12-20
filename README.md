# AnonyNesting

**AnonyNesting** é um aplicativo desktop de encaixe industrial (*nesting*) para corte a laser e CNC, desenvolvido em **pt-BR** com motor geométrico nativo em **Rust** (`i_overlay`), execução paralela com `worker_threads` e atualizações automáticas via **GitHub Releases**.

**Por:** Luiz Felipe

## Principais recursos

- **Motor geométrico nativo em Rust** (`native/nfp-engine.node`) com fallback automático em JavaScript puro.
- **Processamento paralelo** com pool persistente de `worker_threads` e cache LRU de NFP.
- **Interface 100% em português do Brasil (pt-BR)** com tema **Claro** e **Escuro** (padrão WCAG 2.2 AA).
- **Unidades configuráveis:** `mm`, `cm` e `Polegadas`.
- **Duplicação rápida de peças** (`Ctrl+D` / `Cmd+D` ou botão na barra de ferramentas).
- **Visualização em tempo real do encaixe** em múltiplas chapas com destaque de linhas comuns mescladas.
- **Atualizações via GitHub Releases:**
  - Na versão **instalada (NSIS)**: verificação, download com barra de progresso, cancelamento e reinício seguro com confirmação se houver trabalho aberto.
  - Na versão **portátil**: verificação de nova versão e abertura direta da página oficial da Release no GitHub.
  - Opção **Buscar atualizações** e preferência **Verificar atualizações ao iniciar** em **Configurações**.

## Download

Baixe a versão mais recente em [GitHub Releases](https://github.com/7u1zFelipe/AnonyNesting/releases/latest):

- **`AnonyNesting-Setup-<versão>.exe`**: instalador Windows x64 com suporte a atualização automática no aplicativo.
- **`AnonyNesting-Portable-<versão>.exe`**: executável portátil Windows x64 (sem instalação; atualizações via download manual no GitHub).

## Desenvolvimento

### Pré-requisitos

- **Node.js** 20+ (testado com Node 24)
- **Rust / Cargo** (opcional, necessário apenas para recompilar o motor nativo em `native/nfp-engine`)

### Comandos

```bash
# Instalar dependências
npm install

# Compilar o motor nativo em Rust (gera native/nfp-engine.node)
npm run build:native

# Executar em modo de desenvolvimento
npm start

# Executar a suíte de testes unitários
npm test

# Gerar os executáveis Windows em dist/ (NSIS + Portable + latest.yml)
npm run dist
```

## Publicando uma nova Release

1. Atualize `version` em `package.json` (ex.: `2.1.0`).
2. Execute `npm test` e `npm run dist`.
3. Publique a tag e os 4 artefatos gerados em `dist/` (sem espaços nos nomes):

```bash
gh release create v2.1.0 \
  "dist/AnonyNesting-Setup-2.1.0.exe" \
  "dist/AnonyNesting-Setup-2.1.0.exe.blockmap" \
  "dist/AnonyNesting-Portable-2.1.0.exe" \
  "dist/latest.yml" \
  --title "AnonyNesting v2.1.0" \
  --generate-notes
```

O `latest.yml` e o `.blockmap` garantem a verificação SHA-512 e o download incremental pelo `electron-updater` na edição instalada (NSIS).

## Créditos e licença

O AnonyNesting é baseado no projeto open source [Deepnest](https://github.com/Jack000/Deepnest) (por Jack Qiao) e no [SVGNest](https://github.com/Jack000/SVGnest), distribuído sob a licença **GPLv3**.
