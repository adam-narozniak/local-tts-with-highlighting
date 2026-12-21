import { createOptionsController } from "./options-controller.mjs";
import { bindSiteSettings } from "./site-settings.mjs";

bindSiteSettings({ document, chrome });
const controller = createOptionsController();
controller.init().catch(error => {
  const status = document.querySelector("#status");
  if (status) {
    status.textContent = error.message;
  }
});
