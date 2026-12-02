# UniSave — Premium Universal Media Downloader

> **Everything you want to save. In one place.**

UniSave is a modern, dark-themed, minimalist universal media utility designed to provide a dignified, distraction-free experience for archiving video and audio streams across major digital platforms.

---

## Current Status: Direct Media Integration Active

- **Frontend & Security Architecture**
  - Next.js App Router (14.2) with TypeScript (`strict: true`)
  - Tailwind CSS dark utility UI with iPhone Safari safe-area and touch-target optimization
  - Real header inspection (`POST /api/inspect`), opaque one-time ticket issuance (`POST /api/download/ticket`), and streamed direct delivery (`GET /api/download`)
  - SSRF-hardened DNS-pinned transport, distributed Upstash Redis rate limiting & concurrency leases, and magic-byte verification (100 MB provisional cap)
  - Recognized third-party social networks are explicitly marked **Restricted** and excluded from public downloading

---

## Supported Scope

- **Direct Public Media URLs (Active):** `.mp4`, `.mp3`, `.webm`, `.m4a`, `.mov`, `.mkv`, `.ogg`, `.wav`
- **Social Platforms (Restricted):** YouTube, Instagram, Facebook, TikTok, X (Twitter), Reddit, Vimeo, Pinterest, SoundCloud

*Notice: Availability depends on platform permissions and supported integrations.*

---

## Getting Started

### Prerequisites

- Node.js 18.17+ or 20+
- npm 9+

### Development

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to explore the interface.

### Production Build

```bash
npm run build
npm start
```

---

## Repository

- **Owner**: `purendharbolli`
- **Repository**: `unisave`
- **Branch**: `main`
- **Remote**: `https://github.com/purendharbolli/unisave.git`