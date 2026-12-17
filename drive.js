const DRIVE_STORAGE_KEY = "jiones_drive_config_v2";
const DEFAULT_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbxoOH3z8l43jLtojCGv3nhYtPp5ucye3vQ_KnIM1zfzq97P3w4VIeXeeEBuTRANmBujAg/exec";

const DriveClient = (() => {
  function getConfig() {
    try {
      return JSON.parse(localStorage.getItem(DRIVE_STORAGE_KEY) || "null");
    } catch {
      return null;
    }
  }

  function saveConfig(rawCfg) {
    const scriptUrl = typeof rawCfg.script_url === "string" ? rawCfg.script_url.trim() : "";
    const secret = typeof rawCfg.secret === "string" ? rawCfg.secret.trim() : "";
    if (!scriptUrl || !secret) throw new Error("Need both script_url and secret");
    localStorage.setItem(DRIVE_STORAGE_KEY, JSON.stringify({ script_url: scriptUrl, secret }));
  }

  async function apiGet(params) {
    const cfg = getConfig();
    if (!cfg) throw new Error("Drive not configured");
    const qs = new URLSearchParams({ ...params, key: cfg.secret });
    const res = await fetch(`${cfg.script_url}?${qs.toString()}`, { redirect: "follow" });
    if (!res.ok) throw new Error(`Request failed (${res.status})`);
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    return data;
  }

  async function listRoms() {
    const data = await apiGet({ action: "list" });
    return data.files || [];
  }

  async function downloadRomBytes(fileId) {
    const data = await apiGet({ action: "rom", id: fileId });
    const bin = atob(data.b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function uploadSaveState(romFileId, slot, stateObj) {
    const cfg = getConfig();
    if (!cfg) throw new Error("Drive not configured");
    const res = await fetch(cfg.script_url, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        key: cfg.secret,
        action: "save",
        romId: romFileId,
        slot: String(slot),
        state: stateObj,
      }),
    });
    if (!res.ok) throw new Error(`Save upload failed (${res.status})`);
    const data = await res.json();
    if (data.error) throw new Error(data.error);
  }

  async function downloadSaveState(romFileId, slot) {
    const data = await apiGet({ action: "load", romId: romFileId, slot: String(slot) });
    return data.found ? data.state : null;
  }

  return { getConfig, saveConfig, listRoms, downloadRomBytes, uploadSaveState, downloadSaveState };
})();

window.DriveClient = DriveClient;
