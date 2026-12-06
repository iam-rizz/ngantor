import type { Status } from "@ngantor/core";

export const STATUS_LABEL: Record<Status, string> = {
  arrived: "Baru datang",
  coding: "Sedang coding",
  research: "Sedang riset",
  command: "Menjalankan perintah",
  meeting: "Rapat dengan asisten",
  message: "Menerima pesan",
  tool: "Memakai tool",
  active: "Aktif",
  waiting: "Menunggu kamu",
  error: "Ada masalah",
  idle: "Santai",
};

// The wire is untrusted: an unknown status must not become a class name or an undefined label.
export const safeStatus = (s: string): Status =>
  Object.hasOwn(STATUS_LABEL, s) ? (s as Status) : "active";
