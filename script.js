"use strict";

/* =========================================================
   1. SUPABASE CONFIGURATION & HELPERS
   ========================================================= */
const FD_SUPABASE_URL = "https://rgiljxgbkplgocyukooz.supabase.co";
const FD_SUPABASE_KEY = "sb_publishable_4rCIbIioIP7MQNycgSI86A_dQiz1h_L";

const financeDb = window.supabase
  ? window.supabase.createClient(FD_SUPABASE_URL, FD_SUPABASE_KEY)
  : null;

const ALLOWED_REQUEST_STATUSES = new Set(["pending", "approved", "rejected"]);
const ACTIVE_24H_WINDOW_MS = 24 * 60 * 60 * 1000;
const ACTIVE_24H_MIN_GAMES = 5;

function formatMoney(value) {
  return Number(value || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function formatValue(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[char]));
}

function normalizeStatus(status) {
  const clean = String(status || "pending").trim().toLowerCase();
  return ALLOWED_REQUEST_STATUSES.has(clean) ? clean : "pending";
}

function renderStatusBadge(status, labelOverride = "") {
  const safeClass = normalizeStatus(status);
  const text = labelOverride || safeClass;
  return `<span class="badge ${safeClass}">${escapeHTML(text)}</span>`;
}

function getUserKey(user) {
  return String(user?.id ?? user?.username ?? "");
}

/* =========================================================
   2. 24-HOUR ACTIVE USER METRICS (5+ GAMES IN LAST 24H)
   ========================================================= */
function getUserActiveGames24h(user, nowMs = Date.now()) {
  const rawTimestamps = Array.isArray(user?.recent_game_timestamps)
    ? user.recent_game_timestamps
    : Array.isArray(user?.recentGameTimestamps)
      ? user.recentGameTimestamps
      : null;

  if (rawTimestamps) {
    const cutoff = nowMs - ACTIVE_24H_WINDOW_MS;
    return rawTimestamps
      .map(ts => (typeof ts === "number" ? ts : new Date(ts).getTime()))
      .filter(ms => Number.isFinite(ms) && ms >= cutoff && ms <= nowMs + 60000).length;
  }

  if (user?.active_games_24h !== undefined) {
    return Math.max(0, Number(user.active_games_24h) || 0);
  }
  if (user?.activeGames24h !== undefined) {
    return Math.max(0, Number(user.activeGames24h) || 0);
  }
  return 0;
}

function isUserActive24h(user, nowMs = Date.now()) {
  if (typeof user?.is_active_user === "boolean") return user.is_active_user;
  if (typeof user?.isActiveUser === "boolean") return user.isActiveUser;
  return getUserActiveGames24h(user, nowMs) >= ACTIVE_24H_MIN_GAMES;
}

function renderActive24hBadge(user) {
  const count = getUserActiveGames24h(user);
  const active = isUserActive24h(user);
  if (active) {
    return `<span class="badge active-24h">Active (${count} in 24h)</span>`;
  }
  return `<span class="badge inactive-24h">Inactive (${count}/${ACTIVE_24H_MIN_GAMES})</span>`;
}

/* =========================================================
   3. FINANCIAL DASHBOARD & REQUEST APPROVAL (SUPABASE)
   ========================================================= */
let cachedWalletRequests = [];
let pendingRequestAction = null;
let isSyncingRequests = false;
let requestStatusFilter = "all";
let requestSearchQuery = "";

function computeFinancialTotals(data) {
  let totalDeposit = 0;
  let totalWithdraw = 0;
  let pendingWithdraw = 0;
  let pendingDeposit = 0;
  let approvedCount = 0;

  for (const row of data) {
    const amount = Number(row.amount);
    if (!Number.isFinite(amount)) continue;

    const status = String(row.status || "").trim().toLowerCase();
    const type = String(row.request_type || "").trim().toLowerCase();
    const isDeposit = type === "deposit";
    const isWithdraw = type === "withdrawal" || type === "withdraw";

    if (status === "approved") {
      approvedCount++;
      if (isDeposit) totalDeposit += amount;
      if (isWithdraw) totalWithdraw += amount;
    } else if (status === "pending") {
      if (isDeposit) pendingDeposit += amount;
      if (isWithdraw) pendingWithdraw += amount;
    }
  }

  const netDeposit = totalDeposit - totalWithdraw;
  return {
    totalDeposit,
    totalWithdraw,
    netDeposit,
    pendingDeposit,
    pendingWithdraw,
    approvedCount,
    totalRecords: data.length
  };
}

function calculateSummary(data) {
  const { totalDeposit, totalWithdraw, netDeposit, approvedCount, totalRecords } =
    computeFinancialTotals(data);

  const totalDepositsEl = document.getElementById("totalDeposits");
  const totalWithdrawalsEl = document.getElementById("totalWithdrawals");
  const netDepositsEl = document.getElementById("netDeposits");
  const approvedCountEl = document.getElementById("approvedCount");
  const totalRecordsEl = document.getElementById("totalRecords");

  if (totalDepositsEl) totalDepositsEl.textContent = formatMoney(totalDeposit);
  if (totalWithdrawalsEl) totalWithdrawalsEl.textContent = formatMoney(totalWithdraw);
  if (netDepositsEl) {
    netDepositsEl.textContent = formatMoney(netDeposit);
    netDepositsEl.className = netDeposit >= 0 ? "fd-blue" : "fd-red";
  }
  if (approvedCountEl) approvedCountEl.textContent = String(approvedCount);
  if (totalRecordsEl) totalRecordsEl.textContent = String(totalRecords);
}

function renderRequestActionsCell(row) {
  const status = String(row.status || "pending").trim().toLowerCase();
  const rowId = row.id;

  if (rowId === undefined || rowId === null || String(rowId).trim() === "") {
    return `<span class="fd-muted">No ID</span>`;
  }

  if (status === "pending") {
    const encodedId = encodeURIComponent(String(rowId));
    return `
      <div class="action-group">
        <button class="btn green sm" type="button" data-req-action="approved" data-req-id="${encodedId}">
          ✓ Approve
        </button>
        <button class="btn red sm" type="button" data-req-action="rejected" data-req-id="${encodedId}">
          ✕ Reject
        </button>
      </div>
    `;
  }

  return renderStatusBadge(status);
}

function getFilteredMainRequests() {
  return cachedWalletRequests.filter(r => {
    const st = String(r.status || "pending").trim().toLowerCase();
    if (requestStatusFilter !== "all" && st !== requestStatusFilter) return false;
    if (!requestSearchQuery) return true;
    const q = requestSearchQuery.toLowerCase();
    return (
      String(r.username || "").toLowerCase().includes(q) ||
      String(r.user_id || "").toLowerCase().includes(q) ||
      String(r.request_type || "").toLowerCase().includes(q) ||
      String(r.note || "").toLowerCase().includes(q) ||
      String(r.id || "").toLowerCase().includes(q)
    );
  });
}

function renderMainRequestsTable() {
  const body = document.getElementById("tableBody");
  const headers = document.getElementById("headers");
  if (!body || !headers) return;

  const rows = getFilteredMainRequests();

  if (rows.length === 0) {
    headers.innerHTML = `
      <th>Actions</th>
      <th>User</th>
      <th>Type</th>
      <th>Amount</th>
      <th>Note</th>
      <th>Status</th>
      <th>Created</th>
    `;
    body.innerHTML = `<tr><td colspan="7" class="fd-empty">No matching requests</td></tr>`;
    return;
  }

  const preferred = ["username", "user_id", "request_type", "amount", "note", "status", "created_at"];
  const allKeys = Object.keys(rows[0]);
  const columns = preferred.filter(col => allKeys.includes(col));
  const finalCols = columns.length ? columns : allKeys;

  headers.innerHTML = `
    <th>Actions</th>
    ${finalCols.map(column => `<th>${escapeHTML(column)}</th>`).join("")}
  `;

  body.innerHTML = rows.map(row => `
    <tr>
      <td>${renderRequestActionsCell(row)}</td>
      ${finalCols.map(column => {
        if (column === "status") {
          return `<td>${renderStatusBadge(row[column] || "pending")}</td>`;
        }
        if (column === "amount") {
          return `<td>${formatMoney(row[column])}</td>`;
        }
        return `<td>${escapeHTML(formatValue(row[column]))}</td>`;
      }).join("")}
    </tr>
  `).join("");
}

async function loadData() {
  if (isSyncingRequests) return;
  isSyncingRequests = true;

  const status = document.getElementById("status");
  const body = document.getElementById("tableBody");
  const button = document.getElementById("refreshBtn");
  const syncBtn = document.getElementById("syncRequestsBtn");

  if (button) button.disabled = true;
  if (syncBtn) syncBtn.disabled = true;

  if (status) {
    status.className = "fd-status";
    status.textContent = "Loading...";
  }
  if (body) {
    body.innerHTML = `<tr><td class="fd-empty">Loading...</td></tr>`;
  }

  try {
    if (!financeDb) {
      throw new Error("Supabase client is not initialized.");
    }

    const { data, error } = await financeDb
      .from("bingo_wallet_requests")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);

    if (error) throw error;

    cachedWalletRequests = Array.isArray(data) ? data : [];
    calculateSummary(cachedWalletRequests);
    renderMainRequestsTable();

    const pendingCount = cachedWalletRequests.filter(
      r => String(r.status || "").trim().toLowerCase() === "pending"
    ).length;

    if (status) {
      status.textContent = `Connected • ${cachedWalletRequests.length} records (${pendingCount} pending)`;
      status.className = "fd-status success";
    }

    const adminPendingEl = document.getElementById("adminPending");
    if (adminPendingEl) adminPendingEl.textContent = String(pendingCount);

    if (adminAuthenticated && document.getElementById("adminModal")?.classList.contains("open")) {
      renderAdminTab(currentAdminTab);
    }
  } catch (error) {
    if (status) {
      status.textContent = "ERROR: " + error.message;
      status.className = "fd-status error";
    }

    ["totalDeposits", "totalWithdrawals", "netDeposits", "approvedCount", "totalRecords"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = "--";
    });

    if (body) {
      body.innerHTML = `<tr><td class="fd-empty">Unable to load records</td></tr>`;
    }
    console.error(error);
  } finally {
    isSyncingRequests = false;
    if (button) button.disabled = false;
    if (syncBtn) syncBtn.disabled = false;
  }
}

function promptRequestAction(requestId, targetStatus) {
  const req = cachedWalletRequests.find(r => String(r.id) === String(requestId));
  if (!req) return;

  if (String(req.status || "").trim().toLowerCase() !== "pending") {
    return;
  }

  pendingRequestAction = { requestId, targetStatus, req };

  const isApprove = targetStatus === "approved";
  const titleEl = document.getElementById("requestActionTitle");
  const promptEl = document.getElementById("requestActionPrompt");
  const confirmBtn = document.getElementById("confirmRequestActionBtn");
  const msgEl = document.getElementById("requestActionMessage");

  if (titleEl) {
    titleEl.textContent = isApprove ? "Approve Wallet Request" : "Reject Wallet Request";
    titleEl.className = isApprove ? "fd-green" : "fd-red";
  }

  const userLabel = req.username || req.user_id || req.email || "Unknown User";
  const typeLabel = String(req.request_type || "transaction").toUpperCase();
  const amtLabel = formatMoney(req.amount);

  if (promptEl) {
    promptEl.innerHTML = `
      Are you sure you want to <strong>${isApprove ? "APPROVE" : "REJECT"}</strong> this
      <strong>${escapeHTML(typeLabel)}</strong> request of <strong>${escapeHTML(amtLabel)}</strong>
      for <strong>${escapeHTML(userLabel)}</strong>?
    `;
  }

  if (confirmBtn) {
    confirmBtn.className = isApprove ? "btn green" : "btn red";
    confirmBtn.textContent = isApprove ? "✓ Confirm Approve" : "✕ Confirm Reject";
    confirmBtn.disabled = false;
  }
  if (msgEl) msgEl.textContent = "";

  openModal("requestActionModal");
}

async function syncUserBalanceForRequest(req) {
  const amount = Number(req.amount);
  if (!Number.isFinite(amount) || amount <= 0) return;

  const reqType = String(req.request_type || "").trim().toLowerCase();
  const delta = reqType === "deposit"
    ? amount
    : (reqType === "withdrawal" || reqType === "withdraw")
      ? -amount
      : 0;

  if (delta === 0) return;

  await fetchAdminUsers();

  const matchUser = adminUsersList.find(u =>
    (req.user_id !== undefined && req.user_id !== null && String(u.id) === String(req.user_id)) ||
    (req.username && String(u.username || "").toLowerCase() === String(req.username).toLowerCase()) ||
    (req.email && String(u.email || "").toLowerCase() === String(req.email).toLowerCase())
  );

  if (!matchUser) return;

  const balanceField = matchUser.balance !== undefined ? "balance" : "credits";
  const currentBal = Number(matchUser[balanceField] || 0);
  const nextBal = Math.max(0, currentBal + delta);

  if (userSourceMode === "supabase" && detectedUserTable && matchUser.id !== undefined) {
    const { error } = await financeDb
      .from(detectedUserTable)
      .update({ [balanceField]: nextBal })
      .eq("id", matchUser.id);
    if (error) throw error;
  } else {
    const users = getLocalUsers();
    const targetKey = getUserKey(matchUser);
    const idx = users.findIndex(u => getUserKey(u) === targetKey);
    if (idx !== -1) {
      users[idx][balanceField] = nextBal;
      saveLocalUsers(users);
    }
  }
}

async function executeRequestAction() {
  if (!pendingRequestAction) return;

  const btn = document.getElementById("confirmRequestActionBtn");
  const msg = document.getElementById("requestActionMessage");
  if (btn) btn.disabled = true;
  if (msg) {
    msg.className = "message fd-muted";
    msg.textContent = "Updating request in Supabase...";
  }

  try {
    const { requestId, targetStatus, req } = pendingRequestAction;

    const { error } = await financeDb
      .from("bingo_wallet_requests")
      .update({
        status: targetStatus,
        reviewed_at: new Date().toISOString()
      })
      .eq("id", requestId);

    if (error && /reviewed_at/i.test(error.message)) {
      const retry = await financeDb
        .from("bingo_wallet_requests")
        .update({ status: targetStatus })
        .eq("id", requestId);
      if (retry.error) throw retry.error;
    } else if (error) {
      throw error;
    }

    if (targetStatus === "approved") {
      await syncUserBalanceForRequest(req);
    }

    closeModal("requestActionModal");
    pendingRequestAction = null;

    isSyncingRequests = false;
    await loadData();
    if (adminAuthenticated && document.getElementById("adminModal")?.classList.contains("open")) {
      await refreshAdmin();
    }
  } catch (err) {
    if (msg) {
      msg.className = "message fd-red";
      msg.textContent = "Update failed: " + err.message;
    }
    console.error("executeRequestAction error:", err);
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* =========================================================
   4. GAME SETTINGS (SUPABASE)
   ========================================================= */
const GAME_SETTINGS_TABLE = "bingo_game_settings";
const GAME_SETTINGS_ID = "default";

function setGameSettingsStatus(message, type = "") {
  const el = document.getElementById("gsStatus");
  if (!el) return;
  el.textContent = message;
  el.className = type ? `fd-status ${type}` : "fd-status";
}

function populateGameSettingsForm(row) {
  if (!row) return;
  document.getElementById("gsMinBet").value = row.min_bet ?? 10;
  document.getElementById("gsMaxBet").value = row.max_bet ?? 500;
  document.getElementById("gsHouseEdge").value = row.house_edge_percent ?? 10;
  document.getElementById("gsCallInterval").value = row.call_interval_ms ?? 3000;
  document.getElementById("gsMaxCards").value = row.max_cards_per_player ?? 4;
  document.getElementById("gsAutoCall").checked = Boolean(row.auto_call_enabled);
  document.getElementById("gsMaintenance").checked = Boolean(row.maintenance_mode);
}

async function saveGameSettingsToSupabase(settings) {
  const payload = {
    id: GAME_SETTINGS_ID,
    min_bet: Number(settings.min_bet),
    max_bet: Number(settings.max_bet),
    house_edge_percent: Number(settings.house_edge_percent),
    call_interval_ms: parseInt(settings.call_interval_ms, 10),
    max_cards_per_player: parseInt(settings.max_cards_per_player, 10),
    auto_call_enabled: Boolean(settings.auto_call_enabled),
    maintenance_mode: Boolean(settings.maintenance_mode),
    updated_at: new Date().toISOString()
  };

  if (payload.max_bet < payload.min_bet) {
    throw new Error("Maximum bet cannot be less than minimum bet.");
  }

  const { data, error } = await financeDb
    .from(GAME_SETTINGS_TABLE)
    .upsert(payload, { onConflict: "id" })
    .select()
    .single();

  if (error) throw error;
  return data;
}

async function loadGameSettings() {
  const btn = document.getElementById("loadSettingsBtn");
  if (btn) btn.disabled = true;
  setGameSettingsStatus("Loading game settings...");

  try {
    if (!financeDb) {
      throw new Error("Supabase client is not initialized.");
    }

    const { data, error } = await financeDb
      .from(GAME_SETTINGS_TABLE)
      .select("*")
      .eq("id", GAME_SETTINGS_ID)
      .maybeSingle();

    if (error) throw error;

    if (data) {
      populateGameSettingsForm(data);
      const updated = data.updated_at ? new Date(data.updated_at).toLocaleString() : "synced";
      setGameSettingsStatus(`Loaded • Updated ${updated}`, "success");
    } else {
      populateGameSettingsForm({
        min_bet: 10,
        max_bet: 500,
        house_edge_percent: 10,
        call_interval_ms: 3000,
        max_cards_per_player: 4,
        auto_call_enabled: true,
        maintenance_mode: false
      });
      setGameSettingsStatus("No row yet • Showing defaults (click Save to create)", "");
    }
  } catch (err) {
    setGameSettingsStatus("ERROR: " + err.message, "error");
    console.error("loadGameSettings error:", err);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleSaveGameSettings(event) {
  event.preventDefault();
  const btn = document.getElementById("saveSettingsBtn");
  if (btn) btn.disabled = true;
  setGameSettingsStatus("Saving to Supabase...");

  try {
    const settings = {
      min_bet: document.getElementById("gsMinBet").value,
      max_bet: document.getElementById("gsMaxBet").value,
      house_edge_percent: document.getElementById("gsHouseEdge").value,
      call_interval_ms: document.getElementById("gsCallInterval").value,
      max_cards_per_player: document.getElementById("gsMaxCards").value,
      auto_call_enabled: document.getElementById("gsAutoCall").checked,
      maintenance_mode: document.getElementById("gsMaintenance").checked
    };

    const saved = await saveGameSettingsToSupabase(settings);
    populateGameSettingsForm(saved);
    setGameSettingsStatus(`Saved at ${new Date(saved.updated_at).toLocaleTimeString()}`, "success");
  } catch (err) {
    setGameSettingsStatus("SAVE FAILED: " + err.message, "error");
    console.error("handleSaveGameSettings error:", err);
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* =========================================================
   5. STANDALONE ADMIN PANEL & USER MANAGEMENT
   ========================================================= */
const ADMIN_USER = "admin";
const ADMIN_PASS = "admin123";
const LOCAL_USERS_KEY = "bingo_arena_users";
const CANDIDATE_USER_TABLES = ["bingo_users", "profiles", "users"];

let adminAuthenticated = false;
let pendingAuthCallback = null;
let currentAdminTab = "overview";
let adminUsersList = [];
let userSourceMode = "local";
let detectedUserTable = null;
let pendingDeleteUser = null;
let userSearchQuery = "";
let userFilterMode = "all"; // "all" | "active24h" | "suspended"
let lastModalTrigger = null;

function openModal(id) {
  const el = document.getElementById(id);
  if (el) {
    if (document.activeElement instanceof HTMLElement) {
      lastModalTrigger = document.activeElement;
    }
    el.classList.add("open");
  }
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove("open");
  if (id === "adminLoginModal") {
    pendingAuthCallback = null;
  }
  if (lastModalTrigger && typeof lastModalTrigger.focus === "function") {
    lastModalTrigger.focus();
    lastModalTrigger = null;
  }
}

function openAdminLogin(subtitleText = "Enter administrator credentials to continue with this action.", onSuccess = null) {
  const usernameInput = document.getElementById("adminUsername");
  const passwordInput = document.getElementById("adminPassword");
  const subtitleEl = document.getElementById("adminLoginSubtitle");
  const msg = document.getElementById("adminLoginMessage");

  pendingAuthCallback = typeof onSuccess === "function" ? onSuccess : null;

  if (subtitleEl) subtitleEl.textContent = subtitleText;
  if (usernameInput) usernameInput.value = "";
  if (passwordInput) passwordInput.value = "";
  if (msg) msg.textContent = "";

  openModal("adminLoginModal");
  if (usernameInput) usernameInput.focus();
}

function requireAdminAuth(actionLabel, callback) {
  if (adminAuthenticated) {
    resetIdleTimer();
    callback();
    return;
  }

  openAdminLogin(
    `Enter administrator credentials to ${actionLabel}.`,
    callback
  );
}

function handleAdminLoginSubmit(event) {
  event.preventDefault();
  const u = document.getElementById("adminUsername").value.trim();
  const p = document.getElementById("adminPassword").value;
  const msg = document.getElementById("adminLoginMessage");

  if (u !== ADMIN_USER || p !== ADMIN_PASS) {
    msg.textContent = "Invalid administrator username or password.";
    return;
  }

  const callbackToRun = pendingAuthCallback;
  adminAuthenticated = true;
  pendingAuthCallback = null;
  msg.textContent = "";
  closeModal("adminLoginModal");
  resetIdleTimer();

  if (callbackToRun) {
    callbackToRun();
  } else {
    openModal("adminModal");
    refreshAdmin();
  }
}

function adminLogout() {
  adminAuthenticated = false;
  pendingAuthCallback = null;
  clearIdleTimer();
  closeModal("adminModal");
  closeModal("requestActionModal");
  closeModal("deleteUserModal");
  closeModal("adminLoginModal");
}

function getLocalUsers() {
  try {
    const raw = localStorage.getItem(LOCAL_USERS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object") return Object.values(parsed);
    return [];
  } catch {
    return [];
  }
}

function saveLocalUsers(users) {
  localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users));
}

async function fetchAdminUsers() {
  if (financeDb) {
    for (const tableName of CANDIDATE_USER_TABLES) {
      try {
        const { data, error } = await financeDb.from(tableName).select("*").limit(300);
        if (!error && Array.isArray(data)) {
          adminUsersList = data;
          userSourceMode = "supabase";
          detectedUserTable = tableName;
          return adminUsersList;
        }
      } catch {
        // Try next candidate table
      }
    }
  }

  adminUsersList = getLocalUsers();
  userSourceMode = "local";
  detectedUserTable = null;
  return adminUsersList;
}

function getUserBalance(user) {
  const val = user.balance !== undefined ? user.balance : user.credits;
  return Number(val || 0);
}

function getUserGamesPlayed(user) {
  return Number(user.games_played ?? user.gamesPlayed ?? 0);
}

function isUserSuspended(user) {
  return Boolean(user.suspended ?? user.is_suspended ?? false);
}

function promptDeleteUser(identifier) {
  const user = adminUsersList.find(u => getUserKey(u) === String(identifier));
  if (!user) return;

  pendingDeleteUser = user;
  const label = user.username || user.email || user.id;
  document.getElementById("deleteUserPrompt").innerHTML = `
    Are you sure you want to permanently delete user <strong>${escapeHTML(label)}</strong>?
  `;
  document.getElementById("deleteUserMessage").textContent = "";
  openModal("deleteUserModal");
}

async function executeDeleteUser() {
  if (!pendingDeleteUser) return;

  const btn = document.getElementById("confirmDeleteUserBtn");
  const msg = document.getElementById("deleteUserMessage");
  if (btn) btn.disabled = true;
  if (msg) {
    msg.className = "message fd-muted";
    msg.textContent = "Deleting user...";
  }

  try {
    const target = pendingDeleteUser;

    if (userSourceMode === "supabase" && detectedUserTable && target.id !== undefined) {
      const { error } = await financeDb.from(detectedUserTable).delete().eq("id", target.id);
      if (error) throw error;
    } else {
      const targetKey = getUserKey(target);
      const users = getLocalUsers().filter(u => getUserKey(u) !== targetKey);
      saveLocalUsers(users);
    }

    closeModal("deleteUserModal");
    pendingDeleteUser = null;
    await refreshAdmin();
  } catch (err) {
    if (msg) {
      msg.className = "message fd-red";
      msg.textContent = "Delete failed: " + err.message;
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function toggleSuspendUser(identifier) {
  const user = adminUsersList.find(u => getUserKey(u) === String(identifier));
  if (!user) return;

  const nextSuspended = !isUserSuspended(user);
  if (userSourceMode === "supabase" && detectedUserTable && user.id !== undefined) {
    const { error } = await financeDb
      .from(detectedUserTable)
      .update({ suspended: nextSuspended })
      .eq("id", user.id);
    if (error) {
      console.error("toggleSuspendUser error:", error);
      return;
    }
  } else {
    const targetKey = getUserKey(user);
    const users = getLocalUsers().map(u =>
      getUserKey(u) === targetKey ? { ...u, suspended: nextSuspended } : u
    );
    saveLocalUsers(users);
  }
  await refreshAdmin();
}

async function adjustUserBalance(identifier) {
  const user = adminUsersList.find(u => getUserKey(u) === String(identifier));
  if (!user) return;

  const current = getUserBalance(user);
  const input = prompt(`New credit balance for ${user.username || user.id}:`, String(current));
  if (input === null) return;

  const nextBal = Number(input);
  if (!Number.isFinite(nextBal) || nextBal < 0) {
    alert("Enter a valid non-negative number.");
    return;
  }

  const field = user.balance !== undefined ? "balance" : "credits";
  if (userSourceMode === "supabase" && detectedUserTable && user.id !== undefined) {
    const { error } = await financeDb
      .from(detectedUserTable)
      .update({ [field]: nextBal })
      .eq("id", user.id);
    if (error) {
      console.error("adjustUserBalance error:", error);
      return;
    }
  } else {
    const targetKey = getUserKey(user);
    const users = getLocalUsers().map(u =>
      getUserKey(u) === targetKey ? { ...u, [field]: nextBal } : u
    );
    saveLocalUsers(users);
  }
  await refreshAdmin();
}

function adminTab(tab, btn) {
  currentAdminTab = tab;
  document.querySelectorAll("#adminTabs .btn").forEach(b => b.classList.remove("active"));
  if (btn) {
    btn.classList.add("active");
  } else {
    const matching = document.querySelector(`#adminTabs .btn[data-tab="${tab}"]`);
    if (matching) matching.classList.add("active");
  }
  renderAdminTab(tab);
}

function renderUsersTableSection(users, titlePrefix = "All Users") {
  const filtered = users.filter(u => {
    if (userFilterMode === "active24h" && !isUserActive24h(u)) return false;
    if (userFilterMode === "suspended" && !isUserSuspended(u)) return false;

    if (!userSearchQuery) return true;
    const q = userSearchQuery.toLowerCase();
    return (
      String(u.username || "").toLowerCase().includes(q) ||
      String(u.unique_id || u.uniqueId || "").toLowerCase().includes(q) ||
      String(u.referred_by || u.referredBy || "").toLowerCase().includes(q) ||
      String(u.email || "").toLowerCase().includes(q) ||
      String(u.id || "").toLowerCase().includes(q)
    );
  });

  return `
    <div class="admin-toolbar">
      <strong>${escapeHTML(titlePrefix)} (${filtered.length} / ${users.length}) · Source: ${escapeHTML(userSourceMode.toUpperCase())}</strong>
      <div class="filter-group">
        <button class="btn sm filter-pill ${userFilterMode === "all" ? "active" : ""}" type="button" data-user-filter="all">All (${users.length})</button>
        <button class="btn sm filter-pill ${userFilterMode === "active24h" ? "active" : ""}" type="button" data-user-filter="active24h">Active 24h (${users.filter(isUserActive24h).length})</button>
        <button class="btn sm filter-pill ${userFilterMode === "suspended" ? "active" : ""}" type="button" data-user-filter="suspended">Suspended (${users.filter(isUserSuspended).length})</button>
      </div>
      <input id="adminUserSearchInput" type="text" placeholder="Search user, ID, ref..." value="${escapeHTML(userSearchQuery)}">
    </div>
    <div class="fd-table-wrap">
      <table>
        <thead>
          <tr>
            <th>User</th>
            <th>Player ID</th>
            <th>Referred By</th>
            <th>24h Active</th>
            <th>Games</th>
            <th>Balance</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${filtered.length ? filtered.map(u => {
            const encodedKey = encodeURIComponent(getUserKey(u));
            const suspended = isUserSuspended(u);
            const playerId = u.unique_id || u.uniqueId || "-";
            const refBy = u.referred_by || u.referredBy || "-";
            return `
              <tr>
                <td>${escapeHTML(u.username || u.email || u.id || "Unknown")}</td>
                <td>${escapeHTML(playerId)}</td>
                <td>${escapeHTML(refBy)}</td>
                <td>${renderActive24hBadge(u)}</td>
                <td>${escapeHTML(String(getUserGamesPlayed(u)))}</td>
                <td>${formatMoney(getUserBalance(u))}</td>
                <td>${renderStatusBadge(suspended ? "rejected" : "approved", suspended ? "Suspended" : "Active")}</td>
                <td>
                  <div class="action-group">
                    <button class="btn sm" type="button" data-user-action="balance" data-user-key="${encodedKey}">Balance</button>
                    <button class="btn sm" type="button" data-user-action="suspend" data-user-key="${encodedKey}">${suspended ? "Activate" : "Suspend"}</button>
                    <button class="btn red sm" type="button" data-user-action="delete" data-user-key="${encodedKey}">🗑 Delete</button>
                  </div>
                </td>
              </tr>
            `;
          }).join("") : `<tr><td colspan="8" class="fd-empty">No matching users found</td></tr>`}
        </tbody>
      </table>
    </div>
  `;
}

function bindUserTabControls() {
  const content = document.getElementById("adminContent");
  if (!content) return;

  const searchInput = document.getElementById("adminUserSearchInput");
  if (searchInput) {
    searchInput.addEventListener("input", event => {
      userSearchQuery = event.target.value;
      renderAdminTab(currentAdminTab);
      const nextInput = document.getElementById("adminUserSearchInput");
      if (nextInput) {
        nextInput.focus();
        const len = nextInput.value.length;
        nextInput.setSelectionRange(len, len);
      }
    });
  }

  content.querySelectorAll("[data-user-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      userFilterMode = btn.getAttribute("data-user-filter") || "all";
      renderAdminTab(currentAdminTab);
    });
  });
}

function renderAdminTab(tab = currentAdminTab) {
  const content = document.getElementById("adminContent");
  if (!content) return;

  const totals = computeFinancialTotals(cachedWalletRequests);
  const active24hUsers = adminUsersList.filter(isUserActive24h);

  if (tab === "overview") {
    content.innerHTML = `
      <div class="summary-grid">
        <div class="summary-card">
          <small>Active Users (5+ games / 24h)</small>
          <strong class="fd-blue">${active24hUsers.length}</strong>
        </div>
        <div class="summary-card">
          <small>All Users</small>
          <strong>${adminUsersList.length}</strong>
        </div>
        <div class="summary-card">
          <small>Total Deposit</small>
          <strong class="fd-green">${formatMoney(totals.totalDeposit)}</strong>
        </div>
        <div class="summary-card">
          <small>Total Withdraw</small>
          <strong class="fd-red">${formatMoney(totals.totalWithdraw)}</strong>
        </div>
        <div class="summary-card">
          <small>Net Deposit</small>
          <strong class="${totals.netDeposit >= 0 ? "fd-blue" : "fd-red"}">${formatMoney(totals.netDeposit)}</strong>
        </div>
      </div>
      ${renderUsersTableSection(adminUsersList, "Active & All Users")}
    `;
    bindUserTabControls();
    return;
  }

  if (tab === "users") {
    content.innerHTML = renderUsersTableSection(adminUsersList, "All Users");
    bindUserTabControls();
    return;
  }

  if (tab === "requests") {
    const rows = getFilteredMainRequests();

    content.innerHTML = `
      <div class="admin-toolbar">
        <strong>Wallet Requests (${rows.length} / ${cachedWalletRequests.length})</strong>
        <button class="btn sm" id="syncRequestsBtn" type="button" ${isSyncingRequests ? "disabled" : ""}>↻ Sync</button>
      </div>
      <div class="fd-table-wrap">
        <table>
          <thead>
            <tr>
              <th>Actions</th>
              <th>User</th>
              <th>Type</th>
              <th>Amount</th>
              <th>Note / Ref</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${rows.length ? rows.map(r => `
              <tr>
                <td>${renderRequestActionsCell(r)}</td>
                <td>${escapeHTML(r.username || r.user_id || r.email || "-")}</td>
                <td>${escapeHTML(r.request_type || "-")}</td>
                <td>${formatMoney(r.amount)}</td>
                <td>${escapeHTML(r.note || "-")}</td>
                <td>${renderStatusBadge(r.status || "pending")}</td>
              </tr>
            `).join("") : `<tr><td colspan="6" class="fd-empty">No matching requests</td></tr>`}
          </tbody>
        </table>
      </div>
    `;

    document.getElementById("syncRequestsBtn")?.addEventListener("click", loadData);
    return;
  }

  if (tab === "finances") {
    content.innerHTML = `
      <div class="summary-grid">
        <div class="summary-card">
          <small>Total Deposit (Approved)</small>
          <strong class="fd-green">${formatMoney(totals.totalDeposit)}</strong>
        </div>
        <div class="summary-card">
          <small>Total Withdraw (Approved)</small>
          <strong class="fd-red">${formatMoney(totals.totalWithdraw)}</strong>
        </div>
        <div class="summary-card">
          <small>Net Deposit</small>
          <strong class="${totals.netDeposit >= 0 ? "fd-blue" : "fd-red"}">${formatMoney(totals.netDeposit)}</strong>
        </div>
        <div class="summary-card">
          <small>Pending Withdrawals</small>
          <strong class="fd-muted">${formatMoney(totals.pendingWithdraw)}</strong>
        </div>
      </div>
      <p class="admin-note">Net Deposit is calculated from approved deposits minus approved withdrawals across loaded wallet requests.</p>
    `;
    return;
  }

  content.innerHTML = `
    <p>Game settings are synced directly with Supabase table <strong>${escapeHTML(GAME_SETTINGS_TABLE)}</strong>.</p>
    <p class="admin-note">Use the <strong>GAME SETTINGS</strong> panel on the main page to update bets, house edge, ball call interval, and maintenance mode.</p>
  `;
}

async function refreshAdmin() {
  if (!adminAuthenticated) return;
  calculateSummary(cachedWalletRequests);
  await fetchAdminUsers();

  const totals = computeFinancialTotals(cachedWalletRequests);
  const totalCredits = adminUsersList.reduce((sum, u) => sum + getUserBalance(u), 0);
  const active24hCount = adminUsersList.filter(isUserActive24h).length;
  const pendingCount = cachedWalletRequests.filter(
    r => String(r.status || "").trim().toLowerCase() === "pending"
  ).length;

  const usersEl = document.getElementById("adminUsers");
  const creditsEl = document.getElementById("adminCredits");
  const houseEl = document.getElementById("adminHouse");
  const pendingEl = document.getElementById("adminPending");
  const sourceEl = document.getElementById("adminDataSource");

  if (usersEl) usersEl.textContent = `${adminUsersList.length} (${active24hCount} 24h)`;
  if (creditsEl) creditsEl.textContent = formatMoney(totalCredits);
  if (houseEl) houseEl.textContent = formatMoney(totals.netDeposit);
  if (pendingEl) pendingEl.textContent = String(pendingCount);
  if (sourceEl) {
    sourceEl.textContent =
      `ADMINISTRATOR ACCESS · SUPABASE + ${userSourceMode.toUpperCase()} USERS · ACTIVE 24H: ${active24hCount}`;
  }

  renderAdminTab(currentAdminTab);
}

/* =========================================================
   6. 30-SECOND IDLE AUTO-LOGOUT & INITIALIZATION
   ========================================================= */
const IDLE_TIMEOUT_MS = 30 * 1000;
let idleTimer = null;
let idleCountdownInterval = null;
let idleSecondsRemaining = 30;

function updateIdleBadge() {
  const badge = document.getElementById("sessionTimerBadge");
  if (!badge) return;
  if (!adminAuthenticated) {
    badge.textContent = "Logged Out";
    return;
  }
  badge.textContent = `Idle Logout: ${idleSecondsRemaining}s`;
}

function clearIdleTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (idleCountdownInterval) {
    clearInterval(idleCountdownInterval);
    idleCountdownInterval = null;
  }
  idleSecondsRemaining = 30;
  updateIdleBadge();
}

function handleIdleLogout() {
  clearIdleTimer();
  if (!adminAuthenticated) return;

  adminAuthenticated = false;
  pendingAuthCallback = null;
  closeModal("adminModal");
  closeModal("requestActionModal");
  closeModal("deleteUserModal");
  closeModal("adminLoginModal");
}

function resetIdleTimer() {
  if (!adminAuthenticated) {
    clearIdleTimer();
    return;
  }

  clearIdleTimer();
  idleSecondsRemaining = 30;
  updateIdleBadge();

  idleCountdownInterval = setInterval(() => {
    idleSecondsRemaining = Math.max(0, idleSecondsRemaining - 1);
    updateIdleBadge();
  }, 1000);

  idleTimer = setTimeout(handleIdleLogout, IDLE_TIMEOUT_MS);
}

function bindEventListeners() {
  document.getElementById("openAdminBtn")?.addEventListener("click", () => {
    if (adminAuthenticated) {
      resetIdleTimer();
      openModal("adminModal");
      refreshAdmin();
      return;
    }
    openAdminLogin("Enter administrator credentials to open the Admin Control Panel.", () => {
      openModal("adminModal");
      refreshAdmin();
    });
  });

  document.getElementById("refreshBtn")?.addEventListener("click", loadData);
  document.getElementById("loadSettingsBtn")?.addEventListener("click", loadGameSettings);
  document.getElementById("gameSettingsForm")?.addEventListener("submit", handleSaveGameSettings);

  document.querySelectorAll("[data-main-req-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      requestStatusFilter = btn.getAttribute("data-main-req-filter") || "all";
      document.querySelectorAll("[data-main-req-filter]").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      renderMainRequestsTable();
    });
  });

  document.getElementById("mainReqSearchInput")?.addEventListener("input", event => {
    requestSearchQuery = event.target.value;
    renderMainRequestsTable();
  });

  document.getElementById("adminLoginForm")?.addEventListener("submit", handleAdminLoginSubmit);
  document.getElementById("cancelAdminLoginBtn")?.addEventListener("click", () => closeModal("adminLoginModal"));
  document.getElementById("adminRefreshBtn")?.addEventListener("click", refreshAdmin);
  document.getElementById("adminLogoutBtn")?.addEventListener("click", adminLogout);
  document.getElementById("closeAdminModalBtn")?.addEventListener("click", () => closeModal("adminModal"));

  document.getElementById("cancelRequestActionBtn")?.addEventListener("click", () => closeModal("requestActionModal"));
  document.getElementById("confirmRequestActionBtn")?.addEventListener("click", executeRequestAction);

  document.getElementById("cancelDeleteUserBtn")?.addEventListener("click", () => closeModal("deleteUserModal"));
  document.getElementById("confirmDeleteUserBtn")?.addEventListener("click", executeDeleteUser);

  document.querySelectorAll("#adminTabs .btn[data-tab]").forEach(btn => {
    btn.addEventListener("click", () => {
      const tabName = btn.getAttribute("data-tab");
      if (tabName) {
        resetIdleTimer();
        adminTab(tabName, btn);
      }
    });
  });

  document.addEventListener("click", event => {
    const reqBtn = event.target.closest("[data-req-action][data-req-id]");
    if (reqBtn) {
      const action = reqBtn.getAttribute("data-req-action");
      const encodedId = reqBtn.getAttribute("data-req-id");
      const reqId = encodedId ? decodeURIComponent(encodedId) : "";
      if (reqId && (action === "approved" || action === "rejected")) {
        requireAdminAuth(`${action} wallet request #${reqId}`, () => {
          promptRequestAction(reqId, action);
        });
      }
      return;
    }

    const userBtn = event.target.closest("[data-user-action][data-user-key]");
    if (userBtn) {
      const action = userBtn.getAttribute("data-user-action");
      const encodedKey = userBtn.getAttribute("data-user-key");
      const userKey = encodedKey ? decodeURIComponent(encodedKey) : "";
      if (!userKey) return;

      if (action === "balance") {
        requireAdminAuth("adjust user balance", () => adjustUserBalance(userKey));
      } else if (action === "suspend") {
        requireAdminAuth("toggle user status", () => toggleSuspendUser(userKey));
      } else if (action === "delete") {
        requireAdminAuth("delete user account", () => promptDeleteUser(userKey));
      }
    }
  });

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    const modalOrder = [
      "deleteUserModal",
      "requestActionModal",
      "adminModal",
      "adminLoginModal"
    ];
    for (const id of modalOrder) {
      const el = document.getElementById(id);
      if (el && el.classList.contains("open")) {
        closeModal(id);
        break;
      }
    }
  });

  ["pointerdown", "keydown", "scroll"].forEach(evt => {
    document.addEventListener(evt, () => {
      if (adminAuthenticated) {
        resetIdleTimer();
      }
    }, { passive: true });
  });
}

async function initAdminPortal() {
  bindEventListeners();
  updateIdleBadge();
  await Promise.all([
    loadData(),
    loadGameSettings()
  ]);
}

document.addEventListener("DOMContentLoaded", initAdminPortal);