import "./style.css";
import { login, logout } from "./auth";
import { connect, defaultWsUrl } from "./client";
import { type JoinModal, openJoinModal } from "./join";
import { openLoginModal, renderAuthControl } from "./login";
import { fetchOfficeMap, type OfficeMap } from "./map";
import { renderPanel } from "./panel";
import { type Office, stageHeight, startOffice } from "./scene";
import { runLogout } from "./session";
import { setSelectColor, setShirtPalette } from "./sprites";
import { Store } from "./store";
import { applyTheme, DEFAULT_THEME, loadTheme } from "./theme";
import { createToken, listTokens, revokeToken, type TokenKind } from "./tokens";
import { headerText, titleText, waitingCount } from "./waiting";

const RECONNECT_TEXT = "Menyambung ulang…";
const MAP_FAILED_TEXT = "Peta kantor gagal dimuat.";
const MAP_URL = "/map/office.json";
const WAITING_REFRESH_MS = 30_000;

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

const stage = byId("stage");
const panel = byId("panel");
const banner = byId("banner");
const mapError = byId("map-error");
const authError = byId("auth-error");
const live = byId("live");
const count = byId("count");
const auth = byId("auth");
const join = byId("join");

const store = new Store();
let selected: string | null = null;
let officeMap: OfficeMap | null = null;
let office: Office | null = null;
let officeName = DEFAULT_THEME.name;
let joinModal: JoinModal | null = null;

// The map error is permanent for this page load, so it sits in the page flow instead of the
// floating banner, which is kept for the passing reconnect notice.
let mapFailed = false;
const showMapError = (err: unknown) => {
  console.error("office map failed to load", err);
  if (mapFailed) return;
  mapFailed = true;
  mapError.textContent = MAP_FAILED_TEXT;
  mapError.hidden = false;
};

// Until the map is known the stage keeps its CSS height.
const fitStage = () => {
  if (officeMap) stage.style.height = `${stageHeight(stage.clientWidth, officeMap)}px`;
};
new ResizeObserver(fitStage).observe(stage);

// The waiting duration is shown in minutes, so a quiet office still re-renders while anyone waits.
let waitingTimer: ReturnType<typeof setInterval> | undefined;

const render = () => {
  if (selected !== null && !store.agents.has(selected)) selected = null;
  renderPanel(panel, {
    agents: [...store.agents.values()],
    selected,
    mode: store.mode,
    feed: store.feed,
    now: Date.now(),
  });
  renderAuthControl(auth, { mode: store.mode, user: store.user });
  joinModal?.setMode(store.mode);
  const waiting = waitingCount(store.agents.values());
  count.textContent = headerText(store.agents.size, waiting);
  document.title = titleText(officeName, waiting);
  if (waiting > 0 && waitingTimer === undefined) {
    waitingTimer = setInterval(render, WAITING_REFRESH_MS);
  } else if (waiting === 0 && waitingTimer !== undefined) {
    clearInterval(waitingTimer);
    waitingTimer = undefined;
  }
};

const select = (id: string | null) => {
  selected = id;
  office?.select(id);
  render();
};

// The panel and the live connection do not wait for the map or the theme, and keep working if
// either fails. Textures are baked when the scene starts, so the palette must be set before then.
// A failure while applying the theme is logged here and never reaches the map error handler.
const themeReady = loadTheme((url, init) => fetch(url, init))
  .then((theme) => {
    officeName = theme.name;
    setShirtPalette(theme.uniforms);
    setSelectColor(Number.parseInt(theme.accent.slice(1), 16));
    applyTheme(document, theme);
    render();
  })
  .catch((err) => console.error("theme could not be applied", err));
Promise.all([fetchOfficeMap((url) => fetch(url), MAP_URL), themeReady])
  .then(([{ map, json }]) => {
    officeMap = map;
    fitStage();
    office = startOffice({
      parent: stage,
      tags: byId("tags"),
      store,
      onSelect: select,
      onError: showMapError,
      map,
      mapJson: json,
    });
    office.select(selected);
  })
  .catch(showMapError);

// Dropping stale state first avoids flashing the old detail (or the old view) until the new snapshot lands.
const switchSession = () => {
  store.reset();
  client.reconnect();
};

const clearAuthError = () => {
  authError.textContent = "";
  authError.hidden = true;
};
const showAuthError = (text: string) => {
  authError.textContent = text;
  authError.hidden = false;
};

const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // navigator.clipboard is missing on plain http, and the user can refuse the permission.
    return false;
  }
};

const openLogin = (afterSuccess?: () => void) => {
  openLoginModal(document, {
    login,
    onSuccess: () => {
      clearAuthError();
      switchSession();
      afterSuccess?.();
    },
  });
};

const openJoin = (tab: TokenKind = "claude-code") => {
  const modal = openJoinModal(document, {
    origin: location.origin,
    officeName,
    mode: store.mode,
    tab,
    listTokens: () => listTokens(),
    createToken: (name, kind) => createToken(name, kind),
    revokeToken: (id) => revokeToken(id),
    copy: copyText,
    // Back to the guide afterwards; it turns into the admin view when the session's snapshot lands.
    onLogin: (from) =>
      openLogin(() => {
        // Closing the guide then returns to its own button, not to the sign-out button.
        join.focus();
        openJoin(from);
      }),
  });
  if (modal) joinModal = modal;
};

let loggingOut = false;
const onAction = async (e: Event) => {
  const target = e.target as Element;
  const action = target.closest<HTMLElement>("[data-action]")?.dataset.action;
  if (action === "login") {
    openLogin();
  } else if (action === "logout" && !loggingOut) {
    loggingOut = true;
    try {
      clearAuthError();
      await runLogout({
        logout,
        onSignedOut: switchSession,
        showError: showAuthError,
        clearError: clearAuthError,
      });
    } finally {
      loggingOut = false;
    }
  }
};
panel.addEventListener("click", (e) => {
  const row = (e.target as Element).closest<HTMLElement>("button.row");
  if (row?.dataset.id) select(row.dataset.id);
  else void onAction(e);
});
join.addEventListener("click", () => openJoin());
auth.addEventListener("click", (e) => void onAction(e));

store.subscribe(render);
render();

const client = connect({
  url: defaultWsUrl(location),
  store,
  onSessionExpired: () => store.reset(),
  onStatus: (status) => {
    live.dataset.state = status;
    // "connecting" follows "reconnecting" on every retry, so only "open" clears the banner.
    if (status === "reconnecting") {
      banner.textContent = RECONNECT_TEXT;
      banner.hidden = false;
    } else if (status === "open") {
      banner.textContent = "";
      banner.hidden = true;
    }
  },
});
