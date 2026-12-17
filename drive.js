const DRIVE_STORAGE_KEY = "jiones_drive_config_v1";

const DriveClient = (() => {
  let accessToken = null;
  let tokenExpiresAt = 0;

  function getConfig() {
    try {
      return JSON.parse(localStorage.getItem(DRIVE_STORAGE_KEY) || "null");
    } catch {
      return null;
    }
  }

  function saveConfig(rawCfg) {
    const required = [
      "client_id",
      "client_secret",
      "refresh_token",
      "roms_folder_id",
      "saves_folder_id",
    ];
    const clean = {};
    for (const k of required) {
      const val = typeof rawCfg[k] === "string" ? rawCfg[k].trim() : "";
      if (!val) throw new Error(`Missing field: ${k}`);
      clean[k] = val;
    }
    localStorage.setItem(DRIVE_STORAGE_KEY, JSON.stringify(clean));
    accessToken = null;
    tokenExpiresAt = 0;
  }

  async function ensureAccessToken() {
    if (accessToken && Date.now() < tokenExpiresAt - 60_000) return accessToken;
    const cfg = getConfig();
    if (!cfg) throw new Error("Drive not configured");

    const body = new URLSearchParams({
      client_id: cfg.client_id,
      client_secret: cfg.client_secret,
      refresh_token: cfg.refresh_token,
      grant_type: "refresh_token",
    });

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) throw new Error(`Token refresh failed (${res.status})`);
    const data = await res.json();
    accessToken = data.access_token;
    tokenExpiresAt = Date.now() + (data.expires_in || 3500) * 1000;
    return accessToken;
  }

  async function listRoms() {
    const cfg = getConfig();
    const token = await ensureAccessToken();
    const q = `'${cfg.roms_folder_id}' in parents and trashed = false and name contains '.nes'`;
    const url =
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}` +
      `&fields=files(id,name,size)&orderBy=name&pageSize=200`;

    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`List ROMs failed (${res.status})`);
    const data = await res.json();
    return data.files || [];
  }

  async function downloadRomBytes(fileId) {
    const token = await ensureAccessToken();
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`ROM download failed (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async function findSaveFile(romFileId, slot) {
    const cfg = getConfig();
    const token = await ensureAccessToken();
    const name = `${romFileId}_slot${slot}.state.json`;
    const q = `'${cfg.saves_folder_id}' in parents and name = '${name}' and trashed = false`;
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Lookup save failed (${res.status})`);
    const { files } = await res.json();
    return files && files.length ? files[0].id : null;
  }

  async function uploadSaveState(romFileId, slot, stateObj) {
    const cfg = getConfig();
    const token = await ensureAccessToken();
    const existingId = await findSaveFile(romFileId, slot);
    const jsonString = JSON.stringify(stateObj);

    if (existingId) {
      const res = await fetch(
        `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=media`,
        {
          method: "PATCH",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: jsonString,
        }
      );
      if (!res.ok) throw new Error(`Save upload failed (${res.status})`);
      return;
    }

    const boundary = "jiones_boundary_7f9a";
    const metadata = JSON.stringify({
      name: `${romFileId}_slot${slot}.state.json`,
      parents: [cfg.saves_folder_id],
    });
    const multipart =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${jsonString}\r\n--${boundary}--`;

    const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body: multipart,
    });
    if (!res.ok) throw new Error(`Save create failed (${res.status})`);
  }

  async function downloadSaveState(romFileId, slot) {
    const existingId = await findSaveFile(romFileId, slot);
    if (!existingId) return null;
    const token = await ensureAccessToken();
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${existingId}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`Save download failed (${res.status})`);
    return await res.json();
  }

  return { getConfig, saveConfig, listRoms, downloadRomBytes, uploadSaveState, downloadSaveState };
})();

window.DriveClient = DriveClient;