"use strict";

/* ============================================================
   PIZZA的家毛孩管理系統 — 第一階段
   飼主 / 毛孩資料、照片、搜尋、CSV 匯出
   資料存放在 Supabase，登入後家人共用同一份資料。
   ============================================================ */

const appEl = document.getElementById("app");
const toastEl = document.getElementById("toast");
const config = window.PIZZA_PET_CONFIG || {};

const SPECIES_LABEL = { dog: "狗狗", cat: "貓咪", other: "其他" };
const SPECIES_ICON = { dog: "🐶", cat: "🐱", other: "🐾" };
const SEX_LABEL = { male: "公", female: "母", unknown: "未知" };
const NEUTERED_LABEL = { yes: "已絕育", no: "未絕育", unknown: "未知" };
const MAX_PHOTOS = 5;

const state = {
  supabase: null,
  user: null,
  me: null,              // family_members 自己的那一列
  members: new Map(),    // user_id -> family_members
  owners: [],
  pets: [],
  photos: [],            // pet_photos 全部
  photoUrls: new Map(),  // storage_path -> signed URL
  view: { name: "dashboard" },
  petSearch: "",
  ownerSearch: "",
  loading: false,
};

/* ---------------- 小工具 ---------------- */

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function toast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { toastEl.hidden = true; }, message.length > 40 ? 9000 : 3200);
}

function friendlyError(error, fallback = "發生錯誤，請稍後再試一次。") {
  const msg = String(error?.message || error || "");
  if (/Invalid login credentials/i.test(msg)) return "Email 或密碼不正確，請再確認一次。";
  if (/Email not confirmed/i.test(msg)) return "這個帳號還沒完成 Email 確認，請先到信箱點確認連結。";
  if (/最多只能有 5 張/.test(msg)) return "每隻毛孩最多只能有 5 張照片。";
  if (/編號建立後不能更改/.test(msg)) return "編號建立後不能更改。";
  if (/duplicate key|unique/i.test(msg)) return "資料重複了，請檢查後再試一次。";
  if (/row-level security|permission|not authorized/i.test(msg)) {
    return "你的帳號還沒有被加入家人名單，或沒有這個操作權限。";
  }
  if (/Failed to fetch|NetworkError/i.test(msg)) return "網路連線有問題，請確認網路後再試一次。";
  // 未預期的錯誤把原始訊息一起顯示，方便截圖回報排查。
  return msg ? `${fallback}（${msg}）` : fallback;
}

function formatDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-TW", {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso + (iso.length === 10 ? "T00:00:00" : ""));
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit" });
}

function memberName(userId) {
  if (!userId) return "";
  const m = state.members.get(userId);
  if (m) return m.display_name || m.email;
  return String(userId).slice(0, 8);
}

function ownerById(id) { return state.owners.find((o) => o.id === id) || null; }
function petById(id) { return state.pets.find((p) => p.id === id) || null; }
function photosOfPet(petId) {
  return state.photos
    .filter((p) => p.pet_id === petId)
    .sort((a, b) => (a.sort_order - b.sort_order) || String(a.created_at).localeCompare(String(b.created_at)));
}
function firstPhotoUrl(petId) {
  const list = photosOfPet(petId);
  if (!list.length) return "";
  return state.photoUrls.get(list[0].storage_path) || "";
}

function configReady() {
  return Boolean(
    config.SUPABASE_URL &&
    config.SUPABASE_ANON_KEY &&
    !config.SUPABASE_URL.includes("YOUR-PROJECT-REF") &&
    !config.SUPABASE_ANON_KEY.includes("YOUR-ANON")
  );
}

/* ---------------- 啟動 ---------------- */

async function boot() {
  if (!configReady()) { renderSetupNotice(); return; }
  if (!window.supabase?.createClient) {
    renderFatal("系統元件載入失敗，請確認網路後重新整理頁面。");
    return;
  }
  state.supabase = window.supabase.createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY, {
    auth: {
      // 登入一次後在這台裝置保持登入，不用每次輸入帳號密碼。
      // 只有主動登出、清除瀏覽器資料或使用無痕模式才需要重新登入。
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });

  const { data } = await state.supabase.auth.getSession();
  state.user = data?.session?.user || null;

  state.supabase.auth.onAuthStateChange((_event, session) => {
    const newUser = session?.user || null;
    const changed = (newUser?.id || null) !== (state.user?.id || null);
    state.user = newUser;
    if (changed) startApp();
  });

  startApp();
}

async function startApp() {
  if (!state.user) { renderLogin(); return; }
  renderLoading("正在載入毛孩資料…");
  try {
    await loadAll();
    if (!state.me) { renderNotAuthorized(); return; }
    render();
  } catch (error) {
    renderFatal(friendlyError(error, "載入資料失敗，請稍後重新整理再試。"));
  }
}

async function loadAll() {
  const sb = state.supabase;
  const [membersRes, ownersRes, petsRes, photosRes] = await Promise.all([
    sb.from("family_members").select("*"),
    sb.from("owners").select("*").is("deleted_at", null).order("name"),
    sb.from("pets").select("*").is("deleted_at", null).order("updated_at", { ascending: false }),
    sb.from("pet_photos").select("*").order("sort_order"),
  ]);
  for (const res of [membersRes, ownersRes, petsRes, photosRes]) {
    if (res.error) throw res.error;
  }
  state.members = new Map((membersRes.data || []).map((m) => [m.user_id, m]));
  state.me = state.members.get(state.user.id) || null;
  state.owners = ownersRes.data || [];
  state.pets = petsRes.data || [];
  state.photos = photosRes.data || [];
  await refreshPhotoUrls();
}

async function refreshPhotoUrls() {
  state.photoUrls = new Map();
  const paths = state.photos.map((p) => p.storage_path).filter(Boolean);
  if (!paths.length) return;
  const { data, error } = await state.supabase.storage
    .from("pet-photos")
    .createSignedUrls(paths, 60 * 60);
  if (error || !data) return;
  for (const item of data) {
    if (item.signedUrl && item.path) state.photoUrls.set(item.path, item.signedUrl);
  }
}

async function reloadAndRender(message) {
  try {
    await loadAll();
    render();
    if (message) toast(message);
  } catch (error) {
    toast(friendlyError(error));
  }
}

/* ---------------- 共用畫面 ---------------- */

function renderLoading(text = "載入中…") {
  appEl.innerHTML = `
    <main class="center-page"><div class="card narrow">
      <div class="brand-mark" aria-hidden="true">🐾</div>
      <div class="spinner" role="status" aria-label="載入中"></div>
      <p class="muted">${esc(text)}</p>
    </div></main>`;
}

function renderFatal(message) {
  appEl.innerHTML = `
    <main class="center-page"><div class="card narrow">
      <div class="brand-mark" aria-hidden="true">🐾</div>
      <h1>PIZZA的家</h1>
      <div class="alert alert-error">${esc(message)}</div>
      <button class="btn btn-primary btn-block" onclick="location.reload()">重新整理</button>
    </div></main>`;
}

function renderSetupNotice() {
  appEl.innerHTML = `
    <main class="center-page"><div class="card narrow">
      <div class="brand-mark" aria-hidden="true">🐾</div>
      <h1>PIZZA的家</h1>
      <p><strong>系統還沒完成設定</strong></p>
      <p class="muted">這是第一次使用前的設定畫面，不是故障。請照 README 的步驟完成後，重新整理頁面就會出現登入畫面。</p>
      <ol class="setup-steps">
        <li>到 Supabase 建立專案，在 SQL Editor 執行 <code>supabase/schema.sql</code></li>
        <li>在 Supabase 的 Authentication 建立家人帳號，並把家人加入 <code>family_members</code> 名單</li>
        <li>把 Project URL 和 anon / publishable key 填進 <code>config.js</code></li>
        <li>把檔案上傳到 GitHub 並開啟 GitHub Pages</li>
      </ol>
      <p class="small muted">詳細步驟都在專案的 README.md 裡。</p>
    </div></main>`;
}

function renderLogin(errorMessage = "") {
  appEl.innerHTML = `
    <main class="center-page"><div class="card narrow">
      <div class="brand-mark" aria-hidden="true">🐾</div>
      <h1>PIZZA的家</h1>
      <p class="muted">毛孩管理系統</p>
      ${errorMessage ? `<div class="alert alert-error">${esc(errorMessage)}</div>` : ""}
      <form id="login-form">
        <label class="field"><span>Email</span>
          <input type="email" name="email" autocomplete="username" required placeholder="you@example.com">
        </label>
        <label class="field"><span>密碼</span>
          <input type="password" name="password" autocomplete="current-password" required placeholder="請輸入密碼">
        </label>
        <button class="btn btn-primary btn-block" type="submit" id="login-btn">登入</button>
      </form>
      <p class="small muted">登入後這台裝置會保持登入狀態，不用每次輸入帳號密碼。<br>帳號由管理者建立，沒有開放自行註冊。忘記密碼請聯絡管理者到 Supabase 後台重設。</p>
    </div></main>`;

  document.getElementById("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const btn = document.getElementById("login-btn");
    btn.disabled = true;
    btn.textContent = "登入中…";
    const { error } = await state.supabase.auth.signInWithPassword({
      email: String(form.get("email") || "").trim(),
      password: String(form.get("password") || ""),
    });
    if (error) renderLogin(friendlyError(error, "登入失敗，請再試一次。"));
    // 成功時 onAuthStateChange 會接手載入資料
  });
}

function renderNotAuthorized() {
  appEl.innerHTML = `
    <main class="center-page"><div class="card narrow">
      <div class="brand-mark" aria-hidden="true">🐾</div>
      <h1>PIZZA的家</h1>
      <div class="alert">你已登入（${esc(state.user?.email || "")}），但這個帳號還沒有被加入家人名單，所以看不到毛孩資料。</div>
      <p class="muted">請管理者到 Supabase 把這個帳號加入 <code>family_members</code>，完成後重新整理頁面。</p>
      <button class="btn btn-ghost btn-block" id="logout-btn">登出</button>
    </div></main>`;
  document.getElementById("logout-btn").addEventListener("click", logout);
}

async function logout() {
  await state.supabase.auth.signOut();
  state.me = null;
  state.owners = []; state.pets = []; state.photos = [];
  state.view = { name: "dashboard" };
  renderLogin();
}

/* ---------------- 主畫面框架 ---------------- */

function go(view) {
  state.view = view;
  render();
  window.scrollTo({ top: 0 });
}

function navActive(name) {
  const current = state.view.name;
  if (name === "pets") return ["pets", "pet-detail", "pet-form"].includes(current);
  if (name === "owners") return ["owners", "owner-detail", "owner-form"].includes(current);
  return current === name;
}

function render() {
  const who = state.me?.display_name || state.user?.email || "";
  const roleLabel = state.me?.role === "admin" ? "管理者" : "家人";
  let body = "";
  switch (state.view.name) {
    case "pets": body = viewPets(); break;
    case "pet-detail": body = viewPetDetail(state.view.petId); break;
    case "pet-form": body = viewPetForm(state.view.petId || null, state.view.ownerId || null); break;
    case "owners": body = viewOwners(); break;
    case "owner-detail": body = viewOwnerDetail(state.view.ownerId); break;
    case "owner-form": body = viewOwnerForm(state.view.ownerId || null); break;
    default: body = viewDashboard();
  }

  appEl.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <span class="logo" aria-hidden="true">🐾</span>
        <span class="title">PIZZA的家</span>
        <span class="who">${esc(who)}<br>${esc(roleLabel)}</span>
        <button class="btn btn-ghost btn-sm" id="logout-btn">登出</button>
      </header>
      <nav class="bottom-nav" aria-label="主要功能">
        <button data-nav="dashboard" class="${navActive("dashboard") ? "active" : ""}">
          <span class="nav-icon">🏠</span>首頁</button>
        <button data-nav="pets" class="${navActive("pets") ? "active" : ""}">
          <span class="nav-icon">🐶</span>毛孩</button>
        <button data-nav="owners" class="${navActive("owners") ? "active" : ""}">
          <span class="nav-icon">👨‍👩‍👧</span>飼主</button>
      </nav>
      <main class="main">${body}</main>
    </div>`;

  document.getElementById("logout-btn").addEventListener("click", logout);
  appEl.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => go({ name: btn.dataset.nav }));
  });
  bindViewEvents();
}

/* ---------------- 首頁 ---------------- */

function petCardHtml(pet) {
  const owner = ownerById(pet.owner_id);
  const url = firstPhotoUrl(pet.id);
  const photo = url
    ? `<img src="${esc(url)}" alt="${esc(pet.name)} 的照片" loading="lazy">`
    : `<span aria-hidden="true">${SPECIES_ICON[pet.species] || "🐾"}</span>`;
  return `
    <button type="button" class="card pet-card" data-open-pet="${esc(pet.id)}">
      <span class="pet-photo">${photo}</span>
      <span class="pet-card-body" style="display:block">
        <span class="pet-name">${esc(pet.name)}</span>
        <span class="code-badge">${esc(pet.pet_code || "")}</span><br>
        <span class="muted">${esc(SPECIES_LABEL[pet.species] || "")}${pet.breed ? "｜" + esc(pet.breed) : ""}</span><br>
        <span class="muted">飼主：${esc(owner?.name || "（找不到飼主）")}</span>
        ${pet.important_notes ? `<br><span style="color:var(--red);font-weight:700">⚠ ${esc(pet.important_notes)}</span>` : ""}
      </span>
    </button>`;
}

function viewDashboard() {
  const dogs = state.pets.filter((p) => p.species === "dog").length;
  const cats = state.pets.filter((p) => p.species === "cat").length;
  const recent = [...state.pets]
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    .slice(0, 6);

  return `
    <h2>首頁</h2>
    <div class="stats">
      <div class="card stat"><div class="num">${state.pets.length}</div><div class="label">毛孩總數</div></div>
      <div class="card stat"><div class="num">${state.owners.length}</div><div class="label">飼主總數</div></div>
      <div class="card stat"><div class="num">${dogs}</div><div class="label">狗狗</div></div>
      <div class="card stat"><div class="num">${cats}</div><div class="label">貓咪</div></div>
    </div>
    <div class="toolbar">
      <button class="btn btn-primary" data-action="new-pet">＋ 新增毛孩</button>
      <button class="btn" data-action="new-owner">＋ 新增飼主</button>
      <span class="spacer"></span>
      <button class="btn btn-ghost" data-action="export-backup">匯出備份 CSV</button>
      <button class="btn btn-ghost" data-action="import-backup">還原備份 CSV</button>
    </div>
    <h3>最近更新的毛孩</h3>
    ${recent.length
      ? `<div class="grid">${recent.map(petCardHtml).join("")}</div>`
      : `<div class="card empty"><div class="big">🐾</div>
           <p>還沒有毛孩資料。<br>先新增一位飼主，再新增他的毛孩吧！</p></div>`}
    <p class="small muted" style="margin-top:18px">
      小提醒：建議每週按「匯出備份 CSV」存一份到自己的電腦或雲端硬碟，一個檔案同時包含飼主和毛孩資料，之後按「還原備份 CSV」就能還原。照片不在 CSV 裡，請另外備份原檔。
    </p>`;
}

/* ---------------- 毛孩列表 ---------------- */

function filteredPets() {
  const q = state.petSearch.trim().toLowerCase();
  if (!q) return state.pets;
  return state.pets.filter((pet) => {
    const owner = ownerById(pet.owner_id);
    const haystack = [
      pet.name, pet.pet_code, pet.breed,
      owner?.name, owner?.phone, owner?.owner_code,
    ].filter(Boolean).join(" ").toLowerCase();
    return haystack.includes(q);
  });
}

function viewPets() {
  const list = filteredPets();
  return `
    <h2>毛孩資料</h2>
    <div class="search-row">
      <input type="search" id="pet-search" placeholder="搜尋毛孩名字、編號、品種、飼主姓名或電話"
             value="${esc(state.petSearch)}" aria-label="搜尋毛孩">
      <button class="btn btn-primary" data-action="new-pet">＋ 新增毛孩</button>
    </div>
    <p class="muted small">共 ${list.length} 隻${state.petSearch ? "（搜尋結果）" : ""}。同名的毛孩請用編號和飼主區分。</p>
    ${list.length
      ? `<div class="grid">${list.map(petCardHtml).join("")}</div>`
      : `<div class="card empty"><div class="big">🔍</div><p>找不到符合的毛孩。</p></div>`}`;
}

/* ---------------- 飼主列表 ---------------- */

function filteredOwners() {
  const q = state.ownerSearch.trim().toLowerCase();
  if (!q) return state.owners;
  return state.owners.filter((owner) =>
    [owner.name, owner.phone, owner.owner_code, owner.line_name]
      .filter(Boolean).join(" ").toLowerCase().includes(q));
}

function ownerRowHtml(owner) {
  const petCount = state.pets.filter((p) => p.owner_id === owner.id).length;
  return `
    <button type="button" class="card list-row" data-open-owner="${esc(owner.id)}">
      <span class="grow">
        <span class="name">${esc(owner.name)}</span>
        <span class="code-badge">${esc(owner.owner_code || "")}</span><br>
        <span class="muted">📞 ${esc(owner.phone)}${owner.line_name ? "｜LINE：" + esc(owner.line_name) : ""}</span><br>
        <span class="muted small">${petCount} 隻毛孩</span>
      </span>
      <span aria-hidden="true">›</span>
    </button>`;
}

function viewOwners() {
  const list = filteredOwners();
  return `
    <h2>飼主資料</h2>
    <div class="search-row">
      <input type="search" id="owner-search" placeholder="搜尋飼主姓名、電話或編號"
             value="${esc(state.ownerSearch)}" aria-label="搜尋飼主">
      <button class="btn btn-primary" data-action="new-owner">＋ 新增飼主</button>
    </div>
    <p class="muted small">共 ${list.length} 位飼主</p>
    ${list.length
      ? `<div class="grid" style="grid-template-columns:1fr">${list.map(ownerRowHtml).join("")}</div>`
      : `<div class="card empty"><div class="big">👨‍👩‍👧</div><p>還沒有飼主資料，先新增第一位吧！</p></div>`}`;
}

/* ---------------- 毛孩詳細 ---------------- */

function detailItem(label, value) {
  if (value === null || value === undefined || value === "") return "";
  return `<div class="detail-item"><div class="k">${esc(label)}</div><div class="v">${esc(value)}</div></div>`;
}

function viewPetDetail(petId) {
  const pet = petById(petId);
  if (!pet) return `<div class="card empty"><p>找不到這隻毛孩，可能已被刪除。</p>
    <button class="btn" data-nav-link="pets">回毛孩列表</button></div>`;
  const owner = ownerById(pet.owner_id);
  const photos = photosOfPet(pet.id);
  const mapUrl = owner?.address
    ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(owner.address)
    : "";

  const photoHtml = photos.length
    ? `<div class="photo-grid">${photos.map((photo) => `
        <figure class="photo-item">
          <img src="${esc(state.photoUrls.get(photo.storage_path) || "")}" alt="${esc(pet.name)} 的照片" loading="lazy">
          <button type="button" class="photo-del" data-delete-photo="${esc(photo.id)}"
                  aria-label="刪除這張照片" title="刪除照片">✕</button>
          ${photo.caption ? `<figcaption>${esc(photo.caption)}</figcaption>` : ""}
        </figure>`).join("")}</div>`
    : `<p class="muted">還沒有照片，建議上傳 1～5 張，方便家人辨認。</p>`;

  return `
    <div class="toolbar">
      <button class="btn btn-ghost" data-nav-link="pets">← 毛孩列表</button>
      <span class="spacer"></span>
      <button class="btn" data-edit-pet="${esc(pet.id)}">編輯資料</button>
      <button class="btn btn-danger" data-delete-pet="${esc(pet.id)}">刪除</button>
    </div>

    ${pet.important_notes
      ? `<div class="alert alert-important"><strong>⚠ 重要注意事項：</strong>${esc(pet.important_notes)}</div>`
      : ""}

    <section class="card">
      <div class="detail-head">
        <div class="grow">
          <h2 style="margin-bottom:2px">${SPECIES_ICON[pet.species] || "🐾"} ${esc(pet.name)}
            <span class="code-badge">${esc(pet.pet_code || "")}</span></h2>
          <p class="muted" style="margin:0">
            ${esc(SPECIES_LABEL[pet.species] || "")}${pet.breed ? "｜" + esc(pet.breed) : ""}
            ｜${esc(SEX_LABEL[pet.sex] || "")}｜${esc(NEUTERED_LABEL[pet.neutered] || "")}
          </p>
          ${owner ? `
            <p style="margin:10px 0 0">
              飼主：<a href="#" data-open-owner-link="${esc(owner.id)}"><strong>${esc(owner.name)}</strong></a>
              <span class="code-badge">${esc(owner.owner_code || "")}</span><br>
              📞 <a href="tel:${esc(owner.phone.replace(/[^0-9+]/g, ""))}">${esc(owner.phone)}</a>
              ${owner.line_name ? `<br>LINE：${esc(owner.line_name)}` : ""}
              ${owner.address ? `<br>🏠 ${esc(owner.address)}
                <a href="${esc(mapUrl)}" target="_blank" rel="noopener">開啟地圖導航</a>` : ""}
              ${owner.emergency_contact ? `<br>緊急聯絡人：${esc(owner.emergency_contact)}` : ""}
            </p>` : `<p class="muted">找不到飼主資料。</p>`}
        </div>
      </div>

      <div class="detail-grid">
        ${detailItem("生日", pet.birthday ? formatDate(pet.birthday) : "")}
        ${detailItem("體重", pet.weight_kg ? pet.weight_kg + " 公斤" : "")}
        ${detailItem("個性", pet.personality)}
        ${detailItem("飲食習慣", pet.diet)}
        ${detailItem("健康注意事項", pet.health_notes)}
        ${detailItem("生活習慣", pet.habits)}
        ${detailItem("獸醫資訊", pet.vet_info)}
        ${detailItem("其他備註", pet.notes)}
      </div>

      <p class="small muted">
        建立：${esc(memberName(pet.created_by))} ${esc(formatDateTime(pet.created_at))}<br>
        最後更新：${esc(memberName(pet.updated_by))} ${esc(formatDateTime(pet.updated_at))}
      </p>
    </section>

    <section class="card" style="margin-top:16px">
      <h3>照片（${photos.length} / ${MAX_PHOTOS}）</h3>
      ${photoHtml}
      ${photos.length < MAX_PHOTOS ? `
        <form id="photo-form" style="margin-top:14px">
          <label class="field"><span>上傳照片 <span class="hint">（一次一張，手機可直接拍照；系統會自動縮小檔案）</span></span>
            <input type="file" id="photo-file" accept="image/*" required>
          </label>
          <label class="field"><span>照片說明 <span class="hint">（選填，例如：左耳有缺口）</span></span>
            <input type="text" id="photo-caption" maxlength="100" placeholder="選填">
          </label>
          <button class="btn btn-primary" type="submit" id="photo-btn">上傳照片</button>
        </form>` : `<p class="small muted">已達 5 張上限，如需換照片請先刪除舊的。</p>`}
    </section>`;
}

/* ---------------- 飼主詳細 ---------------- */

function viewOwnerDetail(ownerId) {
  const owner = ownerById(ownerId);
  if (!owner) return `<div class="card empty"><p>找不到這位飼主，可能已被刪除。</p>
    <button class="btn" data-nav-link="owners">回飼主列表</button></div>`;
  const pets = state.pets.filter((p) => p.owner_id === owner.id);
  const mapUrl = owner.address
    ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(owner.address)
    : "";

  return `
    <div class="toolbar">
      <button class="btn btn-ghost" data-nav-link="owners">← 飼主列表</button>
      <span class="spacer"></span>
      <button class="btn" data-edit-owner="${esc(owner.id)}">編輯資料</button>
      <button class="btn btn-danger" data-delete-owner="${esc(owner.id)}">刪除</button>
    </div>

    <section class="card">
      <h2 style="margin-bottom:2px">${esc(owner.name)}
        <span class="code-badge">${esc(owner.owner_code || "")}</span></h2>
      <div class="detail-grid">
        <div class="detail-item"><div class="k">電話</div>
          <div class="v"><a href="tel:${esc(owner.phone.replace(/[^0-9+]/g, ""))}">${esc(owner.phone)}</a></div></div>
        ${detailItem("LINE 名稱", owner.line_name)}
        ${owner.address ? `<div class="detail-item"><div class="k">地址</div>
          <div class="v">${esc(owner.address)} <a href="${esc(mapUrl)}" target="_blank" rel="noopener">開啟地圖導航</a></div></div>` : ""}
        ${detailItem("緊急聯絡人", owner.emergency_contact)}
        ${detailItem("備註", owner.notes)}
      </div>
      <p class="small muted">
        建立：${esc(memberName(owner.created_by))} ${esc(formatDateTime(owner.created_at))}<br>
        最後更新：${esc(memberName(owner.updated_by))} ${esc(formatDateTime(owner.updated_at))}
      </p>
    </section>

    <div class="toolbar" style="margin-top:18px">
      <h3 style="margin:0">他的毛孩（${pets.length}）</h3>
      <span class="spacer"></span>
      <button class="btn btn-primary btn-sm" data-new-pet-for-owner="${esc(owner.id)}">＋ 新增毛孩</button>
    </div>
    ${pets.length
      ? `<div class="grid">${pets.map(petCardHtml).join("")}</div>`
      : `<div class="card empty"><div class="big">🐾</div><p>這位飼主還沒有毛孩資料。</p></div>`}`;
}

/* ---------------- 表單 ---------------- */

function textField(name, label, value = "", options = {}) {
  const { type = "text", required = false, hint = "", placeholder = "", span2 = false } = options;
  return `
    <label class="field ${span2 ? "span-2" : ""}">
      <span>${esc(label)}${required ? " *" : ""}${hint ? ` <span class="hint">${esc(hint)}</span>` : ""}</span>
      <input type="${type}" name="${name}" value="${esc(value ?? "")}"
             ${required ? "required" : ""} placeholder="${esc(placeholder)}"
             ${type === "number" ? 'step="0.01" min="0"' : ""}>
    </label>`;
}

function textareaField(name, label, value = "", options = {}) {
  const { hint = "", placeholder = "" } = options;
  return `
    <label class="field span-2">
      <span>${esc(label)}${hint ? ` <span class="hint">${esc(hint)}</span>` : ""}</span>
      <textarea name="${name}" placeholder="${esc(placeholder)}">${esc(value ?? "")}</textarea>
    </label>`;
}

function selectField(name, label, value, choices) {
  return `
    <label class="field"><span>${esc(label)}</span>
      <select name="${name}">
        ${choices.map(([v, text]) =>
          `<option value="${esc(v)}" ${v === value ? "selected" : ""}>${esc(text)}</option>`).join("")}
      </select>
    </label>`;
}

function viewOwnerForm(ownerId) {
  const owner = ownerId ? ownerById(ownerId) : null;
  if (ownerId && !owner) return `<div class="card empty"><p>找不到這位飼主。</p></div>`;
  const o = owner || {};
  return `
    <h2>${owner ? "編輯飼主" : "新增飼主"}</h2>
    ${owner ? `<p class="muted">飼主編號 <span class="code-badge">${esc(owner.owner_code || "")}</span>（建立後不能更改）</p>` : ""}
    <form id="owner-form" class="card" data-owner-id="${esc(owner?.id || "")}">
      <div class="form-grid">
        ${textField("name", "飼主姓名", o.name, { required: true, placeholder: "例如：王小姐" })}
        ${textField("phone", "聯絡電話", o.phone, { required: true, type: "tel", placeholder: "例如：0912-345-678" })}
        ${textField("line_name", "LINE 名稱", o.line_name, { placeholder: "選填" })}
        ${textField("emergency_contact", "緊急聯絡人", o.emergency_contact, { placeholder: "選填，姓名＋電話" })}
        ${textField("address", "地址", o.address, { span2: true, placeholder: "選填，到府服務會用到" })}
        ${textareaField("notes", "備註", o.notes, { placeholder: "選填" })}
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-ghost" data-cancel-form>取消</button>
        <button type="submit" class="btn btn-primary" id="owner-save-btn">${owner ? "儲存修改" : "新增飼主"}</button>
      </div>
    </form>`;
}

function viewPetForm(petId, presetOwnerId) {
  const pet = petId ? petById(petId) : null;
  if (petId && !pet) return `<div class="card empty"><p>找不到這隻毛孩。</p></div>`;
  if (!state.owners.length) {
    return `<div class="card empty"><div class="big">👨‍👩‍👧</div>
      <p>要先建立飼主，才能新增毛孩喔。</p>
      <button class="btn btn-primary" data-action="new-owner">＋ 先新增飼主</button></div>`;
  }
  const p = pet || { species: "dog", sex: "unknown", neutered: "unknown", owner_id: presetOwnerId || state.owners[0].id };
  const ownerOptions = state.owners.map((o) => [o.id, `${o.name}（${o.owner_code || ""}）`]);

  return `
    <h2>${pet ? "編輯毛孩" : "新增毛孩"}</h2>
    ${pet
      ? `<p class="muted">毛孩編號 <span class="code-badge">${esc(pet.pet_code || "")}</span>（建立後不能更改，同名也沒關係）</p>`
      : `<p class="muted">儲存後系統會自動給編號：狗狗 DOG-、貓咪 CAT-、其他 PET- 開頭。</p>`}
    <form id="pet-form" class="card" data-pet-id="${esc(pet?.id || "")}">
      <div class="form-grid">
        ${textField("name", "毛孩名字", p.name, { required: true, placeholder: "例如：妹妹" })}
        ${selectField("owner_id", "所屬飼主", p.owner_id, ownerOptions)}
        ${selectField("species", "寵物類別", p.species, [["dog", "狗狗"], ["cat", "貓咪"], ["other", "其他"]])}
        ${textField("breed", "品種", p.breed, { placeholder: "例如：黃金獵犬、橘貓" })}
        ${selectField("sex", "性別", p.sex, [["male", "公"], ["female", "母"], ["unknown", "未知"]])}
        ${selectField("neutered", "絕育狀態", p.neutered, [["yes", "已絕育"], ["no", "未絕育"], ["unknown", "未知"]])}
        ${textField("birthday", "生日", p.birthday || "", { type: "date", hint: "（選填）" })}
        ${textField("weight_kg", "體重（公斤）", p.weight_kg ?? "", { type: "number", placeholder: "選填，例如：8.5" })}
        ${textareaField("important_notes", "⚠ 重要注意事項", p.important_notes,
          { hint: "（會顯示在毛孩頁面最上方）", placeholder: "例如：不能吃雞肉、怕打雷、外出容易暴衝" })}
        ${textareaField("personality", "個性", p.personality, { placeholder: "例如：活潑親人、怕生" })}
        ${textareaField("diet", "飲食習慣", p.diet, { placeholder: "飼料品牌、份量、餵食時間" })}
        ${textareaField("health_notes", "健康注意事項", p.health_notes, { placeholder: "過敏、用藥、特殊照護" })}
        ${textareaField("habits", "生活習慣", p.habits, { placeholder: "排泄、睡眠、活動習慣" })}
        ${textareaField("vet_info", "獸醫資訊", p.vet_info, { placeholder: "常去的動物醫院、電話" })}
        ${textareaField("notes", "其他備註", p.notes, { placeholder: "選填" })}
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-ghost" data-cancel-form>取消</button>
        <button type="submit" class="btn btn-primary" id="pet-save-btn">${pet ? "儲存修改" : "新增毛孩"}</button>
      </div>
      ${pet ? "" : `<p class="small muted">新增完成後，可以在毛孩頁面上傳 1～5 張照片。</p>`}
    </form>`;
}

/* ---------------- 事件綁定 ---------------- */

function bindViewEvents() {
  appEl.querySelectorAll("[data-open-pet]").forEach((el) =>
    el.addEventListener("click", () => go({ name: "pet-detail", petId: el.dataset.openPet })));
  appEl.querySelectorAll("[data-open-owner]").forEach((el) =>
    el.addEventListener("click", () => go({ name: "owner-detail", ownerId: el.dataset.openOwner })));
  appEl.querySelectorAll("[data-open-owner-link]").forEach((el) =>
    el.addEventListener("click", (event) => {
      event.preventDefault();
      go({ name: "owner-detail", ownerId: el.dataset.openOwnerLink });
    }));
  appEl.querySelectorAll("[data-nav-link]").forEach((el) =>
    el.addEventListener("click", () => go({ name: el.dataset.navLink })));
  appEl.querySelectorAll("[data-edit-pet]").forEach((el) =>
    el.addEventListener("click", () => go({ name: "pet-form", petId: el.dataset.editPet })));
  appEl.querySelectorAll("[data-edit-owner]").forEach((el) =>
    el.addEventListener("click", () => go({ name: "owner-form", ownerId: el.dataset.editOwner })));
  appEl.querySelectorAll("[data-new-pet-for-owner]").forEach((el) =>
    el.addEventListener("click", () => go({ name: "pet-form", ownerId: el.dataset.newPetForOwner })));
  appEl.querySelectorAll("[data-delete-pet]").forEach((el) =>
    el.addEventListener("click", () => deletePet(el.dataset.deletePet)));
  appEl.querySelectorAll("[data-delete-owner]").forEach((el) =>
    el.addEventListener("click", () => deleteOwner(el.dataset.deleteOwner)));
  appEl.querySelectorAll("[data-delete-photo]").forEach((el) =>
    el.addEventListener("click", () => deletePhoto(el.dataset.deletePhoto)));
  appEl.querySelectorAll("[data-cancel-form]").forEach((el) =>
    el.addEventListener("click", () => {
      const v = state.view;
      if (v.name === "pet-form" && v.petId) go({ name: "pet-detail", petId: v.petId });
      else if (v.name === "pet-form" && v.ownerId) go({ name: "owner-detail", ownerId: v.ownerId });
      else if (v.name === "owner-form" && v.ownerId) go({ name: "owner-detail", ownerId: v.ownerId });
      else go({ name: v.name === "pet-form" ? "pets" : "owners" });
    }));

  appEl.querySelectorAll("[data-action]").forEach((el) => {
    el.addEventListener("click", () => {
      const action = el.dataset.action;
      if (action === "new-pet") go({ name: "pet-form" });
      if (action === "new-owner") go({ name: "owner-form" });
      if (action === "export-backup") exportBackupCsv();
      if (action === "import-backup") pickCsvFile(importBackupCsv);
    });
  });

  // 注音／拼音等輸入法組字中不能重畫畫面，否則組字會被打斷、
  // 注音符號會直接留在搜尋框裡。等選字完成（compositionend）才更新列表。
  const bindSearch = (id, key) => {
    const input = document.getElementById(id);
    if (!input) return;
    let composing = false;
    const apply = () => {
      state[key] = input.value;
      const pos = input.selectionStart;
      render();
      const again = document.getElementById(id);
      if (again) { again.focus(); again.setSelectionRange(pos, pos); }
    };
    input.addEventListener("compositionstart", () => { composing = true; });
    input.addEventListener("compositionend", () => { composing = false; apply(); });
    input.addEventListener("input", (event) => {
      if (composing || event.isComposing) return;
      apply();
    });
  };
  bindSearch("pet-search", "petSearch");
  bindSearch("owner-search", "ownerSearch");

  const ownerForm = document.getElementById("owner-form");
  if (ownerForm) ownerForm.addEventListener("submit", saveOwner);
  const petForm = document.getElementById("pet-form");
  if (petForm) petForm.addEventListener("submit", savePet);
  const photoForm = document.getElementById("photo-form");
  if (photoForm) photoForm.addEventListener("submit", uploadPhoto);
}

/* ---------------- 新增 / 修改 / 刪除 ---------------- */

function formValues(form) {
  const data = {};
  for (const [key, value] of new FormData(form).entries()) {
    data[key] = typeof value === "string" ? value.trim() : value;
  }
  return data;
}

async function saveOwner(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const ownerId = form.dataset.ownerId || null;
  const values = formValues(form);
  if (!values.name || !values.phone) { toast("飼主姓名和電話都要填喔。"); return; }
  const btn = document.getElementById("owner-save-btn");
  btn.disabled = true; btn.textContent = "儲存中…";
  try {
    if (ownerId) {
      const { error } = await state.supabase.from("owners")
        .update({ ...values, updated_by: state.user.id }).eq("id", ownerId);
      if (error) throw error;
      await loadAll();
      go({ name: "owner-detail", ownerId });
      toast("飼主資料已更新。");
    } else {
      const { data, error } = await state.supabase.from("owners")
        .insert({ ...values, created_by: state.user.id, updated_by: state.user.id })
        .select().single();
      if (error) throw error;
      await loadAll();
      go({ name: "owner-detail", ownerId: data.id });
      toast(`飼主已新增，編號 ${data.owner_code || ""}。`);
    }
  } catch (error) {
    btn.disabled = false; btn.textContent = ownerId ? "儲存修改" : "新增飼主";
    toast(friendlyError(error, "儲存失敗，請稍後再試。"));
  }
}

async function savePet(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const petId = form.dataset.petId || null;
  const values = formValues(form);
  if (!values.name || !values.owner_id) { toast("毛孩名字和飼主都要選喔。"); return; }
  values.birthday = values.birthday || null;
  values.weight_kg = values.weight_kg === "" ? null : Number(values.weight_kg);
  if (values.weight_kg !== null && !(values.weight_kg > 0)) {
    toast("體重請填大於 0 的數字，或留空。"); return;
  }
  const btn = document.getElementById("pet-save-btn");
  btn.disabled = true; btn.textContent = "儲存中…";
  try {
    if (petId) {
      const { error } = await state.supabase.from("pets")
        .update({ ...values, updated_by: state.user.id }).eq("id", petId);
      if (error) throw error;
      await loadAll();
      go({ name: "pet-detail", petId });
      toast("毛孩資料已更新。");
    } else {
      const { data, error } = await state.supabase.from("pets")
        .insert({ ...values, created_by: state.user.id, updated_by: state.user.id })
        .select().single();
      if (error) throw error;
      await loadAll();
      go({ name: "pet-detail", petId: data.id });
      toast(`毛孩已新增，編號 ${data.pet_code || ""}。可以上傳照片了！`);
    }
  } catch (error) {
    btn.disabled = false; btn.textContent = petId ? "儲存修改" : "新增毛孩";
    toast(friendlyError(error, "儲存失敗，請稍後再試。"));
  }
}

async function deletePet(petId) {
  const pet = petById(petId);
  if (!pet) return;
  if (!confirm(`確定要刪除「${pet.name}」（${pet.pet_code || ""}）嗎？\n刪除後一般畫面就看不到了。`)) return;
  const { error } = await state.supabase.from("pets")
    .update({ deleted_at: new Date().toISOString(), updated_by: state.user.id })
    .eq("id", petId);
  if (error) { toast(friendlyError(error, "刪除失敗，請稍後再試。")); return; }
  await loadAll();
  go({ name: "pets" });
  toast("毛孩資料已刪除。");
}

async function deleteOwner(ownerId) {
  const owner = ownerById(ownerId);
  if (!owner) return;
  const petCount = state.pets.filter((p) => p.owner_id === ownerId).length;
  const warning = petCount
    ? `\n注意：這位飼主還有 ${petCount} 隻毛孩資料，刪除飼主後毛孩會找不到飼主，建議先處理毛孩資料。`
    : "";
  if (!confirm(`確定要刪除飼主「${owner.name}」（${owner.owner_code || ""}）嗎？${warning}`)) return;
  const { error } = await state.supabase.from("owners")
    .update({ deleted_at: new Date().toISOString(), updated_by: state.user.id })
    .eq("id", ownerId);
  if (error) { toast(friendlyError(error, "刪除失敗，請稍後再試。")); return; }
  await loadAll();
  go({ name: "owners" });
  toast("飼主資料已刪除。");
}

/* ---------------- 照片 ---------------- */

// 上傳前先縮小圖片，節省空間、上傳也比較快
async function compressImage(file) {
  if (!file.type.startsWith("image/")) throw new Error("請選擇圖片檔案。");
  if (file.size > 15 * 1024 * 1024) throw new Error("照片太大了（超過 15MB），請換一張小一點的。");
  try {
    const bitmap = await createImageBitmap(file);
    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 1.5 * 1024 * 1024) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    return blob || file;
  } catch {
    return file; // 瀏覽器不支援縮圖時，直接上傳原檔
  }
}

async function uploadPhoto(event) {
  event.preventDefault();
  const petId = state.view.petId;
  const pet = petById(petId);
  const fileInput = document.getElementById("photo-file");
  const caption = document.getElementById("photo-caption").value.trim();
  const file = fileInput.files?.[0];
  if (!pet || !file) { toast("請先選擇一張照片。"); return; }
  if (photosOfPet(petId).length >= MAX_PHOTOS) {
    toast("每隻毛孩最多只能有 5 張照片。"); return;
  }
  const btn = document.getElementById("photo-btn");
  btn.disabled = true; btn.textContent = "上傳中…";
  let storagePath = "";
  try {
    const blob = await compressImage(file);
    const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
    storagePath = `${petId}/${crypto.randomUUID()}.${ext}`;
    const { error: uploadError } = await state.supabase.storage
      .from("pet-photos")
      .upload(storagePath, blob, { contentType: blob.type || "image/jpeg" });
    if (uploadError) throw uploadError;

    const { error: insertError } = await state.supabase.from("pet_photos").insert({
      pet_id: petId,
      storage_path: storagePath,
      caption,
      sort_order: photosOfPet(petId).length,
      created_by: state.user.id,
    });
    if (insertError) {
      await state.supabase.storage.from("pet-photos").remove([storagePath]);
      throw insertError;
    }
    await reloadAndRender("照片已上傳。");
  } catch (error) {
    btn.disabled = false; btn.textContent = "上傳照片";
    toast(friendlyError(error, error.message || "照片上傳失敗，請稍後再試。"));
  }
}

async function deletePhoto(photoId) {
  const photo = state.photos.find((p) => p.id === photoId);
  if (!photo) return;
  if (!confirm("確定要刪除這張照片嗎？")) return;
  try {
    const { error } = await state.supabase.from("pet_photos").delete().eq("id", photoId);
    if (error) throw error;
    await state.supabase.storage.from("pet-photos").remove([photo.storage_path]);
    await reloadAndRender("照片已刪除。");
  } catch (error) {
    toast(friendlyError(error, "刪除照片失敗，請稍後再試。"));
  }
}

/* ---------------- CSV 匯出（備份用） ---------------- */

function downloadCsv(filename, rows) {
  const escapeCell = (value) => {
    const text = String(value ?? "");
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const csv = "\uFEFF" + rows.map((row) => row.map(escapeCell).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function todayStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

function ownerCsvRows() {
  return [
    ["飼主編號", "姓名", "電話", "LINE名稱", "地址", "緊急聯絡人", "備註", "建立時間", "最後更新", "最後更新者"],
    ...state.owners.map((o) => [
      o.owner_code, o.name, o.phone, o.line_name, o.address, o.emergency_contact,
      o.notes, formatDateTime(o.created_at), formatDateTime(o.updated_at), memberName(o.updated_by),
    ]),
  ];
}

function petCsvRows() {
  return [
    ["毛孩編號", "名字", "類別", "品種", "性別", "生日", "體重公斤", "絕育",
     "飼主編號", "飼主姓名", "飼主電話", "重要注意事項", "個性", "飲食習慣",
     "健康注意事項", "生活習慣", "獸醫資訊", "其他備註", "照片數量", "建立時間", "最後更新", "最後更新者"],
    ...state.pets.map((p) => {
      const owner = ownerById(p.owner_id);
      return [
        p.pet_code, p.name, SPECIES_LABEL[p.species] || p.species, p.breed,
        SEX_LABEL[p.sex] || p.sex, p.birthday || "", p.weight_kg ?? "",
        NEUTERED_LABEL[p.neutered] || p.neutered,
        owner?.owner_code || "", owner?.name || "", owner?.phone || "",
        p.important_notes, p.personality, p.diet, p.health_notes, p.habits,
        p.vet_info, p.notes, photosOfPet(p.id).length,
        formatDateTime(p.created_at), formatDateTime(p.updated_at), memberName(p.updated_by),
      ];
    }),
  ];
}

// 一個備份檔案同時包含飼主和毛孩兩段資料，Excel 可以直接打開看，
// 「還原備份 CSV」會自動先還原飼主、再還原毛孩。
function exportBackupCsv() {
  if (!state.owners.length && !state.pets.length) { toast("還沒有資料可以匯出。"); return; }
  downloadCsv(`pizza-backup-${todayStamp()}.csv`, [
    ["【飼主資料】"],
    ...ownerCsvRows(),
    [],
    ["【毛孩資料】"],
    ...petCsvRows(),
  ]);
  toast("備份 CSV 已下載，一個檔案包含飼主和毛孩資料，請存到自己的電腦或雲端硬碟。");
}

/* ---------------- CSV 匯入（還原備份） ----------------
   一個備份檔案含飼主、毛孩兩段，還原時自動先飼主後毛孩。
   編號會保留原來的（OWN-/DOG-/CAT-/PET-），已存在的編號會跳過不重複匯入。
   照片不在 CSV 裡，還原後需要重新上傳。 */

function pickCsvFile(handler) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".csv,text/csv";
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await handler(text);
    } catch (error) {
      toast(friendlyError(error, "匯入失敗，請確認 CSV 檔案是否正確。"));
    }
  });
  input.click();
}

function parseCsvRows(text) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], cell = "", inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

function recordsFromRows(rows) {
  if (!rows.length) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1)
    .filter((r) => r.some((c) => c.trim() !== ""))
    .map((r) => {
      const obj = {};
      headers.forEach((h, idx) => { obj[h] = (r[idx] ?? "").trim(); });
      return obj;
    });
}

function parseCsv(text) {
  return recordsFromRows(parseCsvRows(text));
}

async function syncCodeSequences() {
  // 匯入保留舊編號後，把流水號推到最大編號之後，避免之後新增撞號。
  const { error } = await state.supabase.rpc("sync_code_sequences");
  return !error;
}

async function importOwnersCsv(records) {
  const existing = new Set(state.owners.map((o) => o.owner_code));
  let added = 0, skipped = 0;
  for (const r of records) {
    if (!r["姓名"] || !r["電話"]) { skipped++; continue; }
    if (r["飼主編號"] && existing.has(r["飼主編號"])) { skipped++; continue; }
    const { error } = await state.supabase.from("owners").insert({
      owner_code: r["飼主編號"] || null,
      name: r["姓名"], phone: r["電話"],
      line_name: r["LINE名稱"] || "", address: r["地址"] || "",
      emergency_contact: r["緊急聯絡人"] || "", notes: r["備註"] || "",
      created_by: state.user.id, updated_by: state.user.id,
    });
    if (error) { skipped++; continue; }
    added++;
    if (r["飼主編號"]) existing.add(r["飼主編號"]);
  }
  return { added, skipped };
}

async function importPetsCsv(records) {
  const speciesOf = { "狗狗": "dog", "貓咪": "cat", "其他": "other", dog: "dog", cat: "cat", other: "other" };
  const sexOf = { "公": "male", "母": "female", "未知": "unknown", male: "male", female: "female", unknown: "unknown" };
  const neuteredOf = { "已絕育": "yes", "未絕育": "no", "未知": "unknown", yes: "yes", no: "no", unknown: "unknown" };
  const ownerByCode = new Map(state.owners.map((o) => [o.owner_code, o]));
  const existing = new Set(state.pets.map((p) => p.pet_code));
  let added = 0, skipped = 0, noOwner = 0;
  for (const r of records) {
    if (!r["名字"]) { skipped++; continue; }
    if (r["毛孩編號"] && existing.has(r["毛孩編號"])) { skipped++; continue; }
    const owner = ownerByCode.get(r["飼主編號"]);
    if (!owner) { noOwner++; continue; }
    const weight = r["體重公斤"] ? Number(r["體重公斤"]) : null;
    const { error } = await state.supabase.from("pets").insert({
      pet_code: r["毛孩編號"] || null,
      owner_id: owner.id,
      name: r["名字"],
      species: speciesOf[r["類別"]] || "other",
      breed: r["品種"] || "",
      sex: sexOf[r["性別"]] || "unknown",
      birthday: r["生日"] || null,
      weight_kg: Number.isFinite(weight) && weight > 0 ? weight : null,
      neutered: neuteredOf[r["絕育"]] || "unknown",
      important_notes: r["重要注意事項"] || "",
      personality: r["個性"] || "", diet: r["飲食習慣"] || "",
      health_notes: r["健康注意事項"] || "", habits: r["生活習慣"] || "",
      vet_info: r["獸醫資訊"] || "", notes: r["其他備註"] || "",
      created_by: state.user.id, updated_by: state.user.id,
    });
    if (error) { skipped++; continue; }
    added++;
    if (r["毛孩編號"]) existing.add(r["毛孩編號"]);
  }
  return { added, skipped, noOwner };
}

async function importBackupCsv(text) {
  const rows = parseCsvRows(text);
  const ownerMarker = rows.findIndex((r) => (r[0] || "").trim() === "【飼主資料】");
  const petMarker = rows.findIndex((r) => (r[0] || "").trim() === "【毛孩資料】");
  let ownerRecords = [], petRecords = [];
  if (ownerMarker >= 0 || petMarker >= 0) {
    if (ownerMarker >= 0) {
      const end = petMarker > ownerMarker ? petMarker : rows.length;
      ownerRecords = recordsFromRows(rows.slice(ownerMarker + 1, end));
    }
    if (petMarker >= 0) petRecords = recordsFromRows(rows.slice(petMarker + 1));
  } else {
    // 相容舊版分開匯出的檔案
    const records = recordsFromRows(rows);
    if (records.length && "名字" in records[0]) petRecords = records;
    else if (records.length && "姓名" in records[0]) ownerRecords = records;
    else { toast("這個檔案看起來不是備份 CSV，請選 pizza-backup 開頭的檔案。"); return; }
  }
  const ownerResult = ownerRecords.length ? await importOwnersCsv(ownerRecords) : { added: 0, skipped: 0 };
  if (ownerResult.added) await loadAll();
  const petResult = petRecords.length ? await importPetsCsv(petRecords) : { added: 0, skipped: 0, noOwner: 0 };
  await syncCodeSequences();
  const ownerNote = petResult.noOwner ? `，${petResult.noOwner} 隻找不到飼主` : "";
  await reloadAndRender(
    `還原完成：飼主新增 ${ownerResult.added} 位（跳過 ${ownerResult.skipped} 位），` +
    `毛孩新增 ${petResult.added} 隻（跳過 ${petResult.skipped} 隻${ownerNote}）。照片需重新上傳。`);
}

/* ---------------- 開始 ---------------- */

boot();
