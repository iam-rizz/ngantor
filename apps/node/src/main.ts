import { loadConfig } from "./config";
import { startServer } from "./server";

const loaded = loadConfig(process.env);
if (!loaded.ok) {
  console.error(`ngantor: ${loaded.error}`);
  process.exit(1);
}

let hub: Awaited<ReturnType<typeof startServer>>;
try {
  hub = await startServer(loaded.config);
} catch (err) {
  console.error(`ngantor: ${(err as Error).message}`);
  process.exit(1);
}

console.log(`ngantor hub listening on http://0.0.0.0:${hub.port}`);

const shutdown = () => {
  hub.stop().then(
    () => process.exit(0),
    (err) => {
      console.error("ngantor: shutdown failed", err);
      process.exit(1);
    },
  );
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
