import { connect, defaultWsUrl } from "./client";
import { Store } from "./store";

const store = new Store();
connect({ url: defaultWsUrl(location), store, onStatus: () => {} });
