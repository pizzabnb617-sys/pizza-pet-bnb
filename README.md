# PIZZA的家毛孩管理系統（第一階段）

家人共用的飼主與毛孩資料管理網頁。電腦、手機打開同一個網址，登入後看同一份資料，可以新增、修改、搜尋毛孩資料與照片。

- 網頁程式放在 **GitHub Pages**（只放畫面程式，不放客戶資料）
- 飼主、毛孩、照片、登入帳號放在 **Supabase**（有權限保護）
- 只有被加入家人名單的帳號才能看到資料

> ⚠️ 安全原則：GitHub 上**絕對不要**放客戶資料、任何密碼、或 Supabase 的 `service_role` key。

---

## 第一次設定（照順序做，大約 20～30 分鐘）

### 步驟 1：建立 Supabase 專案

1. 到 <https://supabase.com> 用自己的 Email 註冊並登入。
2. 點 **New project** 建立新專案，名稱可填 `pizza-pet-management`。
3. 設定一組 **Database password**（資料庫密碼），請自己記好，不要貼到任何聊天或 GitHub。
4. Region（地區）選離台灣近的，例如 Singapore 或 Tokyo。
5. 等專案建立完成（約 1～2 分鐘）。

### 步驟 2：建立資料表

1. 在 Supabase 左側選單點 **SQL Editor**。
2. 點 **New query**。
3. 打開本專案的 `supabase/schema.sql`，把**整份內容**複製貼上。
4. 按 **Run** 執行。看到 Success 就完成了（這份 SQL 可以重複執行，不會刪資料）。

這一步會建立：飼主、毛孩、照片、家人名單資料表，自動編號（`OWN-00001`、`DOG-00001`、`CAT-00001`、`PET-00001`），每隻毛孩最多 5 張照片的限制，以及只有家人能存取的權限規則和照片儲存空間。

### 步驟 3：建立家人登入帳號

1. 在 Supabase 左側選單點 **Authentication** → **Users**。
2. 點 **Add user** → **Create new user**。
3. 輸入家人的 Email 和密碼（每個人一組自己的帳號，不要共用密碼）。
4. 勾選 **Auto Confirm User**（這樣不用再收確認信）。
5. 重複以上步驟，把 2～3 位家人都建好，包含你自己。

> 系統畫面沒有開放自行註冊，帳號只能由管理者在這裡建立，這是故意的，比較安全。

### 步驟 4：把家人加入名單（重要，沒做這步登入後看不到資料）

1. 回到 **SQL Editor** → **New query**。
2. 把下面這段複製貼上，把 Email 和名字換成家人的，管理者（你）的 role 填 `admin`，其他家人填 `member`：

```sql
insert into public.family_members (user_id, email, display_name, role)
select id, email, 'Amandee', 'admin'
from auth.users
where email = '你的Email@example.com'
on conflict (user_id) do update
  set display_name = excluded.display_name, role = excluded.role;

insert into public.family_members (user_id, email, display_name, role)
select id, email, '家人名字', 'member'
from auth.users
where email = '家人的Email@example.com'
on conflict (user_id) do update
  set display_name = excluded.display_name, role = excluded.role;
```

3. 每位家人一段，改好後按 **Run**。

### 步驟 5：把 Supabase 金鑰填進 config.js

1. 在 Supabase 左側選單點 **Settings**（齒輪）→ **API**（或 **API Keys**）。
2. 複製 **Project URL**（長得像 `https://xxxxxxxx.supabase.co`）。
3. 複製 **anon** 或 **publishable** key（不同版本名稱不同，選其中一個）。
4. 打開本專案的 `config.js`，把兩個值貼上，取代範例文字：

```js
window.PIZZA_PET_CONFIG = {
  SUPABASE_URL: "https://xxxxxxxx.supabase.co",
  SUPABASE_ANON_KEY: "貼上 anon / publishable key",
};
```

說明：anon / publishable key 本來就是設計給前端網頁用的公開金鑰，放在 GitHub 上沒關係；真正保護資料的是資料庫權限規則（只有家人名單能讀寫）。
**絕對不要**把 `service_role` key 貼進來，它等於萬能鑰匙。

### 步驟 6：上傳到 GitHub 並開啟網頁

1. 到 <https://github.com> 登入你的帳號。
2. 右上角 **＋** → **New repository**。
3. Repository name 填 `pizza-pet-management`，選 **Public**，按 **Create repository**。
   （免費帳號的 GitHub Pages 需要 Public；公開的只有程式碼，毛孩資料不在裡面。）
4. 在新倉庫頁面點 **uploading an existing file**（或 **Add file → Upload files**）。
5. 把本專案的**所有檔案和資料夾**拖進去上傳，包含 `index.html`、`styles.css`、`app.js`、`config.js`、`manifest.webmanifest`、`icon.svg`、`README.md` 和 `supabase` 資料夾。
   - 注意：`index.html` 要在最外層，不要多包一層資料夾。
6. 按 **Commit changes** 完成上傳。
7. 點倉庫上方的 **Settings** → 左側 **Pages**。
8. 在 **Build and deployment** 的 Source 選 **Deploy from a branch**，Branch 選 `main`、資料夾選 `/ (root)`，按 **Save**。
9. 等 1～2 分鐘，重新整理 Pages 設定頁，就會出現你的網址，格式是：

   `https://<你的GitHub帳號>.github.io/pizza-pet-management/`

### 步驟 7：設定 Supabase 允許這個網址登入

1. 回到 Supabase → **Authentication** → **URL Configuration**。
2. **Site URL** 填你的 GitHub Pages 網址（上一步的網址）。
3. **Redirect URLs** 也把同一個網址加進去。
4. 按 **Save**。

完成後，用電腦和手機打開網址，輸入步驟 3 建立的 Email 和密碼登入，就可以開始新增飼主和毛孩了。手機瀏覽器可以「加入主畫面」，之後就像 App 一樣點開使用。

---

## 日常使用

- **新增飼主**：首頁或飼主頁按「＋ 新增飼主」，姓名和電話必填，系統自動給編號。
- **新增毛孩**：先有飼主，再按「＋ 新增毛孩」。同名沒關係，系統用編號區分（狗狗 `DOG-`、貓咪 `CAT-`、其他 `PET-`），編號建立後不能更改。
- **重要注意事項**會顯示在毛孩頁面最上方（例如不能吃雞肉、怕打雷）。
- **照片**：在毛孩頁面上傳，每隻最多 5 張，手機可直接拍照，系統會自動縮小檔案。
- **搜尋**：毛孩頁可搜尋名字、編號、品種、飼主姓名或電話。
- **刪除**：刪除是「軟刪除」，一般畫面看不到，但資料還在資料庫裡，必要時管理者可以從 Supabase 後台救回。
- **忘記密碼**：管理者到 Supabase → Authentication → Users，點該使用者重設密碼。

## 備份（很重要，請養成習慣）

資料自己掌握的原則：不要只靠單一平台。

1. **每週匯出 CSV**：在系統首頁按「匯出毛孩 CSV」和「匯出飼主 CSV」，存到自己的電腦或 Google Drive。CSV 用 Excel 打開中文正常。
2. **照片備份**：照片存在 Supabase 的 `pet-photos` 儲存空間。管理者可到 Supabase → **Storage** → `pet-photos` 逐一下載，或在毛孩頁面長按照片另存。建議每週或每月備份一次到自己的硬碟。
3. **資料庫備份**：Supabase 付費方案（Pro）有每日自動備份；免費方案**沒有**自動備份，所以免費期間更要勤匯出 CSV。
4. **免費方案會暫停**：Supabase 免費專案如果一週完全沒人使用會自動暫停，需要管理者登入 Supabase 後台按恢復。家人每天有在用通常不會發生；如果之後成為正式營運工具，建議升級 Pro（約每月 25 美元）避免暫停並取得自動備份。

## 安全提醒

- GitHub 上只放程式，**不放**客戶資料、密碼、`service_role` key。
- 每位家人用自己的帳號密碼，不要共用。
- 有家人不再一起工作時，管理者要到 Supabase 把他的帳號從 `family_members` 移除（或直接刪除 Auth 使用者）。
- 帳號（GitHub、Supabase）都用你自己的 Email 註冊，管理權在你手上，未來換工具也能把資料帶走。

## 目前功能（第一階段）

- 家人各自登入（2～3 人）
- 飼主管理、毛孩管理（自動永久編號）
- 毛孩照片 1～5 張（私人儲存空間，登入才看得到）
- 搜尋、重要注意事項置頂、電話一鍵撥號、地圖導航
- CSV 匯出備份
- 記錄建立者 / 最後更新者與時間

尚未包含（後續階段）：住宿、到府服務、預約行事曆、收費統計。

## 檔案說明

| 檔案 | 用途 |
|---|---|
| `index.html` | 網頁入口 |
| `styles.css` | 畫面樣式（手機 / 電腦自動適應） |
| `app.js` | 系統功能程式 |
| `config.js` | Supabase 連線設定（填你的 Project URL 和 anon key） |
| `manifest.webmanifest` / `icon.svg` | 加入手機主畫面用 |
| `supabase/schema.sql` | 資料庫結構，第一次設定時在 Supabase 執行 |
