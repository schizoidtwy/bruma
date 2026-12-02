import { BrumaController } from "./app.ts";
import { AppView } from "./ui/AppView.ts";
import "./ui/styles.css";

const mount = document.getElementById("app");
if (!mount) {
  throw new Error("Root element #app not found.");
}

const controller = new BrumaController();
new AppView(mount, controller);
