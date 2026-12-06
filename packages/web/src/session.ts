export const LOGOUT_FAILED_TEXT = "Gagal keluar. Periksa koneksi lalu coba lagi.";

export type LogoutDeps = {
  logout: () => Promise<boolean>;
  onSignedOut: () => void;
  showError: (text: string) => void;
  clearError: () => void;
};

export async function runLogout(deps: LogoutDeps): Promise<void> {
  if (await deps.logout()) {
    deps.clearError();
    deps.onSignedOut();
  } else {
    deps.showError(LOGOUT_FAILED_TEXT);
  }
}
