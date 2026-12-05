import "./style.css";
import { connect, defaultWsUrl } from "./client";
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

const store = new Store();
let selected: string | null = null;

const fitStage = () => {
  stage.style.height = `${stageHeight(stage.clientWidth)}px`;
};
fitStage();
new ResizeObserver(fitStage).observe(stage);

const render = () => {
  if (selected !== null && !store.agents.has(selected)) selected = null;
  renderPanel(panel, [...store.agents.values()], selected);
  count.textContent = `${store.agents.size} agent di kantor`;
};

const select = (id: string | null) => {
  selected = id;
  office.select(id);
  render();
};

const office = startOffice({ parent: stage, tags: byId("tags"), store, onSelect: select });

panel.addEventListener("click", (e) => {
  const row = (e.target as Element).closest<HTMLElement>("button.row");
  if (row?.dataset.id) select(row.dataset.id);
});

store.subscribe(render);
render();

connect({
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
