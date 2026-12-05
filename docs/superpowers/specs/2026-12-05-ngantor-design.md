# Ngantor: Spesifikasi Desain

- **Tanggal:** 2026-12-05
- **Creator:** Rizz
- **Status:** disetujui lewat sesi brainstorming, menunggu review dokumen
- **Mockup:** `mockup/index.html` (simulasi interaktif, disetujui)

## 1. Ringkasan

Ngantor ("ngantor", slang Indonesia untuk *pergi ke kantor*) adalah kantor virtual pixel art 2D top-down yang menggambarkan agent AI sedang bekerja. Setiap sesi Claude Code, agent Hermes (Telegram), dan agent lain muncul sebagai karakter yang berjalan ke meja, rak buku, meja rapat, atau sofa sesuai aktivitasnya. Kantor ini dibuka secara online dan nyaman dipakai di HP.

Proyek ini open source (MIT) dan self-hostable: satu kode bisa di-deploy ke Cloudflare (Workers + Durable Objects) atau ke VPS (Bun + Docker).

### Tujuan
- Melihat sekilas apa yang sedang dikerjakan semua agent, dari mana saja.
- Tahu kapan agent **menunggu kamu** (butuh izin atau jawaban).
- Tidak pernah memperlambat atau mengganggu agent.
- Tidak membocorkan detail kerja ke publik.

### Bukan tujuan versi pertama (YAGNI)
- Mengirim perintah ke agent dari web. Arsitektur disiapkan, tapi fitur ini tidak dibangun.
- Banyak akun atau tim.
- Riwayat aktivitas jangka panjang atau analitik.
- Chat antar pengguna seperti Gather Town.

## 2. Keputusan utama

| Topik | Keputusan |
|---|---|
| Gaya visual | Pixel art 2D top-down (ala Gather Town) |
| Engine | Phaser 3; peta dibuat di Tiled (`office.json`) |
| Hosting | Self-hostable: Cloudflare Workers + Durable Objects (rilis pertama), Bun + Docker (fase 3) |
| Visibilitas | Publik melihat status umum; detail hanya setelah login. Penyaringan dilakukan **di server** |
| Akun | Satu akun pemilik di versi pertama |
| Pemetaan karakter | Satu sesi = satu karakter; subagent = karakter "Asisten · ‹tipe›" sementara; Hermes = karakter tetap |
| Batas tampil | Maksimal 8 karakter; idle setelah 5 menit, pulang setelah 30 menit |
| Lisensi | MIT, dengan badge "Made with Ngantor" yang boleh dihapus |
| Aset | Hanya yang boleh didistribusikan ulang (CC0, misalnya Kenney, atau buatan sendiri). Tanpa logo atau merek Anthropic/Claude |
| Atribusi git | Commit atas nama Rizz; tanpa trailer co-author atau atribusi Claude |

## 3. Arsitektur

```
 Claude Code (laptop)          Hermes Agent (server)        Agent lain
   hooks ─┐                      hooks.outbound ─┐            HTTP POST ─┐
          │ POST /ingest/claude-code             │ POST /ingest/hermes   │ POST /ingest/generic
          ▼                                      ▼                       ▼
 ┌───────────────────────────── HUB ─────────────────────────────────────────┐
 │  Ingest adapter → ubah event asli menjadi NgantorEvent                     │
 │  Office state   → karakter, status, timer idle/pulang                     │
 │  Redactor       → versi publik dan versi detail                           │
 │  Broadcaster    → WebSocket ke browser                                    │
 └──────────────────────────────────────────────────────────────────────────┘
          │ WebSocket (publik: status umum │ login: detail)
          ▼
 Web kantor (Phaser + panel HTML), dibuka di HP atau laptop
```

Prinsip: agent hanya perlu tahu **URL hub dan kredensialnya**. Hub tidak pernah menghubungi agent.

### Struktur repo (monorepo, TypeScript)

| Path | Isi | Bergantung pada |
|---|---|---|
| `packages/core` | Tipe event, pemetaan, state kantor, timer, redactor, penyamaran rahasia, verifikasi HMAC/token. Murni, tanpa API platform selain WebCrypto | (tidak ada) |
| `packages/web` | Phaser, peta Tiled, aset CC0, panel HTML, klien WebSocket | protokol dari `core` |
| `apps/cloudflare` | Worker (HTTP, Hono) + satu Durable Object per kantor (state, WebSocket hibernation) | `core`, `web` (aset statis) |
| `apps/node` | Server Bun (Hono + WebSocket Bun), storage SQLite, Dockerfile, compose | `core`, `web` |
| `adapters/claude-code` | Skrip hook + CLI `npx @ngantor/claude-code install` | protokol dari `core` |
| `adapters/hermes` | Contoh `config.yaml` (`hooks.outbound`) dan panduan | (tidak ada kode) |

Runtime wrapper harus tipis: semua aturan bisnis ada di `core` supaya Cloudflare dan Bun berperilaku identik.

## 4. Protokol event

### 4.1 NgantorEvent (v1)

```json
{
  "v": 1,
  "source": "claude-code",
  "agentId": "cc:7f3a…",
  "parentId": null,
  "kind": "activity",
  "activity": "coding",
  "label": { "name": "Claude", "project": "virtual-office" },
  "detail": { "tool": "Edit", "target": "src/office/map.ts" },
  "ts": "2026-12-05T16:40:12Z"
}
```

- `source`: `claude-code` | `hermes` | `generic`.
- `kind`: `session.start` | `session.end` | `activity` | `waiting` | `error` | `subagent.start` | `subagent.end`.
- `activity` (jika `kind=activity`): `coding` | `research` | `command` | `meeting` | `message` | `tool` | `active` (generik).
- `label`: boleh dilihat publik (kecuali `NGANTOR_PUBLIC_LABELS=generic`, lihat §6.4).
- `detail`: hanya dikirim ke klien yang sudah login. Bentuknya bebas, tapi ukurannya dibatasi 2 KB.
- `ts`: UTC ISO 8601. Event yang berbeda lebih dari 5 menit dari waktu server ditolak.

### 4.2 Pemetaan Claude Code (hooks)

| Hook / tool | NgantorEvent |
|---|---|
| `SessionStart` | `session.start` |
| `PreToolUse` Edit, Write, MultiEdit, NotebookEdit | `activity: coding` |
| `PreToolUse` Read, Grep, Glob, WebSearch, WebFetch | `activity: research` |
| `PreToolUse` Bash | `activity: command` |
| `PreToolUse` Agent/Task | `subagent.start` (dengan `subagent_type`; deskripsi masuk `detail`) |
| `SubagentStop` | `subagent.end` |
| `Notification` | `waiting` |
| `Stop` | `activity: active` (selesai satu giliran; aturan timer menentukan idle) |
| `SessionEnd` | `session.end` |
| Tool lain | `activity: tool` |

`agentId` = `cc:` + hash dari `session_id`. Nama proyek = nama folder dari `cwd`.

**Perlu diverifikasi saat implementasi:** field pasti di payload hook untuk mendeteksi error tool (misalnya di `PostToolUse`), dan cara yang andal untuk mengaitkan `SubagentStop` dengan `subagent.start`.

### 4.3 Pemetaan Hermes (outbound webhook)

| Event Hermes | NgantorEvent |
|---|---|
| `agent:start` | `activity: message` |
| `pre_tool_call` | dipetakan dari nama tool (terminal → `command`, web/search → `research`, file write → `coding`, lainnya → `tool`) |
| `post_tool_call` | (tidak mengubah status, kecuali ada indikasi error → `error`) |
| `agent:end` | `activity: active` |

Hermes tidak punya event idle; idle disimpulkan oleh hub. **Perlu diverifikasi:** daftar event yang benar-benar dikirim lewat `hooks.outbound` dan bentuk payload-nya.

### 4.4 Generic

`POST /ingest/generic` menerima NgantorEvent apa adanya (dengan token), sehingga agent lain bisa langsung mengirim format standar. Event dengan `kind` atau `activity` yang tidak dikenal diterima sebagai `active`.

## 5. Aturan status kantor (di `core`)

| Status tampil | Pemicu | Lokasi karakter |
|---|---|---|
| Baru datang | `session.start` | masuk lewat pintu, lalu ke meja |
| Sedang coding | `coding` | meja, layar hijau |
| Sedang riset | `research` | rak buku |
| Menjalankan perintah | `command` | meja, ikon terminal |
| Rapat dengan asisten | `subagent.start` (induk) | meja rapat; asisten masuk lewat pintu |
| Menerima pesan | `message` | meja, ikon amplop |
| Memakai tool | `tool` | meja, ikon roda gigi |
| **Menunggu kamu** | `waiting` | meja, tangan terangkat, warna oranye |
| Ada masalah | `error` | meja, tanda seru, layar merah berkedip |
| Santai (idle) | 5 menit tanpa event | sofa atau pantry |
| Pulang | `session.end` atau 30 menit tanpa event | berjalan keluar lewat pintu, lalu dihapus |

- Event terakhir menentukan status.
- Subagent mewarisi meja rapat. Setelah `subagent.end`, asisten pulang dan induknya kembali ke meja.
- Setiap agent mendapat meja tetap selama sesinya. Hermes mendapat meja tetap permanen.
- Jika ada lebih dari 8 karakter, agent yang paling lama idle pulang lebih dulu. Agent berstatus `waiting` atau `error` tidak pernah dikeluarkan otomatis.
- Timer memakai jam yang bisa diinjeksi (untuk test).

## 6. Keamanan dan privasi

### 6.1 Agent ke hub
- **Claude Code / generic:** token per mesin (`ngt_live_…`), `Authorization: Bearer`. Hub menyimpan hash SHA-256 token saja. Token bisa dibuat dan dicabut satu per satu.
- **Hermes:** HMAC-SHA256 bawaan (`X-Hermes-Signature-256`) dengan secret bersama.
- Event basi (lebih dari 5 menit) ditolak.
- Rate limit 20 event per detik per kredensial. Body maksimal 8 KB.

### 6.2 Login web
- Satu akun pemilik. Username dan hash password diset lewat secret/env saat deploy.
- Hash password: PBKDF2-SHA256 via WebCrypto. **Perlu diukur:** jumlah iterasi yang aman tapi masih muat dalam batas CPU paket gratis Cloudflare (sekitar 10 ms).
- Sesi: cookie bertanda tangan HMAC, `HttpOnly`, `Secure`, `SameSite=Lax`, berlaku 7 hari.
- Batas percobaan: 5 kali gagal per IP dalam 15 menit.

### 6.3 Pemisahan publik dan detail
- Saat WebSocket tersambung, hub memeriksa cookie. Klien tanpa cookie yang sah masuk saluran publik.
- Redactor di `core` membuat pesan publik **tanpa** field `detail`. Pesan detail hanya dikirim ke saluran login.
- Test wajib: tidak ada pesan publik yang memuat `detail` dalam bentuk apa pun.

### 6.4 Privasi di adapter (sebelum data keluar dari mesin)
- Isi file dan output perintah tidak pernah dikirim. Yang dikirim hanya nama tool dan target singkat: path relatif terhadap proyek, perintah Bash dipotong 120 karakter, query pencarian.
- Pola rahasia disamarkan: `sk-…`, `ghp_…`, `github_pat_…`, `xox…`, `AKIA…`, `KEY=…`/`TOKEN=…`/`SECRET=…`/`PASSWORD=…`, dan header `Authorization`.
- `NGANTOR_DETAIL=none|basic|full` (default `basic`). Dengan `none`, adapter hanya mengirim status.
- `NGANTOR_PUBLIC_LABELS=project|generic` (default `project`) di hub. Dengan `generic`, publik melihat "Claude 1", "Claude 2", dan seterusnya.

### 6.5 Penyimpanan
- Hub menyimpan status terkini dan 50 event terakhir per kantor. Tidak ada riwayat panjang.

## 7. Tampilan web

- Phaser 3 untuk kanvas kantor; peta Tiled dengan layer objek `desk`, `shelf`, `meeting`, `sofa`, `coffee`, `door`. Pathfinding grid (easystar.js atau BFS sendiri).
- Panel HTML di luar kanvas: daftar agent, detail (terkunci tanpa login), aktivitas, legenda "Arti gerakan". Label nama karakter dirender sebagai HTML overlay agar tajam.
- Mode Publik vs Masuk; halaman login sendiri (bukan Cloudflare Access).
- HP: kanvas bisa digeser dan di-zoom; auto-pan ke karakter yang dipilih. Target sentuh minimal 44 px.
- `prefers-reduced-motion`: karakter berpindah tanpa animasi berjalan.
- `theme.json`: nama kantor, warna seragam, slot tileset dan sprite kustom.
- Badge "Made with Ngantor" di pojok, tertaut ke repo GitHub.

## 8. Penanganan gangguan

| Situasi | Perilaku |
|---|---|
| WebSocket putus | Banner "Menyambung ulang…", backoff eksponensial; setelah tersambung, hub mengirim snapshot lengkap |
| Hub restart | State dipulihkan dari storage (Durable Object storage / SQLite) |
| Agent mati tanpa `session.end` | Aturan timer: idle (5 menit), pulang (30 menit) |
| Hub down atau lambat | Hook Claude Code mengirim dengan batas waktu 1 detik, tanpa antrean, dan **selalu keluar dengan kode 0** |
| Token salah atau dicabut | Adapter mencatat satu peringatan ke log lokal; sesi Claude tidak terganggu |
| Event tidak dikenal | Diterima sebagai status `active` |

## 9. Testing

- **TDD**: test ditulis sebelum kode.
- `core` (Vitest): pemetaan event, aturan status dan timer (jam palsu), redactor (detail tidak pernah bocor ke publik), penyamaran rahasia, HMAC/token, event basi, batas 8 karakter.
- `adapters/claude-code`: hook selalu keluar dengan kode 0 saat hub mati, lambat (lebih dari 1 detik), atau menolak token.
- Hub: satu suite test integrasi yang dijalankan terhadap Cloudflare (Miniflare / `wrangler dev`) dan Bun.
- Web (Playwright, 390 px dan 1440 px): login, publik vs detail, reconnect, dan klien publik tidak pernah menerima `detail`.
- CI GitHub Actions: lint, typecheck, semua test di setiap PR.

## 10. Tahapan rilis

| Versi | Isi |
|---|---|
| 0.1 | `core`, hub Cloudflare, web Phaser (kantor default + aset CC0), adapter Claude Code + CLI install, login satu akun, README dan panduan deploy |
| 0.2 | Adapter Hermes (contoh config + panduan), status "Menunggu kamu" diperhalus, kustomisasi tema |
| 0.3 | Runtime Bun + Docker (`docker compose up`) |
| Nanti | Banyak akun, adapter agent lain (Codex, opencode, dll.), fitur mengirim perintah ke agent |

## 11. Open source

- Lisensi MIT. README berbahasa Inggris dengan satu baris penjelasan: *"ngantor (Indonesian slang): going to the office."*
- Aset hanya CC0 atau buatan sendiri, dengan file `CREDITS.md`.
- Tidak memakai nama atau logo Anthropic/Claude sebagai merek; "Claude" hanya muncul sebagai label teks agent.
- Paket npm: `ngantor` (cadangan), `@ngantor/claude-code`, `@ngantor/core`.
