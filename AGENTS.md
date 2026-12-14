# AGENTS.md

This file provides guidance to Codex when working with code in this repository.

## Project Overview

HackUTD organization website — a single-page Next.js 16 App Router site for the largest 24-hour hackathon in Texas. The page is composed of sequential full-screen sections (Navbar, Hero, Mission, DirectorsMessage, Constellation, Projects, Timeline, Sponsors, Footer) assembled in `app/page.tsx`.

## Commands

- `npm run dev` — local dev server at localhost:3000. **Agents must NOT start this.** The user runs the dev server and verifies visual/scroll behavior themselves; finish the code and hand it back for feedback.
- `npm run build` — production build (run before PRs)
- `npm run lint` — ESLint with Next.js Core Web Vitals + TypeScript rules (run before PRs)

No test runner is configured.

Known pre-existing lint errors (not introduced by new work): `react-hooks/immutability` in `app/components/hero/`, `react-hooks/refs` in `app/components/sponsors/Sponsors.tsx`.

## Architecture

- **Stack**: Next.js 16, React 19, TypeScript (strict), Tailwind CSS v4, GSAP for animations
- **Font**: Satoshi (local woff2 in `app/fonts/`, loaded via `next/font/local`, exposed as `--font-satoshi`)
- **Design tokens**: brand palette and semantic colors defined as `@theme inline` in `app/globals.css` — not in a Tailwind config file
- **Import alias**: `@/*` maps to project root
- **Assets**: Images referenced from code live in `app/assets/<section>/` and are statically imported (`import art from "@/app/assets/hero/skyline.webp"`), so `next/image` reads intrinsic dimensions from the file and a missing file fails the build. Never hand-write an image's width/height/aspect in code — derive it from the import (`art.width / art.height`); for CSS `url()` or SVG `<image href>` use `art.src`. `public/` is only for files that need a stable runtime URL: `models/*.glb` (Three.js loader), `Sponsorship-Packet.pdf` (shared link), and `officers/` headshots (referenced from `officer-teams.json`, which cannot import). Do not name asset files `icon.*`, `apple-icon.*`, `opengraph-image.*`, `twitter-image.*`, or `favicon.ico` inside `app/` — those are App Router metadata conventions.

## Key Patterns

- **GSAP + ScrollTrigger**: Hero section uses scroll-driven GSAP timelines for parallax skylines and a comet reveal animation. Animation parameters are centralized in `app/components/hero/sceneConfig.ts`. Components that use GSAP must be `"use client"` and call `gsap.registerPlugin(ScrollTrigger)`.
- **Reduced motion**: GSAP animations check `prefers-reduced-motion` and fall back to static states.
- **Animated section structure**: For animation-heavy sections such as Hero and Mission, keep the folder organized around a main `Section.tsx` plus a colocated `sceneConfig.ts`. Put scroll ranges, timing values, copy, layout constants, and other tunables in `sceneConfig.ts`; keep the TSX focused on refs, rendering, and timeline wiring.
- **Motion hooks**: Prefer shared client hooks such as `useIsMobile` and `usePrefersReducedMotion` for responsive animation branching instead of repeating inline media query listeners inside section components.
- **Seeded randomness**: Star positions use a deterministic PRNG (not `Math.random()`) so layout is consistent across renders.

## Conventions

- TypeScript strict mode, 2-space indent, semicolons, double quotes
- PascalCase component files, one component per file in `app/components/`
- Conventional Commits: `feat:`, `fix:`, `chore:`, etc.
- Utility-first Tailwind in JSX; custom CSS only for keyframes/animations in `globals.css`

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
