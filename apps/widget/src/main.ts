// widget.js entry point. `document.currentScript` is only set while the script first runs, so
// it is read here synchronously and handed to the bootstrap.
import { bootstrap } from "./bootstrap";

bootstrap({ window, currentScript: document.currentScript });
