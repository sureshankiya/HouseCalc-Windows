// HouseCalc desktop: a native window around the static build (dist-static/). Calculations,
// sheets, PDF / Word export and project files all run locally, offline.
const { app, BrowserWindow, Menu, dialog, session, shell } = require("electron");
const path = require("node:path");

const BAR = "#e4e7eb"; // the page's title bar (src/routes/index.tsx)

// no menu bar: the File menu is in the page. Its keys stay; reloading (Ctrl+R) is left out on purpose
Menu.setApplicationMenu(
  Menu.buildFromTemplate([
    {
      label: "View",
      submenu: ["zoomIn", "zoomOut", "resetZoom", "togglefullscreen", "toggleDevTools"].map((role) => ({ role })),
    },
    { role: "editMenu" },
  ]),
);

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: "HouseCalc",
    backgroundColor: BAR,
    show: false,
    // the page draws the title bar, the system its three buttons over it
    titleBarStyle: "hidden",
    titleBarOverlay: { color: BAR, symbolColor: "#1f2937", height: 32 },
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.maximize();

  // unsaved changes: the page asks to stay, the user decides
  win.webContents.on("will-prevent-unload", (e) => {
    const answer = dialog.showMessageBoxSync(win, {
      type: "warning",
      title: "HouseCalc",
      message: "Save the changes to this project?",
      detail: "Without saving, it is still offered in the Recovery Manager the next time.",
      buttons: ["Save", "Don't save", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (answer === 1) e.preventDefault();
    if (answer === 0)
      win.webContents
        .executeJavaScript("window.saveHouseCalc()", true)
        .then((saved) => saved && win.close())
        .catch(() => {});
  });
  // never a blank window: say what happened and start again
  const ask = (message, detail, buttons) =>
    dialog
      .showMessageBox(win, { type: "error", title: "HouseCalc", message, detail, buttons, noLink: true })
      .then((r) => r.response);
  let restart = false;
  win.webContents.on("render-process-gone", async (_e, { reason }) => {
    if (reason === "clean-exit") return;
    if (restart) {
      restart = false;
      return win.reload();
    }
    const why = reason === "oom" ? "The model needed more memory than there is." : `Reason: ${reason}.`;
    const r = await ask("HouseCalc stopped working", `${why} Your last changes are kept for the Recovery Manager.`, [
      "Start again",
      "Close",
    ]);
    if (r === 0) win.reload();
    else win.destroy();
  });
  let waiting = false;
  win.on("unresponsive", async () => {
    if (waiting) return;
    waiting = true;
    const r = await ask(
      "HouseCalc is busy",
      "A long calculation is still running. Wait for it, or start again: your last changes are kept for the Recovery Manager.",
      ["Wait", "Start again"],
    );
    waiting = false;
    if (r !== 1) return;
    restart = true;
    win.webContents.forcefullyCrashRenderer();
  });
  win.loadFile(path.join(__dirname, "..", "dist-static", "index.html"));
  // links open in the system browser, never inside the app window
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("file:")) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
}

// tells the page where a file was saved: it only knows the name it proposed (src/lib/download.ts)
const tellSaved = (_e, item, page) =>
  item.once("done", (_d, state) => {
    const detail = JSON.stringify({ path: item.getSavePath(), state });
    page
      .executeJavaScript(`window.dispatchEvent(new CustomEvent("housecalc-saved", { detail: ${detail} }))`)
      .catch(() => {});
  });

// one window: a second launch focuses the first, so the kept unsaved work never races between two copies
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => BrowserWindow.getAllWindows()[0]?.focus());
  app.whenReady().then(() => {
    session.defaultSession.on("will-download", tellSaved);
    createWindow();
  });
  app.on("activate", () => BrowserWindow.getAllWindows().length || createWindow());
  app.on("window-all-closed", () => process.platform === "darwin" || app.quit());
}
