# UniSave — Premium Universal Media Downloader

> **Everything you want to save. In one place.**

UniSave is a modern, dark-themed, minimalist universal media utility designed to provide a dignified, distraction-free experience for archiving video and audio streams across major digital platforms.

---

## Current Status: Phase 1 Completed

- **Phase 1: Frontend Design and Implementation** (Completed)
  - Next.js App Router (14.2)
  - TypeScript & strict type checking
  - Tailwind CSS with bespoke dark aesthetic
  - Lucide React iconography
  - Real frontend interactions: URL validation, clipboard API integration, clear input, enter-key submit, responsive states
  - Explicitly labelled **Simulated Demo Mode** (zero fake downloads, zero fake percentages)
  - iPhone Safari and mobile responsive touch-target optimization (`viewport-fit=cover`, safe-area insets)
  - SEO metadata and accessible modal overlays for Privacy & Terms

- **Phase 2: Media Extraction Engine** (Upcoming)
  - Backend integration for stream resolution, DASH/HLS audio-video muxing, and format conversion.

---

## Design System

| Element | Specification |
| :--- | :--- |
| **Background** | `#0B0C10` (Deep obsidian) |
| **Card / Surface** | `#14161D` (Subtle elevation) |
| **Secondary Border**| `#1C1F29` |
| **Primary Accent** | `#7775FF` (Violet focus & action) |
| **Secondary Accent**| `#A78BFA` (Light lavender highlight) |
| **Text Primary** | `#F5F5F7` (High-contrast white) |
| **Text Muted** | `#9295A5` (Neutral secondary) |
| **Typography** | Inter (`next/font/google`) |

---

## Supported Sources

- **YouTube** (Videos, Shorts, Music)
- **Instagram** (Reels, Posts)
- **Facebook** (Public Videos & Watch)
- **TikTok** (Videos & Sounds)
- **X / Twitter** (Videos & Media clips)
- **Reddit** (v.redd.it stream clips)
- **Vimeo** (HD & 4K Progressive streams)
- **Pinterest** (Video Pins)
- **SoundCloud** (HQ Audio tracks)
- **Direct Media URLs** (.mp4, .mp3, .webm, .m4a)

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