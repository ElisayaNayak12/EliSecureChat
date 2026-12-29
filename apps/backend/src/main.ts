import { createApp } from "./app";
import { config } from "./common/config";

void (async () => {
  const app = await createApp();
  await app.listen(config.port);
  console.log(`EliSecureChat server: http://localhost:${config.port}`);
  if (config.generatedPassword) {
    console.log(`Admin login for this run: ${config.adminUsername} / ${config.generatedPassword}`);
    console.log("Set ADMIN_PASSWORD in apps/backend/.env to choose your own.");
  }
})();
