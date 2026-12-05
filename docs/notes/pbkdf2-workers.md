# Biaya PBKDF2 di Workers free tier (spike)

Tanggal: 2026-12-05. wrangler 4.171.0, `compatibility_date` `2026-11-01` (sama dengan `apps/cloudflare`).
Hasil: **`PBKDF2_ITERATIONS = 20000`** (dipakai Task 2).

## Kode spike
Worker sementara `ngantor-pbkdf2-spike` (sudah dihapus, di luar repo). Handler `GET /?iter=N`:

```js
const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("pw"), "PBKDF2", false, ["deriveBits"]);
const salt = crypto.getRandomValues(new Uint8Array(16));
await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: n }, key, 256);
return new Response("ok");
```

N=0 langsung membalas tanpa PBKDF2.

## Metode
Dari VPS, `curl -w %{time_total}` ke `https://ngantor-pbkdf2-spike.<account>.workers.dev/?iter=N`.
- Putaran 1: per N, 1 request pemanasan (tidak dihitung) lalu 30 request berurutan.
- Putaran 2: 30 putaran, tiap putaran memanggil kelima N bergantian (meredam drift jaringan).
- Angka di bawah menggabungkan kedua putaran (60 sampel per N). Delta = nilai N dikurangi nilai N=0; "p95 delta" = p95(N) - p95(0).

## Hasil (ms, 60 sampel per N)

| N | median | p95 | delta median | delta p95 | status |
|---|---|---|---|---|---|
| 0 | 53.5 | 92.5 | 0 | 0 | 60/60 200 |
| 10000 | 57.8 | 102.8 | 4.3 | 10.3 | 60/60 200 |
| 20000 | 58.5 | 99.5 | 5.0 | 7.0 | 60/60 200 |
| 50000 | 69.1 | 114.1 | 15.6 | 21.6 | 60/60 200 |
| 100000 | 76.2 | 116.4 | 22.7 | 23.9 | 60/60 200 |

Tidak ada error 1102 atau 5xx pada N mana pun, bahkan N=100000.

## Keputusan
Dipilih **20000**: N terbesar yang lolos 200 penuh dan delta p95 <= 7 ms (tepat 7.0 pada data gabungan). 50000 dan 100000 jelas melewati batas (15-23 ms delta median).

Peringatan: jitter jaringan (p95 N=0 sudah ~90 ms) jauh lebih besar daripada biayanya, jadi delta p95 per putaran naik-turun (putaran 1: 3.5 ms, putaran 2: 9.0 ms untuk N=20000). Kesimpulan yang kokoh hanya: biaya naik kira-kira linear, ~0.22 ms per 1000 iterasi (wall time), dan 20000 aman. Format hash menyimpan jumlah iterasi, jadi angka bisa dinaikkan nanti tanpa merusak hash lama (verifikasi menolak > 100000, batas workerd).

Worker spike sudah dihapus (`wrangler delete --name ngantor-pbkdf2-spike --force`); `deployments list` untuknya gagal karena tidak ada.
