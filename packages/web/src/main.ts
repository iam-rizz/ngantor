import "./style.css";
import { login, logout } from "./auth";
import { connect, defaultWsUrl } from "./client";
import { openLoginModal, renderAuthControl } from "./login";
import { renderPanel } from "./panel";
import { stageHeight, startOffice } from "./scene";
import { Store } from "./store";

const RECONNECT_TEXT = "Menyambung ulang…";

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

const stage = byId("stage");
const panel = byId("panel");
const banner = byId("banner");
const live = byId("live");
const count = byId("count");
const auth = byId("auth");

const store = new Store();
let selected: string | null = null;

const fitStage = () => {
  stage.style.height = `${stageHeight(stage.clientWidth)}px`;
};
fitStage();
new ResizeObserver(fitStage).observe(stage);

const render = () => {
  if (selected !== null && !store.agents.has(selected)) selected = null;
  renderPanel(panel, {
    agents: [...store.agents.values()],
    selected,
    mode: store.mode,
    feed: store.feed,
  });
  renderAuthControl(auth, { mode: store.mode, user: store.user });
  count.textContent = `${store.agents.size} agent di kantor`;
};

const select = (id: string | null) => {
  selected = id;
  office.select(id);
  render();
};

const office = startOffice({ parent: stage, tags: byId("tags"), store, onSelect: select });

// Dropping stale state first avoids flashing the old detail (or the old view) until the new snapshot lands.
const switchSession = () => {
  store.reset();
  client.reconnect();
};

let loggingOut = false;
const onAction = async (e: Event) => {
  const target = e.target as Element;
  const action = target.closest<HTMLElement>("[data-action]")?.dataset.action;
  if (action === "login") {
    openLoginModal(document, { login, onSuccess: switchSession });
  } else if (action === "logout" && !loggingOut) {
    loggingOut = true;
    try {
      await logout();
      switchSession();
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
