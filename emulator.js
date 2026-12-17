(() => {
  const BTN = jsnes.Controller;
  const MASK_MAP = [
    [1 << 0, BTN.BUTTON_UP],
    [1 << 1, BTN.BUTTON_DOWN],
    [1 << 2, BTN.BUTTON_LEFT],
    [1 << 3, BTN.BUTTON_RIGHT],
    [1 << 4, BTN.BUTTON_A],
    [1 << 5, BTN.BUTTON_B],
    [1 << 6, BTN.BUTTON_SELECT],
    [1 << 7, BTN.BUTTON_START],
  ];

  let mode = "library"; // "library" | "setup" | "playing" | "paused"
  let romList = [];
  let focusIndex = 0;   // -1 = Drive Settings button, >=0 = ROM card
  let pauseIndex = 0;
  let activeRomMeta = null;
  let nes = null;
  let rafId = null;

  // Audio ring buffer (works on JioPages & older Samsung Tizen browsers)
  let audioCtx = null;
  let audioNode = null;
  const AUDIO_BUF_SIZE = 8192;
  const audioL = new Float32Array(AUDIO_BUF_SIZE);
  const audioR = new Float32Array(AUDIO_BUF_SIZE);
  let audioWrite = 0, audioRead = 0;

  const btMasks = { 1: 0, 2: 0 };
  const phoneMasks = { 1: 0, 2: 0 };
  const appliedMasks = { 1: 0, 2: 0 };
  let comboHeld = false;

  const screens = {
    library: document.getElementById("screen-library"),
    setup: document.getElementById("screen-setup"),
    game: document.getElementById("screen-game"),
  };
  const setupBtn = document.getElementById("btn-open-setup");
  const gridEl = document.getElementById("rom-grid");
  const pauseOverlay = document.getElementById("pause-overlay");
  const pauseBtns = Array.from(pauseOverlay.querySelectorAll("button"));
  const canvas = document.getElementById("nes-canvas");
  const ctx = canvas.getContext("2d");
  const imageData = ctx.createImageData(256, 240);
  const frameBuf32 = new Uint32Array(imageData.data.buffer);
  const toastEl = document.getElementById("toast");

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.remove("show"), 2600);
  }

  function showScreen(name) {
    Object.values(screens).forEach((s) => s.classList.remove("active"));
    screens[name].classList.add("active");
  }

  function uint8ToBinaryString(bytes) {
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 0x8000) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)));
    }
    return chunks.join("");
  }

  function startAudio() {
    stopAudio();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioCtx();
    audioCtx.resume().catch(() => {});
    audioWrite = audioRead = 0;
    audioNode = audioCtx.createScriptProcessor(1024, 0, 2);
    audioNode.onaudioprocess = (e) => {
      const outL = e.outputBuffer.getChannelData(0);
      const outR = e.outputBuffer.getChannelData(1);
      for (let i = 0; i < outL.length; i++) {
        if (audioRead !== audioWrite) {
          outL[i] = audioL[audioRead];
          outR[i] = audioR[audioRead];
          audioRead = (audioRead + 1) & (AUDIO_BUF_SIZE - 1);
        } else {
          outL[i] = outR[i] = 0;
        }
      }
    };
    audioNode.connect(audioCtx.destination);
    return audioCtx.sampleRate;
  }

  function stopAudio() {
    if (audioNode) { audioNode.disconnect(); audioNode = null; }
    if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  }

  async function launchRom(romMeta) {
    try {
      // Unlock audio immediately inside the button-click gesture before awaiting network
      const sampleRate = startAudio();
      toast(`Downloading ${romMeta.name}...`);
      const bytes = await DriveClient.downloadRomBytes(romMeta.id);
      const romStr = uint8ToBinaryString(bytes);

      nes = new jsnes.NES({
        sampleRate,
        onFrame: (fb) => {
          for (let i = 0; i < 256 * 240; i++) frameBuf32[i] = 0xff000000 | fb[i];
          ctx.putImageData(imageData, 0, 0);
        },
        onAudioSample: (l, r) => {
          const next = (audioWrite + 1) & (AUDIO_BUF_SIZE - 1);
          if (next !== audioRead) {
            audioL[audioWrite] = l;
            audioR[audioWrite] = r;
            audioWrite = next;
          }
        },
      });

      nes.loadROM(romStr);
      activeRomMeta = romMeta;
      appliedMasks[1] = appliedMasks[2] = 0;
      document.getElementById("pause-title").textContent = romMeta.name.replace(/\.nes$/i, "");

      // Trap Android/JioPages hardware Back button so it opens Pause instead of closing the page
      history.pushState({ jiones: "game" }, "");
      mode = "playing";
      showScreen("game");
      toast("Running — press Back or L1+R1 for Save/Exit");
      loop();
    } catch (err) {
      toast(`Error: ${err.message}`);
      stopGame();
    }
  }

  function stopGame() {
    cancelAnimationFrame(rafId);
    stopAudio();
    nes = null;
    activeRomMeta = null;
    ctx.clearRect(0, 0, 256, 240);
    pauseOverlay.classList.remove("active");
    mode = "library";
    showScreen("library");
    renderLibraryFocus();
  }

  function togglePause(open) {
    if (!nes) return;
    if (open) {
      mode = "paused";
      cancelAnimationFrame(rafId);
      if (audioCtx) audioCtx.suspend();
      pauseIndex = 0;
      pauseOverlay.classList.add("active");
      updatePauseFocus();
    } else {
      pauseOverlay.classList.remove("active");
      mode = "playing";
      if (audioCtx) audioCtx.resume();
      loop();
    }
  }

  // Catch JioSTB hardware Back button when JioPages fires browser history back
  window.addEventListener("popstate", () => {
    if (mode === "playing") {
      history.pushState({ jiones: "game" }, "");
      togglePause(true);
    } else if (mode === "paused") {
      history.pushState({ jiones: "game" }, "");
      togglePause(false);
    }
  });

  function pollBluetoothGamepads() {
    const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) : [];
    const btBadge = document.getElementById("status-bt");
    btBadge.textContent = pads.length ? `BT Controller: ${pads.length} Connected` : "BT Controller: Waiting";
    btBadge.classList.toggle("ok", pads.length > 0);

    btMasks[1] = 0;
    btMasks[2] = 0;

    pads.slice(0, 2).forEach((gp, idx) => {
      const player = idx + 1;
      const b = gp.buttons;
      const axX = gp.axes[0] || 0;
      const axY = gp.axes[1] || 0;
      const DEADZONE = 0.35;

      let mask = 0;
      if (b[12]?.pressed || axY < -DEADZONE) mask |= 1 << 0; // Up
      if (b[13]?.pressed || axY >  DEADZONE) mask |= 1 << 1; // Down
      if (b[14]?.pressed || axX < -DEADZONE) mask |= 1 << 2; // Left
      if (b[15]?.pressed || axX >  DEADZONE) mask |= 1 << 3; // Right

      if (b[0]?.pressed) mask |= 1 << 4;                     // A
      if (b[2]?.pressed || b[1]?.pressed) mask |= 1 << 5;    // B
      if (b[8]?.pressed) mask |= 1 << 6;                     // Select
      if (b[9]?.pressed) mask |= 1 << 7;                     // Start

      btMasks[player] = mask;

      if (player === 1) {
        const l1r1 = Boolean(b[4]?.pressed && b[5]?.pressed);
        if (l1r1 && !comboHeld) {
          if (mode === "playing") togglePause(true);
          else if (mode === "paused") togglePause(false);
        }
        comboHeld = l1r1;
      }
    });
  }

  function applyCombinedInput() {
    for (const player of [1, 2]) {
      const combined = btMasks[player] | phoneMasks[player];
      const prev = appliedMasks[player];
      if (combined === prev) continue;
      for (const [bit, nesBtn] of MASK_MAP) {
        const nowOn = Boolean(combined & bit);
        const wasOn = Boolean(prev & bit);
        if (nowOn && !wasOn) nes.buttonDown(player, nesBtn);
        else if (!nowOn && wasOn) nes.buttonUp(player, nesBtn);
      }
      appliedMasks[player] = combined;
    }
  }

  function loop() {
    if (mode !== "playing" || !nes) return;
    pollBluetoothGamepads();
    applyCombinedInput();
    nes.frame();
    rafId = requestAnimationFrame(loop);
  }

  // Activates automatically when served over local HTTP from the Android Phone Controller app
  function connectPhoneSocket() {
    if (location.protocol !== "http:") return;
    const ws = new WebSocket(`ws://${location.host}/ws`);
    ws.binaryType = "arraybuffer";
    const badge = document.getElementById("status-phone");

    ws.onopen = () => { badge.textContent = "Phone Pad: Connected"; badge.classList.add("ok"); };
    ws.onclose = () => {
      badge.textContent = "Phone Pad: Offline";
      badge.classList.remove("ok");
      phoneMasks[1] = phoneMasks[2] = 0;
      setTimeout(connectPhoneSocket, 2000);
    };
    ws.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer) || ev.data.byteLength < 3) return;
      const view = new Uint8Array(ev.data);
      const player = view[0];
      const type = view[1];
      if (type === 1 && (player === 1 || player === 2)) {
        phoneMasks[player] = view[2];
      } else if (type === 2) {
        if (mode === "playing") togglePause(true);
        else if (mode === "paused") togglePause(false);
      }
    };
  }

  function renderLibrary() {
    gridEl.innerHTML = "";
    if (!romList.length) {
      const p = document.createElement("p");
      p.textContent = "No .nes ROMs found. Select Drive Settings to link your folder.";
      gridEl.appendChild(p);
      focusIndex = -1;
      renderLibraryFocus();
      return;
    }
    romList.forEach((rom) => {
      const btn = document.createElement("button");
      btn.className = "card";
      const title = document.createElement("strong");
      title.textContent = rom.name.replace(/\.nes$/i, "");
      const size = document.createElement("small");
      size.textContent = `${Math.round((rom.size || 0) / 1024)} KB`;
      btn.appendChild(title);
      btn.appendChild(size);
      btn.onclick = () => launchRom(rom);
      gridEl.appendChild(btn);
    });
    focusIndex = 0;
    renderLibraryFocus();
  }

  function renderLibraryFocus() {
    const cards = gridEl.querySelectorAll(".card");
    setupBtn.classList.toggle("focused", focusIndex === -1);
    cards.forEach((c, i) => c.classList.toggle("focused", i === focusIndex));
    if (focusIndex >= 0 && cards[focusIndex]) {
      cards[focusIndex].scrollIntoView({ block: "nearest" });
    }
  }

  function updatePauseFocus() {
    pauseBtns.forEach((b, i) => b.classList.toggle("focused", i === pauseIndex));
  }

  async function handlePauseAction(action) {
    if (action === "resume") return togglePause(false);
    if (action === "exit") return stopGame();
    const [verb, slot] = action.split("-");
    try {
      if (verb === "save") {
        toast(`Uploading Slot ${slot} to Drive...`);
        await DriveClient.uploadSaveState(activeRomMeta.id, slot, nes.toJSON());
        toast(`Saved Slot ${slot} to Google Drive`);
      } else if (verb === "load") {
        toast(`Loading Slot ${slot} from Drive...`);
        const state = await DriveClient.downloadSaveState(activeRomMeta.id, slot);
        if (!state) return toast(`No save found in Slot ${slot}`);
        nes.fromJSON(state);
        togglePause(false);
        toast(`Loaded Slot ${slot}`);
      }
    } catch (err) {
      toast(`Drive error: ${err.message}`);
    }
  }

  pauseBtns.forEach((b) => (b.onclick = () => handlePauseAction(b.dataset.action)));

  window.addEventListener("keydown", (e) => {
    const isBack =
      e.key === "Escape" ||
      e.key === "Backspace" ||
      e.key === "GoBack" ||
      e.keyCode === 461 ||
      e.keyCode === 10009;

    // IN-GAME: Block JioSTB remote completely (only Back opens Pause)
    if (mode === "playing") {
      if (isBack) {
        e.preventDefault();
        togglePause(true);
      } else if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " "].includes(e.key)) {
        e.preventDefault();
      }
      return;
    }

    if (mode === "paused") {
      if (isBack) { e.preventDefault(); togglePause(false); }
      else if (e.key === "ArrowDown") { e.preventDefault(); pauseIndex = (pauseIndex + 1) % pauseBtns.length; updatePauseFocus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); pauseIndex = (pauseIndex - 1 + pauseBtns.length) % pauseBtns.length; updatePauseFocus(); }
      else if (e.key === "Enter") { e.preventDefault(); handlePauseAction(pauseBtns[pauseIndex].dataset.action); }
      return;
    }

    if (mode === "library") {
      if (focusIndex === -1) {
        if (e.key === "ArrowDown" && romList.length) { e.preventDefault(); focusIndex = 0; renderLibraryFocus(); }
        else if (e.key === "Enter") { e.preventDefault(); openSetup(); }
        return;
      }
      if (!romList.length) return;
      if (e.key === "ArrowRight") { e.preventDefault(); focusIndex = Math.min(romList.length - 1, focusIndex + 1); renderLibraryFocus(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); focusIndex = Math.max(0, focusIndex - 1); renderLibraryFocus(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); focusIndex = Math.min(romList.length - 1, focusIndex + 4); renderLibraryFocus(); }
      else if (e.key === "ArrowUp") {
        e.preventDefault();
        focusIndex = focusIndex < 4 ? -1 : focusIndex - 4;
        renderLibraryFocus();
      } else if (e.key === "Enter") {
        e.preventDefault();
        launchRom(romList[focusIndex]);
      }
    }
  });

  function openSetup() {
    const existing = DriveClient.getConfig();
    if (existing) document.getElementById("drive-json").value = JSON.stringify(existing, null, 2);
    mode = "setup";
    showScreen("setup");
  }

  setupBtn.onclick = openSetup;
  document.getElementById("btn-cancel-config").onclick = () => { mode = "library"; showScreen("library"); };
  document.getElementById("btn-save-config").onclick = async () => {
    try {
      const cfg = JSON.parse(document.getElementById("drive-json").value);
      DriveClient.saveConfig(cfg);
      mode = "library";
      showScreen("library");
      await loadLibrary();
    } catch (err) {
      toast(`Invalid JSON: ${err.message}`);
    }
  };

  async function loadLibrary() {
    if (!DriveClient.getConfig()) {
      openSetup();
      return;
    }
    try {
      toast("Fetching ROM list from Google Drive...");
      romList = await DriveClient.listRoms();
      renderLibrary();
      toast(`Loaded ${romList.length} ROMs`);
    } catch (err) {
      toast(`Drive error: ${err.message}`);
    }
  }

  setInterval(pollBluetoothGamepads, 500);
  connectPhoneSocket();
  loadLibrary();
})();