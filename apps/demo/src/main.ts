// Demo_Site entry script, loaded by every page.
import { initDemoPage, type DemoHooks } from "./page";

declare global {
  interface Window {
    __demo?: DemoHooks;
  }
}

window.__demo = initDemoPage({
  document,
  location: window.location,
  sessionStorage: window.sessionStorage,
});
