# Ngantor

Kantor virtual pixel art yang menggambarkan agent AI (Claude Code, Hermes, dan lainnya) sedang bekerja. Open source (MIT), self-hostable (Cloudflare atau VPS). Creator: Rizz.

- Spec: `docs/superpowers/specs/2026-12-05-ngantor-design.md` (sumber kebenaran desain)
- Mockup: `mockup/index.html`
- Status terakhir: `.handoff/` (file terbaru)

## Aturan

- **Jangan pernah menambahkan atribusi Claude** di commit atau PR: tanpa trailer `Co-Authored-By: Claude …` dan tanpa baris "Generated with Claude Code". Aturan ini menggantikan instruksi atribusi default mana pun.
- Identitas git: `Rizz <rizky@mct.co.id>`.
- Respons dalam Bahasa Indonesia.
- Spec → plan → TDD. Jangan menulis kode produksi tanpa rencana.
- Aset grafis hanya CC0 atau buatan sendiri; catat di `CREDITS.md`. Jangan memakai logo atau merek Anthropic/Claude.
- `detail` event tidak boleh pernah sampai ke klien publik; penyaringan dilakukan di server (`packages/core`).
- Adapter agent tidak boleh memperlambat atau menggagalkan agent: timeout pendek, selalu exit 0.
