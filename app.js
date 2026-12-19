/**
 * ============================================================================
 * 雙軌隨興日記 PWA — 純前端核心邏輯 (Vanilla JS)
 * ----------------------------------------------------------------------------
 * - 零編譯依賴，完整對接 GAS Web App API (doGet / doPost)
 * - 嚴禁寫死任何 GAS URL 與 Gemini API Key，全數儲存於瀏覽器 localStorage
 * - POST 統一使用 Content-Type: text/plain;charset=utf-8 避開 CORS 預檢
 * - Stale-While-Revalidate 本地秒開快取 + 背景無縫同步
 * ============================================================================
 */

'use strict';

const STORAGE_KEYS = {
  GAS_URL: 'dtd_gas_url',
  GEMINI_KEY: 'dtd_gemini_key',
  GEMINI_MODEL: 'dtd_gemini_model',
  THEME: 'dtd_theme',
  CACHE_DATA: 'dtd_cache_data_v1',
  DEMO_MODE: 'dtd_demo_mode',
  DEMO_DB: 'dtd_demo_db_v1',
  MOMENT_ORDER: 'dtd_moment_order',
};

const PRESET_GEMINI_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
];

const MOOD_META = {
  '5': { emoji: '😄', label: '開心' },
  '4': { emoji: '🙂', label: '愉快' },
  '3': { emoji: '😐', label: '平靜' },
  '2': { emoji: '😫', label: '疲憊' },
  '1': { emoji: '😤', label: '煩躁' },
};

const DECLUTTER_CATEGORIES = {
  '衣物': { emoji: '👕', tintClass: 'cat-tint-clothes' },
  '書籍': { emoji: '📚', tintClass: 'cat-tint-books' },
  '3C': { emoji: '💻', tintClass: 'cat-tint-tech' },
  '紀念品': { emoji: '🎁', tintClass: 'cat-tint-souvenir' },
  '生活雜物': { emoji: '🧺', tintClass: 'cat-tint-living' },
  '其他': { emoji: '📦', tintClass: 'cat-tint-other' },
};

const DECLUTTER_DISPOSALS = {
  '丟棄': { tagClass: '', badgeClass: 'badge-neutral' },
  '捐贈': { tagClass: 'is-donate', badgeClass: 'badge-dream' },
  '送人': { tagClass: 'is-gift', badgeClass: 'badge-caramel' },
  '二手賣出': { tagClass: 'is-sold', badgeClass: 'badge-sage' },
};

const state = {
  activeTab: 'today',
  selectedDate: formatDateToday(),
  isEditingSummary: false,
  editMood: '',
  isDeepExpanded: false,
  momentOrder: localStorage.getItem(STORAGE_KEYS.MOMENT_ORDER) || 'desc', // 'desc' | 'asc'
  quickIsDream: false,
  quickTimeDirty: false,
  quickPhoto: null, // { dataUrl, approxKB }
  editMomentPhoto: { currentUrl: '', newBase64: '', removePhoto: false },

  // 月曆與搜尋狀態
  calendarYear: new Date().getFullYear(),
  calendarMonth: new Date().getMonth() + 1, // 1..12
  searchQuery: '',
  searchFilter: 'all', // 'all' | 'dream' | 'highlights'
  searchTag: '',

  // 斷捨離相簿狀態
  declutterQuery: '',
  declutterCategory: 'all',
  declutterDisposal: 'all',
  declutterYm: 'all', // 'all' | 'year:YYYY' | 'YYYY-MM'
  activeDeclutterDetailId: '',
  declutterFormPhoto: { currentUrl: '', newBase64: '', removePhoto: false },

  // AI 回顧狀態
  reviewPeriodType: 'weekly', // 'weekly' | 'monthly' | 'custom'
  reviewMonth: formatDateToday().slice(0, 7),
  reviewStartDate: shiftDateYMD(formatDateToday(), -6),
  reviewEndDate: formatDateToday(),
  reviewHistoryFilter: 'all',
  reviewDraft: null, // { periodType, periodLabel, dateRange, summaryContent }
  expandedReviews: {},

  // 資料模型
  data: {
    dailySummaries: [],
    moments: [],
    aiReviews: [],
    declutters: [],
    syncedAt: '',
  },
  isSyncing: false,
  speechRec: null,
  isListening: false,
};

// ============================ 初始化與設定讀取 ============================

function captureGasUrlFromQuery() {
  try {
    const url = new URL(window.location.href);
    const gasParam = url.searchParams.get('gas');
    if (gasParam && gasParam.trim()) {
      localStorage.setItem(STORAGE_KEYS.GAS_URL, gasParam.trim());
      localStorage.removeItem(STORAGE_KEYS.DEMO_MODE);
      url.searchParams.delete('gas');
      const cleanUrl = url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : '') + url.hash;
      window.history.replaceState(null, '', cleanUrl);
    }
  } catch (_) { /* ignore */ }
}

function getGasUrl() {
  return (localStorage.getItem(STORAGE_KEYS.GAS_URL) || '').trim();
}

function isDemoMode() {
  return !getGasUrl() && localStorage.getItem(STORAGE_KEYS.DEMO_MODE) === '1';
}

function getGeminiKey() {
  return (localStorage.getItem(STORAGE_KEYS.GEMINI_KEY) || '').trim();
}

function getGeminiModel() {
  return (localStorage.getItem(STORAGE_KEYS.GEMINI_MODEL) || 'gemini-3.8-flash').trim() || 'gemini-3.8-flash';
}

function getTheme() {
  const t = localStorage.getItem(STORAGE_KEYS.THEME) || 'paper';
  return t === 'night' ? 'night' : 'paper';
}

function applyTheme(themeName) {
  const theme = themeName === 'night' ? 'night' : 'paper';
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(STORAGE_KEYS.THEME, theme);

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', theme === 'night' ? '#121316' : '#faf6f0');
  }

  const btn = document.getElementById('btn-theme-toggle');
  if (btn) {
    btn.textContent = theme === 'night' ? '🌙 夜間' : '☀️ 紙感';
    btn.title = theme === 'night' ? '目前：夜間極簡風（點擊切回紙感日間）' : '目前：日間溫潤紙感（點擊切換夜間模式）';
  }
}

// ============================ 展示假資料引擎 ============================

function createInitialDemoDB() {
  const today = formatDateToday();
  const d1 = shiftDateYMD(today, -1);
  const d2 = shiftDateYMD(today, -3);
  const d5 = shiftDateYMD(today, -5);

  return {
    dailySummaries: [
      {
        date: today,
        mood: '4',
        highlights: '早上準時醒來喝到溫熱燕麥拿鐵，跟 #小安 聊完後心情踏實許多。',
        events: '完成季度整理與下午的散步思考',
        tomorrowTop1: '把下週要討論的簡報大綱列完前 3 點',
        dream: '[07:12] 夢到在舊書店二樓找到一本空白的牛皮紙手帳，窗外正在下小雨，空氣很安靜。',
        stressors: '',
        ideasQuotes: '「寫日記不是為了交作業，而是幫自己留下一盞夜燈。」',
        improvements: '',
        updatedAt: `${today} 21:30:00`,
      },
      {
        date: d1,
        mood: '3',
        highlights: '傍晚天空出現橘粉色的晚霞，順手拍了一張照片。',
        events: '開了兩場長會議，晚上回家煮了番茄豆腐湯。',
        tomorrowTop1: '早上不急著看訊息，先伸展 10 分鐘',
        dream: '',
        stressors: '下午連續會議讓專注力有點分散',
        ideasQuotes: '',
        improvements: '明天會議之間要強迫自己離開螢幕喝水。',
        updatedAt: `${d1} 22:40:00`,
      },
      {
        date: d2,
        mood: '5',
        highlights: '跟 #阿明 在巷口新開的咖啡店聊了兩小時，笑得很開心。',
        events: '讀完一本薄薄的散文集，精神充飽電。',
        tomorrowTop1: '',
        dream: '[06:50] 夢見搭著一班只停靠海邊小站的慢速火車。',
        stressors: '',
        ideasQuotes: '留白也是一種前進的節奏。',
        improvements: '',
        updatedAt: `${d2} 23:05:00`,
      },
    ],
    moments: [
      {
        entryId: 'M-DEMO-001',
        date: today,
        time: '07:12',
        content: '夢到在舊書店二樓找到一本空白的牛皮紙手帳，窗外正在下小雨，空氣很安靜。 #夢境 #手帳',
        tags: '夢境, 手帳',
        isDream: true,
        createdAt: `${today} 07:12:00`,
        updatedAt: `${today} 07:12:00`,
      },
      {
        entryId: 'M-DEMO-002',
        date: today,
        time: '12:35',
        content: '中午和 #小安 一起吃烏龍麵，聊到年底想安排一趟不趕行程的小旅行。 #旅行 #小安',
        tags: '旅行, 小安',
        isDream: false,
        createdAt: `${today} 12:35:00`,
        updatedAt: `${today} 12:35:00`,
      },
      {
        entryId: 'M-DEMO-003',
        date: today,
        time: '16:48',
        content: '突然意識到，把複雜的事拆成「只做前五分鐘」就不太會拖延了。 #靈感 #自我觀察',
        tags: '靈感, 自我觀察',
        isDream: false,
        createdAt: `${today} 16:48:00`,
        updatedAt: `${today} 16:48:00`,
      },
      {
        entryId: 'M-DEMO-004',
        date: d1,
        time: '18:20',
        content: '下班路上的夕陽太美，停在天橋上看了一分鐘。 #日常',
        tags: '日常',
        isDream: false,
        createdAt: `${d1} 18:20:00`,
        updatedAt: `${d1} 18:20:00`,
      },
      {
        entryId: 'M-DEMO-005',
        date: d2,
        time: '06:50',
        content: '夢見搭著一班只停靠海邊小站的慢速火車。 #夢境 #海邊',
        tags: '夢境, 海邊',
        isDream: true,
        createdAt: `${d2} 06:50:00`,
        updatedAt: `${d2} 06:50:00`,
      },
      {
        entryId: 'M-DEMO-006',
        date: d2,
        time: '15:10',
        content: '和 #阿明 喝手沖淺焙耶加雪菲，聊了很多工作以外的電影與音樂。 #咖啡 #阿明',
        tags: '咖啡, 阿明',
        isDream: false,
        createdAt: `${d2} 15:10:00`,
        updatedAt: `${d2} 15:10:00`,
      },
    ],
    aiReviews: [
      {
        reviewId: 'R-DEMO-001',
        periodType: 'weekly',
        periodLabel: getIsoWeekLabel(today),
        dateRange: `${d5} ~ ${today}`,
        summaryContent:
          '### 1. 這段期間的生活主旋律與關鍵事件摘要\n' +
          '這幾天你的生活節奏在「專注工作」與「有意識的留白」之間擺盪。從日常碎片可見，你很珍惜與朋友（#小安、#阿明）面對面吃飯喝咖啡的真實交流，也持續透過散步、閱讀和下班後看晚霞替自己換氣。\n\n' +
          '### 2. 情緒起伏與能量觀察\n' +
          '- **充電來源**：好喝的咖啡、不趕時間的聊天、完成任務後的小小踏實感。\n' +
          '- **耗能來源**：連續且密集的會議容易讓午後專注力下滑，需要有意識地離開螢幕喘息。\n\n' +
          '### 3. 夢境與潛意識關鍵字觀察\n' +
          '近幾日的夢境出現了「舊書店、空白手帳、雨天、海邊慢速火車」，共同指向一種**渴望安靜、不被催促的內在空間**，代表你的潛意識正在提醒自己保留慢下來的餘裕。\n\n' +
          '### 4. 給下一週的一個溫柔行動建議\n' +
          '試著在行事曆上為自己預留一段「沒有任何目標的 20 分鐘」，泡杯熱飲或散步，只觀察當下的呼吸與光線。',
        createdAt: `${today} 21:45:00`,
      },
    ],
    declutters: [
      {
        itemId: 'D-DEMO-001',
        date: today,
        itemName: '穿了四年的米白色帆布托特包',
        category: '生活雜物',
        disposal: '捐贈',
        recoveredAmount: 0,
        thought: '陪我通勤和旅行好久，雖然背帶起毛球了但洗得很乾淨，捐給社區二手市集希望繼續被好好使用。',
        photoUrl: '',
        photoFileId: '',
        createdAt: `${today} 19:20:00`,
        updatedAt: `${today} 19:20:00`,
      },
      {
        itemId: 'D-DEMO-002',
        date: d1,
        itemName: '少用的藍牙降噪耳機',
        category: '3C',
        disposal: '二手賣出',
        recoveredAmount: 1850,
        thought: '換了輕便耳機後就一直放在抽屜，轉手給更需要它的大學生，也幫書桌騰出了空間。',
        photoUrl: '',
        photoFileId: '',
        createdAt: `${d1} 20:10:00`,
        updatedAt: `${d1} 20:10:00`,
      },
      {
        itemId: 'D-DEMO-003',
        date: d2,
        itemName: '讀完不再重翻的舊小說 3 本',
        category: '書籍',
        disposal: '送人',
        recoveredAmount: 0,
        thought: '書架終於可以呼吸了，送給剛好喜歡這位作家的同事，讓好故事繼續流動。',
        photoUrl: '',
        photoFileId: '',
        createdAt: `${d2} 17:40:00`,
        updatedAt: `${d2} 17:40:00`,
      },
    ],
    syncedAt: `${today} 21:45:00`,
  };
}

function safeLocalStorageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    if (err && (err.name === 'QuotaExceededError' || err.code === 22)) {
      throw new Error('本地瀏覽器儲存空間已滿，請先綁定 Google 試算表將照片存至 Google Drive');
    }
    throw err;
  }
}

function getDemoDB() {
  const raw = localStorage.getItem(STORAGE_KEYS.DEMO_DB);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.dailySummaries) && Array.isArray(parsed.moments)) {
        if (!Array.isArray(parsed.aiReviews)) parsed.aiReviews = [];
        if (!Array.isArray(parsed.declutters)) parsed.declutters = [];
        return parsed;
      }
    } catch (_) { /* ignore */ }
  }
  const fresh = createInitialDemoDB();
  safeLocalStorageSet(STORAGE_KEYS.DEMO_DB, JSON.stringify(fresh));
  return fresh;
}

function saveDemoDB(db) {
  db.syncedAt = formatDateTimeNow();
  safeLocalStorageSet(STORAGE_KEYS.DEMO_DB, JSON.stringify(db));
}

function handleDemoPost(payload) {
  const db = getDemoDB();
  const action = String(payload.action || '').trim();
  const nowStr = formatDateTimeNow();

  if (action === 'saveDailySummary') {
    const dateStr = normalizeDateStr(payload.date) || formatDateToday();
    const idx = db.dailySummaries.findIndex((s) => normalizeDateStr(s.date) === dateStr);
    const fields = ['mood', 'highlights', 'events', 'tomorrowTop1', 'dream', 'stressors', 'ideasQuotes', 'improvements'];
    if (idx !== -1) {
      const next = { ...db.dailySummaries[idx], date: dateStr, updatedAt: nowStr };
      fields.forEach((f) => {
        if (payload[f] !== undefined) next[f] = payload[f] ?? '';
      });
      db.dailySummaries[idx] = next;
    } else {
      const rec = { date: dateStr, updatedAt: nowStr };
      fields.forEach((f) => {
        rec[f] = payload[f] !== undefined && payload[f] !== null ? payload[f] : '';
      });
      db.dailySummaries.unshift(rec);
    }
  } else if (action === 'deleteDailySummary') {
    const dateStr = normalizeDateStr(payload.date);
    db.dailySummaries = db.dailySummaries.filter((s) => normalizeDateStr(s.date) !== dateStr);
  } else if (action === 'saveMoment') {
    const entryId = String(payload.entryId || '').trim();
    const existingIdx = entryId ? db.moments.findIndex((m) => m.entryId === entryId) : -1;
    const existing = existingIdx !== -1 ? db.moments[existingIdx] : null;
    const hasNewPhoto = Boolean(payload.photoBase64);
    const removePhoto = Boolean(payload.removePhoto);
    const existingPhotoUrl = existing && !removePhoto ? String(existing.photoUrl || '') : '';
    const content = String(payload.content || '').trim();
    if (!content && !hasNewPhoto && !existingPhotoUrl) throw new Error('動態內容不可為空');
    const dateStr = normalizeDateStr(payload.date) || formatDateToday();
    const timeStr = normalizeTimeStr(payload.time) || formatTimeNow();
    const tagsStr = payload.tags !== undefined ? normalizeTags(payload.tags) : extractHashtags(content);
    const isDream = Boolean(payload.isDream);
    const nextPhotoUrl = hasNewPhoto ? payload.photoBase64 : (removePhoto ? '' : existingPhotoUrl);
    const nextPhotoFileId = hasNewPhoto ? `DEMO-IMG-${Date.now()}` : (removePhoto ? '' : (existing ? (existing.photoFileId || '') : ''));

    if (existing) {
      db.moments[existingIdx] = {
        ...existing,
        date: dateStr,
        time: timeStr,
        content,
        tags: tagsStr,
        isDream,
        photoUrl: nextPhotoUrl,
        photoFileId: nextPhotoFileId,
        updatedAt: nowStr,
      };
    } else {
      db.moments.unshift({
        entryId: `M-DEMO-${Date.now().toString().slice(-6)}`,
        date: dateStr,
        time: timeStr,
        content,
        tags: tagsStr,
        isDream,
        photoUrl: nextPhotoUrl,
        photoFileId: nextPhotoFileId,
        createdAt: nowStr,
        updatedAt: nowStr,
      });
    }

    if (isDream && payload.syncDreamToSummary && content) {
      const dreamLine = `[${timeStr}] ${content}`;
      const sumIdx = db.dailySummaries.findIndex((s) => normalizeDateStr(s.date) === dateStr);
      if (sumIdx !== -1) {
        const prev = String(db.dailySummaries[sumIdx].dream || '').trim();
        const lines = prev ? prev.split(/\r?\n/).map((l) => l.trim()) : [];
        if (!lines.includes(dreamLine)) {
          db.dailySummaries[sumIdx].dream = prev ? `${prev}\n${dreamLine}` : dreamLine;
          db.dailySummaries[sumIdx].updatedAt = nowStr;
        }
      } else {
        db.dailySummaries.unshift({
          date: dateStr,
          mood: '',
          highlights: '',
          events: '',
          tomorrowTop1: '',
          dream: dreamLine,
          stressors: '',
          ideasQuotes: '',
          improvements: '',
          updatedAt: nowStr,
        });
      }
    }
  } else if (action === 'deleteMoment') {
    const entryId = String(payload.entryId || '').trim();
    db.moments = db.moments.filter((m) => m.entryId !== entryId);
  } else if (action === 'saveAiReview') {
    db.aiReviews.unshift({
      reviewId: `R-DEMO-${Date.now().toString().slice(-6)}`,
      periodType: payload.periodType || 'weekly',
      periodLabel: payload.periodLabel || '',
      dateRange: payload.dateRange || '',
      summaryContent: payload.summaryContent || '',
      createdAt: nowStr,
    });
  } else if (action === 'deleteAiReview') {
    const reviewId = String(payload.reviewId || '').trim();
    db.aiReviews = db.aiReviews.filter((r) => r.reviewId !== reviewId);
  } else if (action === 'saveDeclutter') {
    if (!Array.isArray(db.declutters)) db.declutters = [];
    const itemName = String(payload.itemName || '').trim();
    if (!itemName) throw new Error('物品名稱不可為空');
    const dateStr = normalizeDateStr(payload.date) || formatDateToday();
    const category = String(payload.category || '其他').trim() || '其他';
    const disposal = String(payload.disposal || '丟棄').trim() || '丟棄';
    const recoveredAmount = disposal === '二手賣出' ? Math.max(0, Number(payload.recoveredAmount) || 0) : 0;
    const thought = String(payload.thought || '').trim();
    const itemId = String(payload.itemId || '').trim();
    const existingIdx = itemId ? db.declutters.findIndex((d) => d.itemId === itemId) : -1;
    const existing = existingIdx !== -1 ? db.declutters[existingIdx] : null;
    const hasNewPhoto = Boolean(payload.photoBase64);
    const removePhoto = Boolean(payload.removePhoto);
    const nextPhotoUrl = hasNewPhoto ? payload.photoBase64 : (removePhoto ? '' : (existing ? (existing.photoUrl || '') : ''));
    const nextPhotoFileId = hasNewPhoto ? `DEMO-DIMG-${Date.now()}` : (removePhoto ? '' : (existing ? (existing.photoFileId || '') : ''));

    if (existing) {
      db.declutters[existingIdx] = {
        ...existing,
        date: dateStr,
        itemName,
        category,
        disposal,
        recoveredAmount,
        thought,
        photoUrl: nextPhotoUrl,
        photoFileId: nextPhotoFileId,
        updatedAt: nowStr,
      };
    } else {
      db.declutters.unshift({
        itemId: `D-DEMO-${Date.now().toString().slice(-6)}`,
        date: dateStr,
        itemName,
        category,
        disposal,
        recoveredAmount,
        thought,
        photoUrl: nextPhotoUrl,
        photoFileId: nextPhotoFileId,
        createdAt: nowStr,
        updatedAt: nowStr,
      });
    }
  } else if (action === 'deleteDeclutter') {
    const itemId = String(payload.itemId || '').trim();
    db.declutters = (db.declutters || []).filter((d) => d.itemId !== itemId);
  }

  saveDemoDB(db);
  return { ok: true, mode: 'demo', syncedAt: db.syncedAt };
}

// ============================ GAS API 與 SWR 同步層 ============================

async function apiGetAllData() {
  const url = getGasUrl();
  if (!url) throw new Error('尚未設定 GAS Web App URL');
  const sep = url.includes('?') ? '&' : '?';
  const res = await fetch(`${url}${sep}action=getAllData&_t=${Date.now()}`, {
    method: 'GET',
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || '讀取試算表失敗');
  return json;
}

/**
 * 所有發送至 GAS doPost 的請求一律使用 Content-Type: text/plain;charset=utf-8 避開 CORS 預檢
 */
async function apiPost(payload) {
  const url = getGasUrl();
  if (!url) {
    if (isDemoMode()) return handleDemoPost(payload);
    return handleLocalOfflinePost(payload);
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || '寫入試算表失敗');
  return json;
}

/**
 * 尚未綁定 GAS 網址（也未開展示模式）時，仍可直接在本地暫存與匯出 JSON
 */
function handleLocalOfflinePost(payload) {
  const cached = loadCachedDataObj() || { dailySummaries: [], moments: [], aiReviews: [], declutters: [], syncedAt: '' };
  if (!Array.isArray(cached.declutters)) cached.declutters = [];
  const action = String(payload.action || '').trim();
  const nowStr = formatDateTimeNow();

  if (action === 'saveDailySummary') {
    const dateStr = normalizeDateStr(payload.date) || formatDateToday();
    const idx = cached.dailySummaries.findIndex((s) => normalizeDateStr(s.date) === dateStr);
    const fields = ['mood', 'highlights', 'events', 'tomorrowTop1', 'dream', 'stressors', 'ideasQuotes', 'improvements'];
    if (idx !== -1) {
      const next = { ...cached.dailySummaries[idx], date: dateStr, updatedAt: nowStr };
      fields.forEach((f) => { if (payload[f] !== undefined) next[f] = payload[f] ?? ''; });
      cached.dailySummaries[idx] = next;
    } else {
      const rec = { date: dateStr, updatedAt: nowStr };
      fields.forEach((f) => { rec[f] = payload[f] !== undefined && payload[f] !== null ? payload[f] : ''; });
      cached.dailySummaries.unshift(rec);
    }
  } else if (action === 'deleteDailySummary') {
    const dateStr = normalizeDateStr(payload.date);
    cached.dailySummaries = cached.dailySummaries.filter((s) => normalizeDateStr(s.date) !== dateStr);
  } else if (action === 'saveMoment') {
    const entryId = String(payload.entryId || '').trim();
    const existingIdx = entryId ? cached.moments.findIndex((m) => m.entryId === entryId) : -1;
    const existing = existingIdx !== -1 ? cached.moments[existingIdx] : null;
    const hasNewPhoto = Boolean(payload.photoBase64);
    const removePhoto = Boolean(payload.removePhoto);
    const existingPhotoUrl = existing && !removePhoto ? String(existing.photoUrl || '') : '';
    const content = String(payload.content || '').trim();
    if (!content && !hasNewPhoto && !existingPhotoUrl) throw new Error('動態內容不可為空');
    const dateStr = normalizeDateStr(payload.date) || formatDateToday();
    const timeStr = normalizeTimeStr(payload.time) || formatTimeNow();
    const tagsStr = payload.tags !== undefined ? normalizeTags(payload.tags) : extractHashtags(content);
    const isDream = Boolean(payload.isDream);
    const nextPhotoUrl = hasNewPhoto ? payload.photoBase64 : (removePhoto ? '' : existingPhotoUrl);
    const nextPhotoFileId = hasNewPhoto ? `LOCAL-IMG-${Date.now()}` : (removePhoto ? '' : (existing ? (existing.photoFileId || '') : ''));

    if (existing) {
      cached.moments[existingIdx] = {
        ...existing,
        date: dateStr,
        time: timeStr,
        content,
        tags: tagsStr,
        isDream,
        photoUrl: nextPhotoUrl,
        photoFileId: nextPhotoFileId,
        updatedAt: nowStr,
      };
    } else {
      cached.moments.unshift({
        entryId: `M-LOCAL-${Date.now().toString().slice(-6)}`,
        date: dateStr,
        time: timeStr,
        content,
        tags: tagsStr,
        isDream,
        photoUrl: nextPhotoUrl,
        photoFileId: nextPhotoFileId,
        createdAt: nowStr,
        updatedAt: nowStr,
      });
    }
    if (isDream && payload.syncDreamToSummary && content) {
      const dreamLine = `[${timeStr}] ${content}`;
      const sumIdx = cached.dailySummaries.findIndex((s) => normalizeDateStr(s.date) === dateStr);
      if (sumIdx !== -1) {
        const prev = String(cached.dailySummaries[sumIdx].dream || '').trim();
        const lines = prev ? prev.split(/\r?\n/).map((l) => l.trim()) : [];
        if (!lines.includes(dreamLine)) {
          cached.dailySummaries[sumIdx].dream = prev ? `${prev}\n${dreamLine}` : dreamLine;
          cached.dailySummaries[sumIdx].updatedAt = nowStr;
        }
      } else {
        cached.dailySummaries.unshift({
          date: dateStr, mood: '', highlights: '', events: '', tomorrowTop1: '',
          dream: dreamLine, stressors: '', ideasQuotes: '', improvements: '', updatedAt: nowStr,
        });
      }
    }
  } else if (action === 'deleteMoment') {
    cached.moments = cached.moments.filter((m) => m.entryId !== String(payload.entryId || '').trim());
  } else if (action === 'saveAiReview') {
    cached.aiReviews.unshift({
      reviewId: `R-LOCAL-${Date.now().toString().slice(-6)}`,
      periodType: payload.periodType || 'weekly',
      periodLabel: payload.periodLabel || '',
      dateRange: payload.dateRange || '',
      summaryContent: payload.summaryContent || '',
      createdAt: nowStr,
    });
  } else if (action === 'deleteAiReview') {
    cached.aiReviews = cached.aiReviews.filter((r) => r.reviewId !== String(payload.reviewId || '').trim());
  } else if (action === 'saveDeclutter') {
    const itemName = String(payload.itemName || '').trim();
    if (!itemName) throw new Error('物品名稱不可為空');
    const dateStr = normalizeDateStr(payload.date) || formatDateToday();
    const category = String(payload.category || '其他').trim() || '其他';
    const disposal = String(payload.disposal || '丟棄').trim() || '丟棄';
    const recoveredAmount = disposal === '二手賣出' ? Math.max(0, Number(payload.recoveredAmount) || 0) : 0;
    const thought = String(payload.thought || '').trim();
    const itemId = String(payload.itemId || '').trim();
    const existingIdx = itemId ? cached.declutters.findIndex((d) => d.itemId === itemId) : -1;
    const existing = existingIdx !== -1 ? cached.declutters[existingIdx] : null;
    const hasNewPhoto = Boolean(payload.photoBase64);
    const removePhoto = Boolean(payload.removePhoto);
    const nextPhotoUrl = hasNewPhoto ? payload.photoBase64 : (removePhoto ? '' : (existing ? (existing.photoUrl || '') : ''));
    const nextPhotoFileId = hasNewPhoto ? `LOCAL-DIMG-${Date.now()}` : (removePhoto ? '' : (existing ? (existing.photoFileId || '') : ''));

    if (existing) {
      cached.declutters[existingIdx] = {
        ...existing,
        date: dateStr,
        itemName,
        category,
        disposal,
        recoveredAmount,
        thought,
        photoUrl: nextPhotoUrl,
        photoFileId: nextPhotoFileId,
        updatedAt: nowStr,
      };
    } else {
      cached.declutters.unshift({
        itemId: `D-LOCAL-${Date.now().toString().slice(-6)}`,
        date: dateStr,
        itemName,
        category,
        disposal,
        recoveredAmount,
        thought,
        photoUrl: nextPhotoUrl,
        photoFileId: nextPhotoFileId,
        createdAt: nowStr,
        updatedAt: nowStr,
      });
    }
  } else if (action === 'deleteDeclutter') {
    cached.declutters = cached.declutters.filter((d) => d.itemId !== String(payload.itemId || '').trim());
  }

  cached.syncedAt = `本地暫存 ${nowStr.slice(11, 16)}`;
  safeLocalStorageSet(STORAGE_KEYS.CACHE_DATA, JSON.stringify(cached));
  state.data = cached;
  return { ok: true, mode: 'local', syncedAt: cached.syncedAt };
}

function loadCachedDataObj() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.CACHE_DATA);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.dailySummaries) && Array.isArray(parsed.moments)) {
      return {
        dailySummaries: parsed.dailySummaries || [],
        moments: parsed.moments || [],
        aiReviews: parsed.aiReviews || [],
        declutters: parsed.declutters || [],
        syncedAt: parsed.syncedAt || '',
      };
    }
  } catch (_) { /* ignore */ }
  return null;
}

async function loadAllDataSWR(forceNetwork = true) {
  const url = getGasUrl();

  if (!url) {
    if (isDemoMode()) {
      const db = getDemoDB();
      state.data = {
        dailySummaries: db.dailySummaries || [],
        moments: db.moments || [],
        aiReviews: db.aiReviews || [],
        declutters: db.declutters || [],
        syncedAt: db.syncedAt || '展示模式',
      };
    } else {
      const localObj = loadCachedDataObj();
      state.data = localObj || { dailySummaries: [], moments: [], aiReviews: [], declutters: [], syncedAt: '' };
    }
    updateHeaderConnectionMeta();
    renderAllViews();
    return;
  }

  // 1. 先從 localStorage 秒開渲染上次快取
  const cached = loadCachedDataObj();
  if (cached) {
    state.data = cached;
    updateHeaderConnectionMeta(true);
    renderAllViews();
  }

  if (!forceNetwork || state.isSyncing) return;

  // 2. 背景呼叫 GET ?action=getAllData 無縫重繪
  state.isSyncing = true;
  const syncBtn = document.getElementById('btn-sync-now');
  if (syncBtn) syncBtn.classList.add('is-spinning');

  try {
    const res = await apiGetAllData();
    const freshData = {
      dailySummaries: res.dailySummaries || [],
      moments: res.moments || [],
      aiReviews: res.aiReviews || [],
      declutters: res.declutters || [],
      syncedAt: res.syncedAt || formatDateTimeNow(),
    };
    state.data = freshData;
    safeLocalStorageSet(STORAGE_KEYS.CACHE_DATA, JSON.stringify(freshData));
    updateHeaderConnectionMeta(false);
    renderAllViews();
  } catch (err) {
    updateHeaderConnectionMeta(Boolean(cached), err.message);
    if (!cached) {
      showToast(`同步失敗：${err.message}`, 'err');
    }
  } finally {
    state.isSyncing = false;
    if (syncBtn) syncBtn.classList.remove('is-spinning');
  }
}

function updateHeaderConnectionMeta(isCachedOnly = false, errMsg = '') {
  const badge = document.getElementById('mode-badge');
  const statusEl = document.getElementById('sync-status-text');
  const guideCard = document.getElementById('setup-guide-card');
  const url = getGasUrl();

  if (url) {
    badge.textContent = '已連線';
    badge.className = 'mode-badge mode-live';
    guideCard.classList.add('hidden');
    if (errMsg) {
      statusEl.textContent = isCachedOnly ? `離線快取 (${state.data.syncedAt || '--'})` : `同步失敗：${errMsg}`;
    } else if (isCachedOnly && state.data.syncedAt) {
      statusEl.textContent = `快取 ${state.data.syncedAt}（同步中...）`;
    } else {
      statusEl.textContent = state.data.syncedAt ? `已同步 ${state.data.syncedAt}` : '已連線試算表';
    }
  } else if (isDemoMode()) {
    badge.textContent = '展示模式';
    badge.className = 'mode-badge mode-demo';
    guideCard.classList.add('hidden');
    statusEl.textContent = '展示假資料預覽中（可隨時至設定綁定試算表）';
  } else {
    badge.textContent = '本地暫存';
    badge.className = 'mode-badge mode-setup';
    guideCard.classList.remove('hidden');
    statusEl.textContent = '尚未設定 GAS 網址（資料暫存於此瀏覽器）';
  }
}

// ============================ 資料查詢輔助 ============================

function getSummaryByDate(dateStr) {
  const target = normalizeDateStr(dateStr);
  return (state.data.dailySummaries || []).find((s) => normalizeDateStr(s.date) === target) || null;
}

function getMomentsByDate(dateStr, order = state.momentOrder) {
  const target = normalizeDateStr(dateStr);
  const list = (state.data.moments || []).filter((m) => normalizeDateStr(m.date) === target);
  return list.slice().sort((a, b) => {
    const ta = normalizeTimeStr(a.time) || '00:00';
    const tb = normalizeTimeStr(b.time) || '00:00';
    if (ta !== tb) return order === 'asc' ? (ta > tb ? 1 : -1) : (tb > ta ? 1 : -1);
    const ca = String(a.createdAt || '');
    const cb = String(b.createdAt || '');
    return order === 'asc' ? (ca > cb ? 1 : -1) : (cb > ca ? 1 : -1);
  });
}

function getDecluttersByDate(dateStr) {
  const target = normalizeDateStr(dateStr);
  return (state.data.declutters || [])
    .filter((d) => normalizeDateStr(d.date) === target)
    .slice()
    .sort((a, b) => {
      const ca = String(a.createdAt || '');
      const cb = String(b.createdAt || '');
      return cb > ca ? 1 : (cb < ca ? -1 : 0);
    });
}

function getDeclutterCatMeta(category) {
  const key = String(category || '其他').trim() || '其他';
  return DECLUTTER_CATEGORIES[key] || DECLUTTER_CATEGORIES['其他'];
}

function getDeclutterDisposalMeta(disposal) {
  const key = String(disposal || '丟棄').trim() || '丟棄';
  return DECLUTTER_DISPOSALS[key] || DECLUTTER_DISPOSALS['丟棄'];
}

function getAllCollectedTags() {
  const counts = {};
  (state.data.moments || []).forEach((m) => {
    splitTagList(m.tags).forEach((tag) => {
      counts[tag] = (counts[tag] || 0) + 1;
    });
    extractHashtagArray(m.content).forEach((tag) => {
      if (!splitTagList(m.tags).includes(tag)) {
        counts[tag] = (counts[tag] || 0) + 1;
      }
    });
  });
  (state.data.dailySummaries || []).forEach((s) => {
    const combined = `${s.highlights || ''} ${s.events || ''} ${s.dream || ''} ${s.ideasQuotes || ''}`;
    extractHashtagArray(combined).forEach((tag) => {
      counts[tag] = (counts[tag] || 0) + 1;
    });
  });

  return Object.keys(counts)
    .map((tag) => ({ tag, count: counts[tag] }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hant'));
}

// ============================ 畫面渲染：總調度 ============================

function renderAllViews() {
  renderTodayView();
  renderCalendarAndSearchView();
  renderDeclutterView();
  renderAiReviewView();
  renderSettingsView();
}

function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('.tab-view').forEach((el) => {
    el.classList.toggle('active', el.id === `view-${tabName}`);
  });
  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  const showQuick = tabName === 'today';
  document.getElementById('quick-capture-bar').classList.toggle('hidden', !showQuick);
  document.body.classList.toggle('has-quick-bar', showQuick);

  if (tabName === 'today') renderTodayView();
  else if (tabName === 'calendar') renderCalendarAndSearchView();
  else if (tabName === 'declutter') renderDeclutterView();
  else if (tabName === 'review') renderAiReviewView();
  else if (tabName === 'settings') renderSettingsView();
}

// ============================ 分頁一：今日日記 ============================

function renderTodayView() {
  const dateStr = state.selectedDate;
  const todayStr = formatDateToday();

  document.getElementById('date-display-text').textContent = dateStr.replace(/-/g, '/');
  document.getElementById('date-weekday-text').textContent = getWeekdayLabel(dateStr);
  document.getElementById('today-date-input').value = dateStr;
  document.getElementById('btn-jump-today').classList.toggle('hidden', dateStr === todayStr);

  // 設定快記時間預設為當下
  const timeInput = document.getElementById('quick-time-input');
  if (!state.quickTimeDirty) {
    timeInput.value = formatTimeNow();
  }

  renderDailySummaryCard();
  renderTodayDeclutterSection();
  renderMomentsTimeline();
}

function renderTodayDeclutterSection() {
  const sectionEl = document.getElementById('today-declutter-section');
  if (!sectionEl) return;
  const items = getDecluttersByDate(state.selectedDate);
  if (items.length === 0) {
    sectionEl.classList.add('hidden');
    sectionEl.innerHTML = '';
    return;
  }

  sectionEl.classList.remove('hidden');
  const cardsHtml = items.map((d) => {
    const catMeta = getDeclutterCatMeta(d.category);
    const dispMeta = getDeclutterDisposalMeta(d.disposal);
    const photoUrl = String(d.photoUrl || '').trim();
    const amount = Number(d.recoveredAmount) || 0;
    const thumbHtml = photoUrl
      ? `<img src="${escapeHtml(photoUrl)}" class="today-declutter-thumb" referrerpolicy="no-referrer" alt="${escapeHtml(d.itemName || '斷捨離物品')}" />`
      : `<span>${catMeta.emoji}</span>`;
    const thoughtLine = String(d.thought || '').trim();
    return `
      <button type="button" class="today-declutter-card" data-open-declutter="${escapeHtml(d.itemId)}">
        <div class="today-declutter-thumb-box ${photoUrl ? '' : catMeta.tintClass}">
          ${thumbHtml}
        </div>
        <div class="today-declutter-body">
          <div class="today-declutter-head">
            <span class="today-declutter-name">${escapeHtml(d.itemName || '未命名物品')}</span>
            <span class="badge ${dispMeta.badgeClass}">${escapeHtml(d.disposal || '丟棄')}</span>
            ${d.disposal === '二手賣出' && amount > 0 ? `<span class="badge badge-sage">+$${amount.toLocaleString()}</span>` : ''}
          </div>
          ${thoughtLine ? `<div class="today-declutter-thought">${escapeHtml(thoughtLine)}</div>` : ''}
        </div>
        <span class="today-declutter-arrow" aria-hidden="true">›</span>
      </button>
    `;
  }).join('');

  sectionEl.innerHTML = `
    <div class="section-header-row">
      <div class="section-title-group">
        <h2 class="section-title">📦 今日斷捨離</h2>
        <span class="count-pill">${items.length} 件</span>
      </div>
    </div>
    <div class="today-declutter-list">${cardsHtml}</div>
  `;
}

function renderDailySummaryCard() {
  const summary = getSummaryByDate(state.selectedDate);
  const viewEl = document.getElementById('daily-summary-view');
  const formEl = document.getElementById('form-daily-summary');
  const editBtn = document.getElementById('btn-edit-summary');

  if (state.isEditingSummary) {
    viewEl.classList.add('hidden');
    formEl.classList.remove('hidden');
    editBtn.classList.add('hidden');
    return;
  }

  formEl.classList.add('hidden');
  viewEl.classList.remove('hidden');
  editBtn.classList.remove('hidden');
  editBtn.textContent = summary ? '編輯總結' : '＋ 寫本日總結';

  const fields = [
    { key: 'highlights', label: '✨ 今日亮點 / 感恩小事', cls: '' },
    { key: 'events', label: '📌 今日關鍵事件', cls: '' },
    { key: 'tomorrowTop1', label: '🎯 明日 Top 1 待辦', cls: 'is-top1' },
    { key: 'dream', label: '🌙 今日夢境', cls: 'is-dream' },
    { key: 'stressors', label: '💭 情緒與壓力源', cls: '' },
    { key: 'ideasQuotes', label: '💡 閃念與金句', cls: '' },
    { key: 'improvements', label: '🌱 今日反思 / 改進點', cls: '' },
  ];

  const moodKey = summary && summary.mood !== undefined && summary.mood !== null ? String(summary.mood).trim() : '';
  const moodInfo = MOOD_META[moodKey] || null;

  const filledFields = summary
    ? fields.filter((f) => String(summary[f.key] || '').trim() !== '')
    : [];

  if (!moodInfo && filledFields.length === 0) {
    viewEl.innerHTML = `
      <div class="summary-empty">
        這天尚未填寫睡前總結，空白也沒關係；睡前隨時點右上角「＋ 寫本日總結」就能收尾。
      </div>
    `;
    return;
  }

  const moodHtml = moodInfo
    ? `<div class="summary-mood-banner"><span>${moodInfo.emoji}</span><span>今日心情：${escapeHtml(moodInfo.label)}</span></div>`
    : (moodKey ? `<div class="summary-mood-banner"><span>今日心情：${escapeHtml(moodKey)}</span></div>` : '');

  const listHtml = filledFields
    .map(
      (f) => `
      <div class="summary-field-item ${f.cls}">
        <div class="summary-field-label">${f.label}</div>
        <div class="summary-field-body">${renderTextWithClickableTags(summary[f.key])}</div>
      </div>`
    )
    .join('');

  viewEl.innerHTML = `${moodHtml}<div class="summary-field-list">${listHtml}</div>`;
}

function openSummaryEditor() {
  const summary = getSummaryByDate(state.selectedDate);
  state.isEditingSummary = true;
  state.editMood = summary && summary.mood !== undefined && summary.mood !== null ? String(summary.mood).trim() : '';

  updateMoodPickerUI();
  document.getElementById('sum-highlights').value = summary ? (summary.highlights || '') : '';
  document.getElementById('sum-events').value = summary ? (summary.events || '') : '';
  document.getElementById('sum-tomorrow-top1').value = summary ? (summary.tomorrowTop1 || '') : '';
  document.getElementById('sum-dream').value = summary ? (summary.dream || '') : '';
  document.getElementById('sum-stressors').value = summary ? (summary.stressors || '') : '';
  document.getElementById('sum-ideas-quotes').value = summary ? (summary.ideasQuotes || '') : '';
  document.getElementById('sum-improvements').value = summary ? (summary.improvements || '') : '';

  const hasDeepContent = Boolean(
    summary && (
      String(summary.dream || '').trim() ||
      String(summary.stressors || '').trim() ||
      String(summary.ideasQuotes || '').trim() ||
      String(summary.improvements || '').trim()
    )
  );
  setDeepFieldsExpanded(hasDeepContent);
  document.getElementById('btn-delete-summary').classList.toggle('hidden', !summary);
  renderDailySummaryCard();
}

function updateMoodPickerUI() {
  document.querySelectorAll('#mood-picker .mood-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mood === state.editMood);
  });
}

function setDeepFieldsExpanded(expanded) {
  state.isDeepExpanded = Boolean(expanded);
  const toggleBtn = document.getElementById('btn-toggle-deep-fields');
  const bodyEl = document.getElementById('sum-deep-fields');
  toggleBtn.setAttribute('aria-expanded', state.isDeepExpanded ? 'true' : 'false');
  toggleBtn.querySelector('span').textContent = state.isDeepExpanded
    ? '🌙 收合深度反思與夢境紀錄'
    : '🌙 展開深度反思與夢境紀錄（選填）';
  bodyEl.classList.toggle('hidden', !state.isDeepExpanded);
}

function renderMomentsTimeline() {
  const moments = getMomentsByDate(state.selectedDate, state.momentOrder);
  document.getElementById('moments-count-badge').textContent = `${moments.length} 則`;
  document.getElementById('btn-toggle-moment-order').textContent =
    state.momentOrder === 'desc' ? '時間順序：新到舊' : '時間順序：舊到新';

  const listEl = document.getElementById('moments-timeline');
  if (moments.length === 0) {
    listEl.innerHTML = `
      <div class="card empty-state">
        這天還沒有日間碎片動態；用下方輸入列隨手記一句或按「🎙️ 語音快記」吧。
      </div>
    `;
    return;
  }

  listEl.innerHTML = moments
    .map((m) => {
      const isDream = isTruthyFlag(m.isDream);
      const tags = splitTagList(m.tags);
      const photoUrl = String(m.photoUrl || '').trim();
      const contentStr = String(m.content || '').trim();
      const caption = contentStr ? truncateText(contentStr, 60) : `${normalizeDateStr(m.date)} ${normalizeTimeStr(m.time)} 碎片照片`;
      return `
        <article class="moment-card ${isDream ? 'is-dream' : ''}">
          <div class="moment-head">
            <div class="moment-meta-left">
              <span class="moment-time">${escapeHtml(normalizeTimeStr(m.time) || '--:--')}</span>
              ${isDream ? '<span class="badge badge-dream">🌙 夢境</span>' : ''}
            </div>
            <div class="moment-actions">
              <button type="button" class="btn btn-ghost btn-xs" data-edit-moment="${escapeHtml(m.entryId)}">編輯</button>
              <button type="button" class="btn btn-ghost btn-xs" data-delete-moment="${escapeHtml(m.entryId)}">刪除</button>
            </div>
          </div>
          ${contentStr ? `<div class="moment-content">${renderTextWithClickableTags(contentStr)}</div>` : ''}
          ${
            photoUrl
              ? `<div class="moment-photo-wrap">
                  <img src="${escapeHtml(photoUrl)}" class="moment-photo-thumb" loading="lazy" referrerpolicy="no-referrer" alt="碎片附圖" data-lightbox-url="${escapeHtml(photoUrl)}" data-lightbox-caption="${escapeHtml(caption)}" />
                </div>`
              : ''
          }
          ${
            tags.length > 0
              ? `<div class="moment-tags-row">
                  ${tags
                    .map(
                      (t, idx) =>
                        `<button type="button" class="tag-chip tag-chip-${idx % 3}" data-jump-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
                    )
                    .join('')}
                </div>`
              : ''
          }
        </article>
      `;
    })
    .join('');
}

// ============================ 分頁二：月曆與回憶搜尋 ============================

function renderCalendarAndSearchView() {
  renderCalendarGrid();
  renderSearchResultsPanel();
}

function renderCalendarGrid() {
  const year = state.calendarYear;
  const month = state.calendarMonth;
  document.getElementById('cal-month-label').textContent = `${year}年 ${month}月`;

  const summaryByDate = {};
  (state.data.dailySummaries || []).forEach((s) => {
    const d = normalizeDateStr(s.date);
    if (d) summaryByDate[d] = s;
  });

  const momentInfoByDate = {};
  (state.data.moments || []).forEach((m) => {
    const d = normalizeDateStr(m.date);
    if (!d) return;
    if (!momentInfoByDate[d]) momentInfoByDate[d] = { count: 0, hasDream: false };
    momentInfoByDate[d].count++;
    if (isTruthyFlag(m.isDream)) momentInfoByDate[d].hasDream = true;
  });

  const declutterCountByDate = {};
  (state.data.declutters || []).forEach((item) => {
    const d = normalizeDateStr(item.date);
    if (!d) return;
    declutterCountByDate[d] = (declutterCountByDate[d] || 0) + 1;
  });

  const firstWeekday = new Date(year, month - 1, 1).getDay(); // 0=Sun..6=Sat
  const daysInMonth = new Date(year, month, 0).getDate();
  const todayStr = formatDateToday();

  const cells = [];
  for (let i = 0; i < firstWeekday; i++) {
    cells.push('<div class="cal-cell-spacer" aria-hidden="true"></div>');
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const ymd = `${year}-${pad2(month)}-${pad2(day)}`;
    const sum = summaryByDate[ymd];
    const mInfo = momentInfoByDate[ymd];
    const dCount = declutterCountByDate[ymd] || 0;
    const moodEmoji = sum && MOOD_META[String(sum.mood || '').trim()]
      ? MOOD_META[String(sum.mood).trim()].emoji
      : '';
    const hasSummaryContent = Boolean(
      sum && (
        moodEmoji ||
        sum.highlights || sum.events || sum.tomorrowTop1 ||
        sum.dream || sum.stressors || sum.ideasQuotes || sum.improvements
      )
    );
    const hasAnyRecord = hasSummaryContent || (mInfo && mInfo.count > 0);
    const hasDream = Boolean((sum && String(sum.dream || '').trim()) || (mInfo && mInfo.hasDream));

    let markerHtml = '';
    if (moodEmoji) {
      markerHtml = `<span class="cal-day-marker">${moodEmoji}</span>`;
    } else if (hasDream) {
      markerHtml = '<span class="cal-day-marker" title="有夢境紀錄">🌙</span>';
    } else if (hasAnyRecord) {
      markerHtml = '<span class="cal-day-dot" aria-label="有日記紀錄"></span>';
    } else if (dCount > 0) {
      markerHtml = '<span class="cal-day-marker" title="有斷捨離紀錄">📦</span>';
    }

    const classes = [
      'cal-day-btn',
      ymd === todayStr ? 'is-today' : '',
      ymd === state.selectedDate ? 'is-selected' : '',
    ].filter(Boolean).join(' ');

    cells.push(`
      <button type="button" class="${classes}" data-cal-date="${ymd}" aria-label="${ymd}">
        <span class="cal-day-num">${day}</span>
        ${markerHtml}
      </button>
    `);
  }

  document.getElementById('calendar-grid').innerHTML = cells.join('');
}

function renderSearchResultsPanel() {
  document.querySelectorAll('#search-filter-chips [data-search-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.searchFilter === state.searchFilter);
  });

  const allTags = getAllCollectedTags();
  const tagCloudEl = document.getElementById('search-tag-pills');
  if (allTags.length === 0) {
    tagCloudEl.innerHTML = '';
  } else {
    tagCloudEl.innerHTML = allTags
      .map((item, idx) => {
        const active = state.searchTag === item.tag;
        return `<button type="button" class="pill-btn ${active ? 'active' : ''}" data-search-tag="${escapeHtml(item.tag)}">#${escapeHtml(item.tag)} (${item.count})</button>`;
      })
      .join('');
  }

  const q = state.searchQuery.trim().toLowerCase();
  const tagFilter = state.searchTag.trim().toLowerCase();
  const mode = state.searchFilter;

  const records = [];

  (state.data.moments || []).forEach((m) => {
    const isDream = isTruthyFlag(m.isDream);
    if (mode === 'dream' && !isDream) return;
    if (mode === 'highlights') return;

    const tags = splitTagList(m.tags);
    const extracted = extractHashtagArray(m.content);
    const mergedTags = Array.from(new Set([...tags, ...extracted]));
    if (tagFilter && !mergedTags.some((t) => t.toLowerCase() === tagFilter)) return;

    const hay = `${m.content || ''} ${mergedTags.join(' ')} ${m.date || ''}`.toLowerCase();
    if (q && !hay.includes(q)) return;

    records.push({
      kind: 'moment',
      date: normalizeDateStr(m.date),
      time: normalizeTimeStr(m.time),
      isDream,
      title: isDream ? '🌙 夢境動態' : '🫧 日間碎片',
      text: m.content || '',
      tags: mergedTags,
    });
  });

  (state.data.dailySummaries || []).forEach((s) => {
    const hasDream = Boolean(String(s.dream || '').trim());
    const hasHighlights = Boolean(String(s.highlights || '').trim());
    if (mode === 'dream' && !hasDream) return;
    if (mode === 'highlights' && !hasHighlights) return;

    const fullText = [
      s.highlights ? `亮點：${s.highlights}` : '',
      s.events ? `事件：${s.events}` : '',
      s.tomorrowTop1 ? `明日Top1：${s.tomorrowTop1}` : '',
      s.dream ? `夢境：${s.dream}` : '',
      s.stressors ? `壓力：${s.stressors}` : '',
      s.ideasQuotes ? `金句：${s.ideasQuotes}` : '',
      s.improvements ? `反思：${s.improvements}` : '',
    ].filter(Boolean).join('\n');

    if (!fullText && !s.mood) return;

    const summaryTags = extractHashtagArray(fullText);
    if (tagFilter && !summaryTags.some((t) => t.toLowerCase() === tagFilter)) return;

    const hay = `${fullText} ${s.date || ''}`.toLowerCase();
    if (q && !hay.includes(q)) return;

    const moodInfo = MOOD_META[String(s.mood || '').trim()];
    const previewText = mode === 'dream'
      ? `夢境：${s.dream}`
      : mode === 'highlights'
      ? `亮點：${s.highlights}`
      : fullText;

    records.push({
      kind: 'summary',
      date: normalizeDateStr(s.date),
      time: '23:59',
      isDream: hasDream,
      title: `🌙 每日總結${moodInfo ? ` · ${moodInfo.emoji} ${moodInfo.label}` : ''}`,
      text: previewText,
      tags: summaryTags,
    });
  });

  records.sort((a, b) => {
    if (a.date !== b.date) return b.date > a.date ? 1 : -1;
    if (a.time !== b.time) return b.time > a.time ? 1 : -1;
    return 0;
  });

  const listEl = document.getElementById('search-results-list');
  if (records.length === 0) {
    listEl.innerHTML = '<div class="card empty-state">找不到符合條件的回憶紀錄，試著換個關鍵字或標籤。</div>';
    return;
  }

  listEl.innerHTML = records
    .slice(0, 60)
    .map((r) => `
      <article class="search-result-card" data-jump-date="${escapeHtml(r.date)}">
        <div class="moment-head">
          <div class="moment-meta-left">
            <span class="badge ${r.kind === 'summary' ? 'badge-caramel' : (r.isDream ? 'badge-dream' : 'badge-sage')}">${escapeHtml(r.title)}</span>
            <span class="moment-time">${escapeHtml(r.date)}${r.kind === 'moment' && r.time ? ` ${escapeHtml(r.time)}` : ''}</span>
          </div>
          <span class="btn btn-ghost btn-xs">查看當日 ›</span>
        </div>
        <div class="moment-content">${escapeHtml(truncateText(r.text, 180))}</div>
      </article>
    `)
    .join('');
}

function jumpToDateOnTodayTab(dateStr) {
  const target = normalizeDateStr(dateStr);
  if (!target) return;
  state.selectedDate = target;
  state.isEditingSummary = false;
  const [y, m] = target.split('-').map(Number);
  if (y && m) {
    state.calendarYear = y;
    state.calendarMonth = m;
  }
  switchTab('today');
}

// ============================ 分頁三：📦 斷捨離相簿 ============================

function renderDeclutterView() {
  const allItems = (state.data.declutters || []).slice();
  const thisYm = formatDateToday().slice(0, 7);

  // 1. 頂部成就統計卡
  const totalCount = allItems.length;
  const monthCount = allItems.filter((d) => normalizeDateStr(d.date).slice(0, 7) === thisYm).length;
  const totalRecovered = allItems.reduce((sum, d) => {
    const amt = Number(d.recoveredAmount);
    return sum + (Number.isFinite(amt) && amt > 0 ? amt : 0);
  }, 0);

  document.getElementById('stat-declutter-total').textContent = `${totalCount} 件`;
  document.getElementById('stat-declutter-month').textContent = `${monthCount} 件`;
  document.getElementById('stat-declutter-recovered').textContent = `$${totalRecovered.toLocaleString()}`;

  // 2. 更新分類膠囊與下拉篩選狀態
  document.querySelectorAll('#declutter-category-pills [data-declutter-cat]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.declutterCat === state.declutterCategory);
  });
  document.getElementById('declutter-disposal-filter').value = state.declutterDisposal;

  // 動態重建年份／月份篩選下拉（保留當前選擇）
  const ymSelect = document.getElementById('declutter-ym-filter');
  const yearsSet = new Set();
  const monthsSet = new Set();
  allItems.forEach((d) => {
    const ymd = normalizeDateStr(d.date);
    if (ymd.length >= 7) {
      yearsSet.add(ymd.slice(0, 4));
      monthsSet.add(ymd.slice(0, 7));
    }
  });
  const years = Array.from(yearsSet).sort().reverse();
  const months = Array.from(monthsSet).sort().reverse();

  const optionParts = ['<option value="all">全部時間</option>'];
  if (years.length > 0) {
    optionParts.push('<optgroup label="依年份">');
    years.forEach((y) => {
      optionParts.push(`<option value="year:${escapeHtml(y)}">${escapeHtml(y)} 年（全年）</option>`);
    });
    optionParts.push('</optgroup>');
  }
  if (months.length > 0) {
    optionParts.push('<optgroup label="依月份">');
    months.forEach((ym) => {
      const [y, m] = ym.split('-');
      optionParts.push(`<option value="${escapeHtml(ym)}">${escapeHtml(y)}年 ${Number(m)}月</option>`);
    });
    optionParts.push('</optgroup>');
  }
  ymSelect.innerHTML = optionParts.join('');
  const hasCurrentYm = Array.from(ymSelect.options).some((o) => o.value === state.declutterYm);
  if (!hasCurrentYm) state.declutterYm = 'all';
  ymSelect.value = state.declutterYm;

  // 3. 篩選資料
  const q = state.declutterQuery.trim().toLowerCase();
  const filtered = allItems
    .filter((d) => {
      if (state.declutterCategory !== 'all' && String(d.category || '其他').trim() !== state.declutterCategory) {
        return false;
      }
      if (state.declutterDisposal !== 'all' && String(d.disposal || '丟棄').trim() !== state.declutterDisposal) {
        return false;
      }
      const dDate = normalizeDateStr(d.date);
      if (state.declutterYm !== 'all') {
        if (state.declutterYm.startsWith('year:')) {
          if (dDate.slice(0, 4) !== state.declutterYm.slice(5)) return false;
        } else if (dDate.slice(0, 7) !== state.declutterYm) {
          return false;
        }
      }
      if (q) {
        const hay = `${d.itemName || ''} ${d.category || ''} ${d.disposal || ''} ${d.thought || ''} ${d.date || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const da = normalizeDateStr(a.date);
      const db = normalizeDateStr(b.date);
      if (da !== db) return db > da ? 1 : -1;
      const ca = String(a.createdAt || '');
      const cb = String(b.createdAt || '');
      return cb > ca ? 1 : (cb < ca ? -1 : 0);
    });

  // 4. 渲染 2 / 3 欄響應式相簿牆
  const gridEl = document.getElementById('declutter-grid');
  if (allItems.length === 0) {
    gridEl.innerHTML = '<div class="card empty-state">尚未留下任何斷捨離紀錄；點擊右上角「＋ 新增斷捨離」，拍張照片溫柔道別吧。</div>';
    return;
  }
  if (filtered.length === 0) {
    gridEl.innerHTML = '<div class="card empty-state">找不到符合篩選條件的斷捨離物品，試著放寬分類或關鍵字。</div>';
    return;
  }

  gridEl.innerHTML = filtered.map((d) => {
    const cat = String(d.category || '其他').trim() || '其他';
    const disposal = String(d.disposal || '丟棄').trim() || '丟棄';
    const catMeta = getDeclutterCatMeta(cat);
    const dispMeta = getDeclutterDisposalMeta(disposal);
    const photoUrl = String(d.photoUrl || '').trim();
    const amount = Number(d.recoveredAmount) || 0;
    const dateStr = normalizeDateStr(d.date).replace(/-/g, '/');

    const mediaHtml = photoUrl
      ? `<img src="${escapeHtml(photoUrl)}" class="declutter-card-img" loading="lazy" referrerpolicy="no-referrer" alt="${escapeHtml(d.itemName || '斷捨離物品')}" />`
      : `<div class="declutter-placeholder ${catMeta.tintClass}">
          <span class="declutter-placeholder-emoji">${catMeta.emoji}</span>
          <span class="declutter-placeholder-cat">${escapeHtml(cat)}</span>
        </div>`;

    return `
      <button type="button" class="declutter-card" data-open-declutter="${escapeHtml(d.itemId)}">
        <div class="declutter-card-media">
          ${mediaHtml}
          <span class="declutter-disposal-tag ${dispMeta.tagClass}">${escapeHtml(disposal)}</span>
          ${disposal === '二手賣出' && amount > 0 ? `<span class="declutter-price-tag">+$${amount.toLocaleString()}</span>` : ''}
        </div>
        <div class="declutter-card-body">
          <div class="declutter-card-name">${escapeHtml(d.itemName || '未命名物品')}</div>
          <div class="declutter-card-meta">
            <span>${escapeHtml(dateStr)}</span>
            <span>${catMeta.emoji} ${escapeHtml(cat)}</span>
          </div>
        </div>
      </button>
    `;
  }).join('');
}

function openDeclutterDetailModal(itemId) {
  const item = (state.data.declutters || []).find((d) => d.itemId === itemId);
  if (!item) return;
  state.activeDeclutterDetailId = item.itemId;

  const cat = String(item.category || '其他').trim() || '其他';
  const disposal = String(item.disposal || '丟棄').trim() || '丟棄';
  const catMeta = getDeclutterCatMeta(cat);
  const dispMeta = getDeclutterDisposalMeta(disposal);
  const photoUrl = String(item.photoUrl || '').trim();
  const amount = Number(item.recoveredAmount) || 0;
  const dateStr = normalizeDateStr(item.date).replace(/-/g, '/');
  const thought = String(item.thought || '').trim();

  const mediaHtml = photoUrl
    ? `<div class="declutter-detail-media">
        <img src="${escapeHtml(photoUrl)}" class="declutter-detail-img" referrerpolicy="no-referrer" alt="${escapeHtml(item.itemName || '斷捨離照片')}" data-lightbox-url="${escapeHtml(photoUrl)}" data-lightbox-caption="${escapeHtml(`${item.itemName || ''}（${dateStr}）`)}" />
      </div>`
    : `<div class="declutter-detail-media">
        <div class="declutter-detail-placeholder ${catMeta.tintClass}">
          <span class="declutter-placeholder-emoji">${catMeta.emoji}</span>
          <span class="declutter-placeholder-cat">${escapeHtml(cat)}</span>
        </div>
      </div>`;

  document.getElementById('declutter-detail-body').innerHTML = `
    ${mediaHtml}
    <h4 class="declutter-detail-title">${escapeHtml(item.itemName || '未命名物品')}</h4>
    <div class="declutter-detail-badges">
      <span class="badge badge-neutral">📅 ${escapeHtml(dateStr)}</span>
      <span class="badge badge-neutral">${catMeta.emoji} ${escapeHtml(cat)}</span>
      <span class="badge ${dispMeta.badgeClass}">${escapeHtml(disposal)}</span>
      ${disposal === '二手賣出' && amount > 0 ? `<span class="badge badge-sage">💰 回血 $${amount.toLocaleString()}</span>` : ''}
    </div>
    <div class="declutter-detail-thought">${thought ? escapeHtml(thought) : '（未填寫道別想法，謝謝這件物品曾經的陪伴。）'}</div>
  `;

  openModal('modal-declutter-detail');
}

function openDeclutterFormModal(itemId = null) {
  const isEdit = Boolean(itemId);
  const item = isEdit ? (state.data.declutters || []).find((d) => d.itemId === itemId) : null;
  if (isEdit && !item) return;

  document.getElementById('modal-declutter-form-title').textContent = isEdit ? '編輯斷捨離紀錄' : '新增斷捨離紀錄';
  document.getElementById('declutter-form-id').value = item ? item.itemId : '';
  document.getElementById('declutter-item-name').value = item ? (item.itemName || '') : '';
  document.getElementById('declutter-date').value = item ? (normalizeDateStr(item.date) || formatDateToday()) : formatDateToday();
  document.getElementById('declutter-category').value = item ? (item.category || '其他') : '生活雜物';
  document.getElementById('declutter-disposal').value = item ? (item.disposal || '丟棄') : '丟棄';
  document.getElementById('declutter-recovered-amount').value = item ? (Number(item.recoveredAmount) || 0) : 0;
  document.getElementById('declutter-thought').value = item ? (item.thought || '') : '';
  document.getElementById('btn-delete-declutter-form').classList.toggle('hidden', !isEdit);
  syncDeclutterRecoveredVisibility();

  state.declutterFormPhoto = {
    currentUrl: item ? String(item.photoUrl || '').trim() : '',
    newBase64: '',
    removePhoto: false,
  };
  document.getElementById('declutter-photo-input').value = '';
  updateFormPhotoPreviewUI(
    state.declutterFormPhoto,
    'declutter-photo-preview-wrap',
    'declutter-photo-preview-img',
    'declutter-photo-meta'
  );

  openModal('modal-declutter-form');
}

function syncDeclutterRecoveredVisibility() {
  const disposal = document.getElementById('declutter-disposal').value;
  document.getElementById('declutter-recovered-wrap').classList.toggle('hidden', disposal !== '二手賣出');
}

function updateFormPhotoPreviewUI(photoState, wrapId, imgId, metaId, approxKB = 0) {
  const wrap = document.getElementById(wrapId);
  const img = document.getElementById(imgId);
  const meta = document.getElementById(metaId);
  const previewSrc = photoState.newBase64 || (!photoState.removePhoto ? photoState.currentUrl : '');

  if (previewSrc) {
    img.src = previewSrc;
    wrap.classList.remove('hidden');
    if (photoState.newBase64) {
      meta.textContent = approxKB ? `已壓縮約 ${approxKB} KB（儲存時上傳）` : '已選取新照片（儲存時上傳）';
    } else {
      meta.textContent = '目前雲端照片';
    }
  } else {
    img.src = '';
    wrap.classList.add('hidden');
    meta.textContent = photoState.removePhoto ? '將於儲存時移除舊照片' : '';
  }
}

// ============================ 分頁四：AI 週／月回顧 ============================

function computeSelectedReviewRange() {
  const today = formatDateToday();
  if (state.reviewPeriodType === 'weekly') {
    const start = shiftDateYMD(today, -6);
    return {
      periodType: 'weekly',
      periodLabel: getIsoWeekLabel(today),
      startDate: start,
      endDate: today,
      dateRange: `${start} ~ ${today}`,
    };
  }
  if (state.reviewPeriodType === 'monthly') {
    const ym = state.reviewMonth || today.slice(0, 7);
    const [y, m] = ym.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const start = `${ym}-01`;
    const end = `${ym}-${pad2(lastDay)}`;
    return {
      periodType: 'monthly',
      periodLabel: ym,
      startDate: start,
      endDate: end,
      dateRange: `${start} ~ ${end}`,
    };
  }
  const start = state.reviewStartDate || shiftDateYMD(today, -6);
  const end = state.reviewEndDate || today;
  const sOrdered = start <= end ? start : end;
  const eOrdered = start <= end ? end : start;
  const daySpan = Math.round((new Date(eOrdered) - new Date(sOrdered)) / 86400000) + 1;
  return {
    periodType: daySpan > 14 ? 'monthly' : 'weekly',
    periodLabel: `${sOrdered} 至 ${eOrdered}`,
    startDate: sOrdered,
    endDate: eOrdered,
    dateRange: `${sOrdered} ~ ${eOrdered}`,
  };
}

function collectDiaryDataInRange(startDate, endDate) {
  const summaries = (state.data.dailySummaries || [])
    .filter((s) => {
      const d = normalizeDateStr(s.date);
      return d && d >= startDate && d <= endDate;
    })
    .slice()
    .sort((a, b) => (normalizeDateStr(a.date) > normalizeDateStr(b.date) ? 1 : -1));

  const moments = (state.data.moments || [])
    .filter((m) => {
      const d = normalizeDateStr(m.date);
      return d && d >= startDate && d <= endDate;
    })
    .slice()
    .sort((a, b) => {
      const da = normalizeDateStr(a.date);
      const db = normalizeDateStr(b.date);
      if (da !== db) return da > db ? 1 : -1;
      return (normalizeTimeStr(a.time) || '') > (normalizeTimeStr(b.time) || '') ? 1 : -1;
    });

  return { summaries, moments };
}

function renderAiReviewView() {
  document.querySelectorAll('#review-period-tabs [data-review-period]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.reviewPeriod === state.reviewPeriodType);
  });
  document.getElementById('review-month-wrap').classList.toggle('hidden', state.reviewPeriodType !== 'monthly');
  document.getElementById('review-custom-wrap').classList.toggle('hidden', state.reviewPeriodType !== 'custom');

  document.getElementById('review-month-input').value = state.reviewMonth;
  document.getElementById('review-start-date').value = state.reviewStartDate;
  document.getElementById('review-end-date').value = state.reviewEndDate;

  const range = computeSelectedReviewRange();
  const { summaries, moments } = collectDiaryDataInRange(range.startDate, range.endDate);
  const dreamCount = moments.filter((m) => isTruthyFlag(m.isDream)).length
    + summaries.filter((s) => String(s.dream || '').trim() && !moments.some((m) => normalizeDateStr(m.date) === normalizeDateStr(s.date) && isTruthyFlag(m.isDream))).length;

  document.getElementById('review-range-stats').innerHTML =
    `回顧區間：<strong>${escapeHtml(range.dateRange)}</strong>（標籤 ${escapeHtml(range.periodLabel)}）｜` +
    `收錄 <strong>${summaries.length}</strong> 篇每日總結、<strong>${moments.length}</strong> 則碎片動態（含 <strong>${dreamCount}</strong> 則夢境）`;

  const draftBox = document.getElementById('review-draft-box');
  if (state.reviewDraft) {
    draftBox.classList.remove('hidden');
    document.getElementById('review-draft-meta').textContent =
      `${state.reviewDraft.periodType === 'monthly' ? '月報' : '週報'} · ${state.reviewDraft.periodLabel}`;
    document.getElementById('review-draft-content').innerHTML = renderSafeMarkdown(state.reviewDraft.summaryContent);
  } else {
    draftBox.classList.add('hidden');
  }

  renderAiReviewHistoryList();
}

function renderAiReviewHistoryList() {
  document.querySelectorAll('#review-history-filter [data-history-type]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.historyType === state.reviewHistoryFilter);
  });

  const list = (state.data.aiReviews || [])
    .filter((r) => state.reviewHistoryFilter === 'all' || String(r.periodType).toLowerCase() === state.reviewHistoryFilter);

  const listEl = document.getElementById('ai-reviews-list');
  if (list.length === 0) {
    listEl.innerHTML = '<div class="empty-state">尚未儲存任何 AI 週／月回顧報告。</div>';
    return;
  }

  listEl.innerHTML = list
    .map((r) => {
      const isMonthly = String(r.periodType).toLowerCase() === 'monthly';
      const isOpen = Boolean(state.expandedReviews[r.reviewId]);
      return `
        <article class="ai-review-card">
          <div class="ai-review-head">
            <div>
              <div class="moment-meta-left">
                <span class="badge ${isMonthly ? 'badge-caramel' : 'badge-sage'}">${isMonthly ? '月報' : '週報'}</span>
                <strong>${escapeHtml(r.periodLabel || r.dateRange || '回顧報告')}</strong>
              </div>
              <div class="card-subtitle">${escapeHtml(r.dateRange || '')}${r.createdAt ? ` · 建立於 ${escapeHtml(String(r.createdAt).slice(0, 16))}` : ''}</div>
            </div>
            <div class="moment-actions">
              <button type="button" class="btn btn-secondary btn-xs" data-toggle-review="${escapeHtml(r.reviewId)}">${isOpen ? '收合' : '展開閱讀'}</button>
              <button type="button" class="btn btn-ghost btn-xs" data-delete-review="${escapeHtml(r.reviewId)}">刪除</button>
            </div>
          </div>
          ${isOpen ? `<div class="ai-review-body ai-prose">${renderSafeMarkdown(r.summaryContent)}</div>` : ''}
        </article>
      `;
    })
    .join('');
}

async function handleGenerateAiReview() {
  const apiKey = getGeminiKey();
  if (!apiKey) {
    showToast('請先至「設定與備份」填入 Gemini API Key', 'err');
    switchTab('settings');
    return;
  }

  const range = computeSelectedReviewRange();
  const { summaries, moments } = collectDiaryDataInRange(range.startDate, range.endDate);
  if (summaries.length === 0 && moments.length === 0) {
    showToast('此日期區間內尚無任何日記或碎片紀錄，無法生成回顧', 'err');
    return;
  }

  const model = getGeminiModel();
  const btn = document.getElementById('btn-generate-ai-review');
  const statusEl = document.getElementById('review-gen-status');

  btn.disabled = true;
  btn.textContent = '✨ Gemini 正在閱讀你的日記並撰寫洞察...';
  statusEl.className = 'status-banner is-info';
  statusEl.textContent = `使用模型 ${model} 分析 ${range.dateRange} 共 ${summaries.length} 篇總結與 ${moments.length} 則碎片...`;
  statusEl.classList.remove('hidden');

  try {
    const digestText = buildDiaryDigestForPrompt(summaries, moments, range);
    const prompt =
      `你是一位溫暖、敏銳、客觀且不說教的心靈陪伴與日記整理顧問。請閱讀以下使用者在 ${range.dateRange}（${range.periodLabel}）期間寫下的「每日總結」與「日間碎片動態（含夢境與標籤）」，以繁體中文撰寫一份結構清晰、有溫度且真正貼合內容細節的回顧洞察報告。\n\n` +
      `請務必嚴格按照以下四個段落標題（使用 ### 開頭）輸出：\n` +
      `### 1. 這段期間的生活主旋律與關鍵事件摘要\n` +
      `### 2. 情緒起伏與能量觀察（什麼事讓你開心、什麼事讓你內耗）\n` +
      `### 3. 夢境與潛意識關鍵字趣味觀察\n` +
      `（若期間內沒有任何夢境紀錄，請溫柔帶過「這段期間沒有特別記下夢境，代表睡眠或清晨節奏單純」，不要編造夢境。）\n` +
      `### 4. 給下一週／下個月的一個溫柔行動建議\n\n` +
      `語氣要求：不要使用空洞的雞湯或說教口吻，請具體引用日記中的人名、標籤、事件與感受。\n\n` +
      `--- 以下是使用者的日記原始資料 ---\n${digestText}`;

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.75,
          maxOutputTokens: 2048,
        },
      }),
    });

    const json = await res.json();
    if (!res.ok || json.error) {
      throw new Error((json.error && json.error.message) || `Gemini API HTTP ${res.status}`);
    }

    const parts = json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts;
    const text = Array.isArray(parts) ? parts.map((p) => p.text || '').join('\n').trim() : '';
    if (!text) throw new Error('Gemini 回傳內容為空');

    state.reviewDraft = {
      periodType: range.periodType,
      periodLabel: range.periodLabel,
      dateRange: range.dateRange,
      summaryContent: text,
    };

    statusEl.className = 'status-banner is-ok';
    statusEl.textContent = '✅ AI 回顧已生成！確認內容後可點擊「💾 儲存這份回顧到試算表」。';
    renderAiReviewView();
  } catch (err) {
    statusEl.className = 'status-banner is-err';
    statusEl.textContent = `生成失敗：${err.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = '✨ 生成 AI 回顧洞察';
  }
}

function buildDiaryDigestForPrompt(summaries, moments, range) {
  const byDate = {};
  summaries.forEach((s) => {
    const d = normalizeDateStr(s.date);
    if (!d) return;
    byDate[d] = byDate[d] || { summary: null, moments: [] };
    byDate[d].summary = s;
  });
  moments.forEach((m) => {
    const d = normalizeDateStr(m.date);
    if (!d) return;
    byDate[d] = byDate[d] || { summary: null, moments: [] };
    byDate[d].moments.push(m);
  });

  const lines = [`區間：${range.dateRange}`];
  Object.keys(byDate).sort().forEach((d) => {
    lines.push(`\n【${d}】`);
    const entry = byDate[d];
    if (entry.summary) {
      const s = entry.summary;
      const moodInfo = MOOD_META[String(s.mood || '').trim()];
      if (moodInfo) lines.push(`- 心情：${moodInfo.emoji} ${moodInfo.label}`);
      if (s.highlights) lines.push(`- 亮點感恩：${s.highlights}`);
      if (s.events) lines.push(`- 關鍵事件：${s.events}`);
      if (s.tomorrowTop1) lines.push(`- 明日Top1：${s.tomorrowTop1}`);
      if (s.dream) lines.push(`- 夢境紀錄：${s.dream}`);
      if (s.stressors) lines.push(`- 情緒與壓力源：${s.stressors}`);
      if (s.ideasQuotes) lines.push(`- 閃念金句：${s.ideasQuotes}`);
      if (s.improvements) lines.push(`- 反思改進：${s.improvements}`);
    }
    entry.moments.forEach((m) => {
      const dreamTag = isTruthyFlag(m.isDream) ? '[夢境]' : '[動態]';
      lines.push(`- ${m.time || '--:--'} ${dreamTag} ${m.content}`);
    });
  });

  return lines.join('\n');
}

// ============================ 分頁四：設定與備份 ============================

function renderSettingsView() {
  document.getElementById('input-gas-url').value = getGasUrl();
  document.getElementById('input-gemini-key').value = getGeminiKey();

  const savedModel = getGeminiModel();
  const selectEl = document.getElementById('select-gemini-model');
  const customWrap = document.getElementById('input-gemini-custom-model-wrap');
  const customInput = document.getElementById('input-gemini-custom-model');

  if (PRESET_GEMINI_MODELS.includes(savedModel)) {
    selectEl.value = savedModel;
    customWrap.classList.add('hidden');
  } else {
    selectEl.value = 'custom';
    customWrap.classList.remove('hidden');
    customInput.value = savedModel;
  }
}

// ============================ 語音快記 & 鍵盤防遮擋 ============================

function toggleVoiceCapture() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    showToast('此瀏覽器不支援語音辨識，請改用手機鍵盤上的麥克風語音輸入 🎙️', 'err');
    return;
  }

  if (state.isListening && state.speechRec) {
    state.speechRec.stop();
    return;
  }

  const rec = new SpeechRec();
  rec.lang = 'zh-TW';
  rec.interimResults = false;
  rec.continuous = false;
  state.speechRec = rec;

  const btn = document.getElementById('btn-quick-voice');
  const textarea = document.getElementById('quick-content-input');

  rec.onstart = () => {
    state.isListening = true;
    btn.classList.add('is-listening');
    btn.textContent = '🔴 聆聽中...';
  };

  rec.onresult = (event) => {
    const transcript = Array.from(event.results || [])
      .map((r) => (r[0] ? r[0].transcript : ''))
      .join(' ')
      .trim();
    if (transcript) {
      const prev = textarea.value.trim();
      textarea.value = prev ? `${prev} ${transcript}` : transcript;
      autoResizeTextarea(textarea);
      textarea.focus();
      showToast('已轉錄語音文字');
    }
  };

  rec.onerror = (event) => {
    if (event.error !== 'aborted') {
      showToast(`語音辨識中斷 (${event.error})，可改用鍵盤語音輸入`, 'err');
    }
  };

  rec.onend = () => {
    state.isListening = false;
    btn.classList.remove('is-listening');
    btn.textContent = '🎙️ 語音快記';
  };

  try {
    rec.start();
  } catch (err) {
    showToast(`無法啟動麥克風：${err.message}`, 'err');
  }
}

function setupMobileKeyboardAvoidance() {
  if (!window.visualViewport) return;
  const updateViewportOffset = () => {
    const vv = window.visualViewport;
    const keyboardHeight = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    const isKeyboardOpen = keyboardHeight > 110;
    document.body.classList.toggle('keyboard-open', isKeyboardOpen);
    document.documentElement.style.setProperty('--keyboard-offset', `${keyboardHeight}px`);
  };
  window.visualViewport.addEventListener('resize', updateViewportOffset);
  window.visualViewport.addEventListener('scroll', updateViewportOffset);
}

// ============================ 事件綁定 ============================

function bindEvents() {
  // 頂部導覽與雙主題切換
  document.getElementById('btn-theme-toggle').addEventListener('click', () => {
    const next = getTheme() === 'night' ? 'paper' : 'night';
    applyTheme(next);
    showToast(next === 'night' ? '已切換為夜間極簡模式 🌙' : '已切換為紙感日間模式 ☀️');
  });

  document.getElementById('btn-sync-now').addEventListener('click', () => {
    if (!getGasUrl()) {
      showToast('尚未設定 GAS 網址，請先到「設定備份」貼上 /exec 網址');
      switchTab('settings');
      return;
    }
    loadAllDataSWR(true);
  });

  // 底部 4 大分頁切換
  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // 引導卡片按鈕
  document.getElementById('btn-guide-settings').addEventListener('click', () => switchTab('settings'));
  document.getElementById('btn-guide-demo').addEventListener('click', () => {
    localStorage.setItem(STORAGE_KEYS.DEMO_MODE, '1');
    loadAllDataSWR(false);
    showToast('已開啟展示模式，可自由試玩雙軌日記與 AI 回顧！');
  });

  // 分頁一：日期切換
  document.getElementById('btn-date-prev').addEventListener('click', () => {
    state.selectedDate = shiftDateYMD(state.selectedDate, -1);
    state.isEditingSummary = false;
    renderTodayView();
  });
  document.getElementById('btn-date-next').addEventListener('click', () => {
    state.selectedDate = shiftDateYMD(state.selectedDate, 1);
    state.isEditingSummary = false;
    renderTodayView();
  });
  document.getElementById('btn-jump-today').addEventListener('click', () => {
    state.selectedDate = formatDateToday();
    state.isEditingSummary = false;
    renderTodayView();
  });
  document.getElementById('today-date-input').addEventListener('change', (e) => {
    if (e.target.value) {
      state.selectedDate = e.target.value;
      state.isEditingSummary = false;
      renderTodayView();
    }
  });
  document.getElementById('btn-date-picker-trigger').addEventListener('click', () => {
    const picker = document.getElementById('today-date-input');
    if (typeof picker.showPicker === 'function') picker.showPicker();
    else picker.click();
  });

  // 每日總結卡編輯、Mood、自動帶入事件、深度折疊
  document.getElementById('btn-edit-summary').addEventListener('click', openSummaryEditor);
  document.getElementById('btn-cancel-summary').addEventListener('click', () => {
    state.isEditingSummary = false;
    renderDailySummaryCard();
  });

  document.getElementById('mood-picker').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mood]');
    if (!btn) return;
    state.editMood = state.editMood === btn.dataset.mood ? '' : btn.dataset.mood;
    updateMoodPickerUI();
  });

  document.getElementById('btn-toggle-deep-fields').addEventListener('click', () => {
    setDeepFieldsExpanded(!state.isDeepExpanded);
  });

  document.getElementById('btn-import-moments-to-events').addEventListener('click', () => {
    const dayMoments = getMomentsByDate(state.selectedDate, 'asc');
    if (dayMoments.length === 0) {
      showToast('這天還沒有白天碎片可以帶入');
      return;
    }
    const bullets = dayMoments
      .map((m) => `• ${normalizeTimeStr(m.time) || '--:--'} ${m.content}`)
      .join('\n');
    const eventsEl = document.getElementById('sum-events');
    const prev = eventsEl.value.trim();
    eventsEl.value = prev ? `${prev}\n${bullets}` : bullets;
    showToast(`已從今日 ${dayMoments.length} 則碎片帶入事件`);
  });

  document.getElementById('form-daily-summary').addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = document.getElementById('btn-save-summary');
    saveBtn.disabled = true;

    const payload = {
      action: 'saveDailySummary',
      date: state.selectedDate,
      mood: state.editMood,
      highlights: document.getElementById('sum-highlights').value.trim(),
      events: document.getElementById('sum-events').value.trim(),
      tomorrowTop1: document.getElementById('sum-tomorrow-top1').value.trim(),
      dream: document.getElementById('sum-dream').value.trim(),
      stressors: document.getElementById('sum-stressors').value.trim(),
      ideasQuotes: document.getElementById('sum-ideas-quotes').value.trim(),
      improvements: document.getElementById('sum-improvements').value.trim(),
    };

    try {
      await apiPost(payload);
      state.isEditingSummary = false;
      await loadAllDataSWR(true);
      showToast('本日總結已儲存');
    } catch (err) {
      showToast(`儲存失敗：${err.message}`, 'err');
    } finally {
      saveBtn.disabled = false;
    }
  });

  document.getElementById('btn-delete-summary').addEventListener('click', async () => {
    if (!confirm(`確定要刪除 ${state.selectedDate} 的每日總結嗎？`)) return;
    try {
      await apiPost({ action: 'deleteDailySummary', date: state.selectedDate });
      state.isEditingSummary = false;
      await loadAllDataSWR(true);
      showToast('已刪除本日總結');
    } catch (err) {
      showToast(`刪除失敗：${err.message}`, 'err');
    }
  });

  // 碎片時間軸排序、編輯、刪除、點擊 #標籤跳轉搜尋
  document.getElementById('btn-toggle-moment-order').addEventListener('click', () => {
    state.momentOrder = state.momentOrder === 'desc' ? 'asc' : 'desc';
    localStorage.setItem(STORAGE_KEYS.MOMENT_ORDER, state.momentOrder);
    renderMomentsTimeline();
  });

  document.getElementById('view-today').addEventListener('click', async (e) => {
    const tagBtn = e.target.closest('[data-jump-tag]');
    if (tagBtn) {
      state.searchTag = tagBtn.dataset.jumpTag;
      state.searchQuery = '';
      state.searchFilter = 'all';
      document.getElementById('search-input').value = '';
      document.getElementById('btn-clear-search').classList.add('hidden');
      switchTab('calendar');
      return;
    }

    const editBtn = e.target.closest('[data-edit-moment]');
    if (editBtn) {
      openEditMomentModal(editBtn.dataset.editMoment);
      return;
    }

    const delBtn = e.target.closest('[data-delete-moment]');
    if (delBtn) {
      const id = delBtn.dataset.deleteMoment;
      if (!confirm('確定要刪除這則碎片動態嗎？')) return;
      try {
        await apiPost({ action: 'deleteMoment', entryId: id });
        await loadAllDataSWR(true);
        showToast('已刪除碎片動態');
      } catch (err) {
        showToast(`刪除失敗：${err.message}`, 'err');
      }
    }
  });

  // 底部零阻力快記輸入列
  const quickInput = document.getElementById('quick-content-input');
  quickInput.addEventListener('input', () => autoResizeTextarea(quickInput));
  quickInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      submitQuickMoment();
    }
  });
  document.getElementById('quick-time-input').addEventListener('change', () => {
    state.quickTimeDirty = true;
  });
  document.getElementById('btn-quick-dream').addEventListener('click', () => {
    state.quickIsDream = !state.quickIsDream;
    const btn = document.getElementById('btn-quick-dream');
    btn.classList.toggle('active', state.quickIsDream);
    btn.setAttribute('aria-pressed', state.quickIsDream ? 'true' : 'false');
    document.getElementById('quick-dream-hint').classList.toggle('hidden', !state.quickIsDream);
  });
  document.getElementById('btn-quick-voice').addEventListener('click', toggleVoiceCapture);
  document.getElementById('btn-quick-submit').addEventListener('click', submitQuickMoment);

  // 快記附圖選擇與移除
  document.getElementById('btn-quick-photo').addEventListener('click', () => {
    document.getElementById('quick-photo-input').click();
  });
  document.getElementById('quick-photo-input').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const btn = document.getElementById('btn-quick-photo');
    btn.disabled = true;
    btn.textContent = '壓縮中...';
    try {
      const compressed = await compressImageFile(file);
      state.quickPhoto = { dataUrl: compressed.dataUrl, approxKB: compressed.approxKB };
      document.getElementById('quick-photo-thumb').src = compressed.dataUrl;
      document.getElementById('quick-photo-meta').textContent = `已壓縮約 ${compressed.approxKB} KB（送出時自動上傳雲端）`;
      document.getElementById('quick-photo-preview-bar').classList.remove('hidden');
      btn.classList.add('has-photo');
    } catch (err) {
      showToast(`讀取圖片失敗：${err.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = state.quickPhoto ? '📷 已附圖' : '📷 附圖';
      e.target.value = '';
    }
  });
  document.getElementById('btn-quick-photo-remove').addEventListener('click', resetQuickPhotoUI);

  // 今日日記區：點擊今日斷捨離小卡開啟詳情
  document.getElementById('today-declutter-section').addEventListener('click', (e) => {
    const card = e.target.closest('[data-open-declutter]');
    if (card) openDeclutterDetailModal(card.dataset.openDeclutter);
  });

  // 編輯碎片 Modal
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.getElementById('modal-edit-moment').addEventListener('click', (e) => {
    if (e.target.id === 'modal-edit-moment') closeModal('modal-edit-moment');
  });

  document.getElementById('btn-edit-moment-photo').addEventListener('click', () => {
    document.getElementById('edit-moment-photo-input').click();
  });
  document.getElementById('edit-moment-photo-input').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const pickBtn = document.getElementById('btn-edit-moment-photo');
    pickBtn.disabled = true;
    pickBtn.textContent = '壓縮中...';
    try {
      const compressed = await compressImageFile(file);
      state.editMomentPhoto.newBase64 = compressed.dataUrl;
      state.editMomentPhoto.removePhoto = false;
      updateFormPhotoPreviewUI(
        state.editMomentPhoto,
        'edit-moment-photo-wrap',
        'edit-moment-photo-preview',
        'edit-moment-photo-meta',
        compressed.approxKB
      );
    } catch (err) {
      showToast(`讀取圖片失敗：${err.message}`, 'err');
    } finally {
      pickBtn.disabled = false;
      pickBtn.textContent = '📷 選擇／更換照片';
      e.target.value = '';
    }
  });
  document.getElementById('btn-edit-moment-photo-remove').addEventListener('click', () => {
    if (state.editMomentPhoto.newBase64) {
      state.editMomentPhoto.newBase64 = '';
      if (!state.editMomentPhoto.currentUrl) state.editMomentPhoto.removePhoto = false;
    } else if (state.editMomentPhoto.currentUrl) {
      state.editMomentPhoto.removePhoto = true;
    }
    updateFormPhotoPreviewUI(
      state.editMomentPhoto,
      'edit-moment-photo-wrap',
      'edit-moment-photo-preview',
      'edit-moment-photo-meta'
    );
  });

  document.getElementById('form-edit-moment').addEventListener('submit', async (e) => {
    e.preventDefault();
    const entryId = document.getElementById('edit-moment-id').value.trim();
    const content = document.getElementById('edit-moment-content').value.trim();
    const hasRemainingPhoto = Boolean(
      state.editMomentPhoto.newBase64 ||
      (!state.editMomentPhoto.removePhoto && state.editMomentPhoto.currentUrl)
    );
    if (!content && !hasRemainingPhoto) {
      showToast('請輸入動態內容或保留附圖', 'err');
      return;
    }
    const rawTags = document.getElementById('edit-moment-tags').value.trim();
    const isDream = document.getElementById('edit-moment-is-dream').checked;
    const payload = {
      action: 'saveMoment',
      entryId,
      date: document.getElementById('edit-moment-date').value,
      time: document.getElementById('edit-moment-time').value,
      content,
      tags: rawTags ? normalizeTags(rawTags) : extractHashtags(content),
      isDream,
    };
    if (state.editMomentPhoto.newBase64) {
      payload.photoBase64 = state.editMomentPhoto.newBase64;
    } else if (state.editMomentPhoto.removePhoto) {
      payload.removePhoto = true;
    }

    const saveBtn = document.getElementById('btn-save-moment-modal');
    saveBtn.disabled = true;
    saveBtn.textContent = payload.photoBase64 ? '上傳中...' : '儲存中...';
    try {
      await apiPost(payload);
      closeModal('modal-edit-moment');
      await loadAllDataSWR(true);
      showToast('已更新碎片動態');
    } catch (err) {
      showToast(`更新失敗：${err.message}`, 'err');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '儲存修改';
    }
  });

  document.getElementById('btn-delete-moment-modal').addEventListener('click', async () => {
    const entryId = document.getElementById('edit-moment-id').value.trim();
    if (!entryId || !confirm('確定要刪除這則碎片動態嗎？')) return;
    try {
      await apiPost({ action: 'deleteMoment', entryId });
      closeModal('modal-edit-moment');
      await loadAllDataSWR(true);
      showToast('已刪除碎片動態');
    } catch (err) {
      showToast(`刪除失敗：${err.message}`, 'err');
    }
  });

  // 分頁三：斷捨離相簿與相關 Modal
  document.getElementById('btn-add-declutter').addEventListener('click', () => openDeclutterFormModal(null));

  const declutterSearchInput = document.getElementById('declutter-search-input');
  const clearDeclutterSearchBtn = document.getElementById('btn-clear-declutter-search');
  declutterSearchInput.addEventListener('input', () => {
    state.declutterQuery = declutterSearchInput.value;
    clearDeclutterSearchBtn.classList.toggle('hidden', !state.declutterQuery);
    renderDeclutterView();
  });
  clearDeclutterSearchBtn.addEventListener('click', () => {
    state.declutterQuery = '';
    declutterSearchInput.value = '';
    clearDeclutterSearchBtn.classList.add('hidden');
    renderDeclutterView();
  });

  document.getElementById('declutter-category-pills').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-declutter-cat]');
    if (!btn) return;
    state.declutterCategory = btn.dataset.declutterCat;
    renderDeclutterView();
  });
  document.getElementById('declutter-disposal-filter').addEventListener('change', (e) => {
    state.declutterDisposal = e.target.value || 'all';
    renderDeclutterView();
  });
  document.getElementById('declutter-ym-filter').addEventListener('change', (e) => {
    state.declutterYm = e.target.value || 'all';
    renderDeclutterView();
  });
  document.getElementById('declutter-grid').addEventListener('click', (e) => {
    const card = e.target.closest('[data-open-declutter]');
    if (card) openDeclutterDetailModal(card.dataset.openDeclutter);
  });

  document.getElementById('modal-declutter-detail').addEventListener('click', (e) => {
    if (e.target.id === 'modal-declutter-detail') closeModal('modal-declutter-detail');
  });
  document.getElementById('btn-edit-declutter-detail').addEventListener('click', () => {
    const id = state.activeDeclutterDetailId;
    closeModal('modal-declutter-detail');
    openDeclutterFormModal(id);
  });
  document.getElementById('btn-delete-declutter-detail').addEventListener('click', async () => {
    const id = state.activeDeclutterDetailId;
    if (!id || !confirm('確定要刪除這筆斷捨離紀錄嗎？（若有雲端照片將一併移至垃圾桶）')) return;
    try {
      await apiPost({ action: 'deleteDeclutter', itemId: id });
      closeModal('modal-declutter-detail');
      await loadAllDataSWR(true);
      showToast('已刪除斷捨離紀錄');
    } catch (err) {
      showToast(`刪除失敗：${err.message}`, 'err');
    }
  });

  document.getElementById('modal-declutter-form').addEventListener('click', (e) => {
    if (e.target.id === 'modal-declutter-form') closeModal('modal-declutter-form');
  });
  document.getElementById('declutter-disposal').addEventListener('change', syncDeclutterRecoveredVisibility);

  document.getElementById('btn-declutter-photo-pick').addEventListener('click', () => {
    document.getElementById('declutter-photo-input').click();
  });
  document.getElementById('declutter-photo-input').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const pickBtn = document.getElementById('btn-declutter-photo-pick');
    pickBtn.disabled = true;
    pickBtn.textContent = '壓縮中...';
    try {
      const compressed = await compressImageFile(file);
      state.declutterFormPhoto.newBase64 = compressed.dataUrl;
      state.declutterFormPhoto.removePhoto = false;
      updateFormPhotoPreviewUI(
        state.declutterFormPhoto,
        'declutter-photo-preview-wrap',
        'declutter-photo-preview-img',
        'declutter-photo-meta',
        compressed.approxKB
      );
    } catch (err) {
      showToast(`讀取圖片失敗：${err.message}`, 'err');
    } finally {
      pickBtn.disabled = false;
      pickBtn.textContent = '📷 拍照／選擇相簿照片';
      e.target.value = '';
    }
  });
  document.getElementById('btn-declutter-photo-remove').addEventListener('click', () => {
    if (state.declutterFormPhoto.newBase64) {
      state.declutterFormPhoto.newBase64 = '';
      if (!state.declutterFormPhoto.currentUrl) state.declutterFormPhoto.removePhoto = false;
    } else if (state.declutterFormPhoto.currentUrl) {
      state.declutterFormPhoto.removePhoto = true;
    }
    updateFormPhotoPreviewUI(
      state.declutterFormPhoto,
      'declutter-photo-preview-wrap',
      'declutter-photo-preview-img',
      'declutter-photo-meta'
    );
  });

  document.getElementById('form-declutter').addEventListener('submit', async (e) => {
    e.preventDefault();
    const itemId = document.getElementById('declutter-form-id').value.trim();
    const itemName = document.getElementById('declutter-item-name').value.trim();
    if (!itemName) {
      showToast('請輸入物品名稱', 'err');
      return;
    }
    const disposal = document.getElementById('declutter-disposal').value;
    const recoveredAmount = disposal === '二手賣出'
      ? Math.max(0, Number(document.getElementById('declutter-recovered-amount').value) || 0)
      : 0;

    const payload = {
      action: 'saveDeclutter',
      itemId,
      date: document.getElementById('declutter-date').value || formatDateToday(),
      itemName,
      category: document.getElementById('declutter-category').value,
      disposal,
      recoveredAmount,
      thought: document.getElementById('declutter-thought').value.trim(),
    };
    if (state.declutterFormPhoto.newBase64) {
      payload.photoBase64 = state.declutterFormPhoto.newBase64;
    } else if (state.declutterFormPhoto.removePhoto) {
      payload.removePhoto = true;
    }

    const saveBtn = document.getElementById('btn-save-declutter-form');
    saveBtn.disabled = true;
    saveBtn.textContent = payload.photoBase64 ? '上傳中...' : '儲存中...';
    try {
      await apiPost(payload);
      closeModal('modal-declutter-form');
      await loadAllDataSWR(true);
      showToast(itemId ? '已更新斷捨離紀錄' : '已留下新的斷捨離紀念 📦');
    } catch (err) {
      showToast(`儲存失敗：${err.message}`, 'err');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '儲存紀錄';
    }
  });

  document.getElementById('btn-delete-declutter-form').addEventListener('click', async () => {
    const id = document.getElementById('declutter-form-id').value.trim();
    if (!id || !confirm('確定要刪除這筆斷捨離紀錄嗎？（若有雲端照片將一併移至垃圾桶）')) return;
    try {
      await apiPost({ action: 'deleteDeclutter', itemId: id });
      closeModal('modal-declutter-form');
      await loadAllDataSWR(true);
      showToast('已刪除斷捨離紀錄');
    } catch (err) {
      showToast(`刪除失敗：${err.message}`, 'err');
    }
  });

  // 全域 Lightbox 放大檢視
  document.addEventListener('click', (e) => {
    const imgEl = e.target.closest('[data-lightbox-url]');
    if (imgEl) {
      e.stopPropagation();
      openLightbox(imgEl.dataset.lightboxUrl, imgEl.dataset.lightboxCaption || '');
    }
  });
  document.getElementById('btn-lightbox-close').addEventListener('click', closeLightbox);
  document.getElementById('modal-lightbox').addEventListener('click', (e) => {
    if (e.target.id === 'modal-lightbox' || e.target.classList.contains('lightbox-inner')) {
      closeLightbox();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeLightbox();
    }
  });

  // 分頁二：月曆與搜尋
  document.getElementById('btn-cal-prev').addEventListener('click', () => {
    state.calendarMonth--;
    if (state.calendarMonth < 1) { state.calendarMonth = 12; state.calendarYear--; }
    renderCalendarGrid();
  });
  document.getElementById('btn-cal-next').addEventListener('click', () => {
    state.calendarMonth++;
    if (state.calendarMonth > 12) { state.calendarMonth = 1; state.calendarYear++; }
    renderCalendarGrid();
  });
  document.getElementById('btn-cal-today').addEventListener('click', () => {
    const now = new Date();
    state.calendarYear = now.getFullYear();
    state.calendarMonth = now.getMonth() + 1;
    renderCalendarGrid();
  });

  const searchInput = document.getElementById('search-input');
  const clearSearchBtn = document.getElementById('btn-clear-search');
  searchInput.addEventListener('input', () => {
    state.searchQuery = searchInput.value;
    clearSearchBtn.classList.toggle('hidden', !state.searchQuery);
    renderSearchResultsPanel();
  });
  clearSearchBtn.addEventListener('click', () => {
    state.searchQuery = '';
    searchInput.value = '';
    clearSearchBtn.classList.add('hidden');
    renderSearchResultsPanel();
  });

  document.getElementById('view-calendar').addEventListener('click', (e) => {
    const calBtn = e.target.closest('[data-cal-date]');
    if (calBtn) {
      jumpToDateOnTodayTab(calBtn.dataset.calDate);
      return;
    }
    const filterBtn = e.target.closest('[data-search-filter]');
    if (filterBtn) {
      state.searchFilter = filterBtn.dataset.searchFilter;
      renderSearchResultsPanel();
      return;
    }
    const tagBtn = e.target.closest('[data-search-tag]');
    if (tagBtn) {
      const picked = tagBtn.dataset.searchTag;
      state.searchTag = state.searchTag === picked ? '' : picked;
      renderSearchResultsPanel();
      return;
    }
    const jumpCard = e.target.closest('[data-jump-date]');
    if (jumpCard) {
      jumpToDateOnTodayTab(jumpCard.dataset.jumpDate);
    }
  });

  // 分頁三：AI 週／月回顧
  document.getElementById('review-period-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-review-period]');
    if (!btn) return;
    state.reviewPeriodType = btn.dataset.reviewPeriod;
    renderAiReviewView();
  });
  document.getElementById('review-month-input').addEventListener('change', (e) => {
    state.reviewMonth = e.target.value || formatDateToday().slice(0, 7);
    renderAiReviewView();
  });
  document.getElementById('review-start-date').addEventListener('change', (e) => {
    state.reviewStartDate = e.target.value;
    renderAiReviewView();
  });
  document.getElementById('review-end-date').addEventListener('change', (e) => {
    state.reviewEndDate = e.target.value;
    renderAiReviewView();
  });
  document.getElementById('btn-generate-ai-review').addEventListener('click', handleGenerateAiReview);

  document.getElementById('btn-copy-ai-draft').addEventListener('click', async () => {
    if (!state.reviewDraft) return;
    try {
      await navigator.clipboard.writeText(state.reviewDraft.summaryContent);
      showToast('已複製回顧全文');
    } catch (_) {
      showToast('瀏覽器不支援自動複製，請手動選取文字', 'err');
    }
  });
  document.getElementById('btn-discard-ai-draft').addEventListener('click', () => {
    state.reviewDraft = null;
    document.getElementById('review-gen-status').classList.add('hidden');
    renderAiReviewView();
  });

  document.getElementById('btn-save-ai-review').addEventListener('click', async () => {
    if (!state.reviewDraft) return;
    const btn = document.getElementById('btn-save-ai-review');
    btn.disabled = true;
    try {
      await apiPost({
        action: 'saveAiReview',
        periodType: state.reviewDraft.periodType,
        periodLabel: state.reviewDraft.periodLabel,
        dateRange: state.reviewDraft.dateRange,
        summaryContent: state.reviewDraft.summaryContent,
      });
      state.reviewDraft = null;
      document.getElementById('review-gen-status').classList.add('hidden');
      await loadAllDataSWR(true);
      showToast('已永久儲存回顧報告至試算表！');
    } catch (err) {
      showToast(`儲存失敗：${err.message}`, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('view-review').addEventListener('click', async (e) => {
    const filterBtn = e.target.closest('[data-history-type]');
    if (filterBtn) {
      state.reviewHistoryFilter = filterBtn.dataset.historyType;
      renderAiReviewHistoryList();
      return;
    }
    const toggleBtn = e.target.closest('[data-toggle-review]');
    if (toggleBtn) {
      const id = toggleBtn.dataset.toggleReview;
      state.expandedReviews[id] = !state.expandedReviews[id];
      renderAiReviewHistoryList();
      return;
    }
    const delBtn = e.target.closest('[data-delete-review]');
    if (delBtn) {
      const id = delBtn.dataset.deleteReview;
      if (!confirm('確定要刪除這份 AI 回顧報告嗎？')) return;
      try {
        await apiPost({ action: 'deleteAiReview', reviewId: id });
        await loadAllDataSWR(true);
        showToast('已刪除回顧報告');
      } catch (err) {
        showToast(`刪除失敗：${err.message}`, 'err');
      }
    }
  });

  // 分頁四：設定與備份
  document.getElementById('btn-save-gas-url').addEventListener('click', async () => {
    const newUrl = document.getElementById('input-gas-url').value.trim();
    const banner = document.getElementById('gas-status-banner');
    if (newUrl) {
      localStorage.setItem(STORAGE_KEYS.GAS_URL, newUrl);
      localStorage.removeItem(STORAGE_KEYS.DEMO_MODE);
    } else {
      localStorage.removeItem(STORAGE_KEYS.GAS_URL);
    }
    localStorage.removeItem(STORAGE_KEYS.CACHE_DATA);

    await loadAllDataSWR(true);
    banner.className = 'status-banner is-ok';
    banner.textContent = newUrl ? '✅ 已儲存 GAS 網址並完成同步！' : '已清除 GAS 網址（切換為本地暫存）';
    banner.classList.remove('hidden');
    showToast(newUrl ? '已連線並同步 Google 試算表' : '已清除 GAS 網址');
  });

  document.getElementById('btn-test-gas-sync').addEventListener('click', async () => {
    const inputUrl = document.getElementById('input-gas-url').value.trim();
    const banner = document.getElementById('gas-status-banner');
    if (!inputUrl) {
      banner.className = 'status-banner is-err';
      banner.textContent = '請先貼上 Google Apps Script Web App (/exec) 網址';
      banner.classList.remove('hidden');
      return;
    }
    banner.className = 'status-banner is-info';
    banner.textContent = '連線測試中...';
    banner.classList.remove('hidden');

    try {
      const sep = inputUrl.includes('?') ? '&' : '?';
      const res = await fetch(`${inputUrl}${sep}action=getAllData&_t=${Date.now()}`, { cache: 'no-store' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '後端回傳失敗');
      localStorage.setItem(STORAGE_KEYS.GAS_URL, inputUrl);
      localStorage.removeItem(STORAGE_KEYS.DEMO_MODE);
      const fresh = {
        dailySummaries: json.dailySummaries || [],
        moments: json.moments || [],
        aiReviews: json.aiReviews || [],
        declutters: json.declutters || [],
        syncedAt: json.syncedAt || formatDateTimeNow(),
      };
      state.data = fresh;
      safeLocalStorageSet(STORAGE_KEYS.CACHE_DATA, JSON.stringify(fresh));
      updateHeaderConnectionMeta(false);
      renderAllViews();
      banner.className = 'status-banner is-ok';
      banner.textContent = `✅ 連線成功！讀取 ${fresh.dailySummaries.length} 篇總結、${fresh.moments.length} 則碎片、${fresh.declutters.length} 筆斷捨離、${fresh.aiReviews.length} 份 AI 回顧。`;
    } catch (err) {
      banner.className = 'status-banner is-err';
      banner.textContent = `連線失敗：${err.message}（請確認 GAS 部署權限為「所有人」）`;
    }
  });

  document.getElementById('btn-copy-gas-share-url').addEventListener('click', async () => {
    const gasUrl = document.getElementById('input-gas-url').value.trim() || getGasUrl();
    if (!gasUrl) {
      showToast('請先填入 GAS 網址', 'err');
      return;
    }
    const shareUrl = `${window.location.origin}${window.location.pathname}?gas=${encodeURIComponent(gasUrl)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('已複製快速綁定連結（傳到手機開啟即可自動連線）');
    } catch (_) {
      showToast('請手動複製 GAS 網址', 'err');
    }
  });

  document.getElementById('btn-enter-demo').addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEYS.GAS_URL);
    localStorage.setItem(STORAGE_KEYS.DEMO_MODE, '1');
    loadAllDataSWR(false);
    showToast('已切換至展示假資料模式');
  });

  document.getElementById('btn-reset-demo').addEventListener('click', () => {
    const fresh = createInitialDemoDB();
    saveDemoDB(fresh);
    if (isDemoMode()) loadAllDataSWR(false);
    showToast('已重置展示假資料');
  });

  document.getElementById('btn-toggle-key-vis').addEventListener('click', () => {
    const keyInput = document.getElementById('input-gemini-key');
    const btn = document.getElementById('btn-toggle-key-vis');
    const isHidden = keyInput.type === 'password';
    keyInput.type = isHidden ? 'text' : 'password';
    btn.textContent = isHidden ? '隱藏' : '顯示';
  });

  document.getElementById('select-gemini-model').addEventListener('change', (e) => {
    document.getElementById('input-gemini-custom-model-wrap').classList.toggle('hidden', e.target.value !== 'custom');
  });

  document.getElementById('btn-save-ai-settings').addEventListener('click', () => {
    const key = document.getElementById('input-gemini-key').value.trim();
    const sel = document.getElementById('select-gemini-model').value;
    const model = sel === 'custom'
      ? (document.getElementById('input-gemini-custom-model').value.trim() || 'gemini-3.8-flash')
      : sel;

    if (key) localStorage.setItem(STORAGE_KEYS.GEMINI_KEY, key);
    else localStorage.removeItem(STORAGE_KEYS.GEMINI_KEY);
    localStorage.setItem(STORAGE_KEYS.GEMINI_MODEL, model);

    const banner = document.getElementById('ai-settings-banner');
    banner.className = 'status-banner is-ok';
    banner.textContent = `✅ 已儲存 AI 設定（目前模型：${model}）`;
    banner.classList.remove('hidden');
    showToast('已儲存 Gemini AI 設定');
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    const backup = {
      exportedAt: formatDateTimeNow(),
      version: '1.1',
      dailySummaries: state.data.dailySummaries || [],
      moments: state.data.moments || [],
      aiReviews: state.data.aiReviews || [],
      declutters: state.data.declutters || [],
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `diary-backup-${formatDateToday()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('已匯出完整 JSON 備份');
  });

  document.getElementById('btn-import-json').addEventListener('click', () => {
    document.getElementById('input-import-json').click();
  });

  document.getElementById('input-import-json').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.dailySummaries) || !Array.isArray(parsed.moments)) {
        throw new Error('JSON 備份格式不正確');
      }
      const imported = {
        dailySummaries: parsed.dailySummaries || [],
        moments: parsed.moments || [],
        aiReviews: parsed.aiReviews || [],
        declutters: parsed.declutters || [],
        syncedAt: `匯入備份 ${formatDateTimeNow().slice(11, 16)}`,
      };
      if (isDemoMode()) {
        saveDemoDB(imported);
      } else {
        safeLocalStorageSet(STORAGE_KEYS.CACHE_DATA, JSON.stringify(imported));
      }
      state.data = imported;
      renderAllViews();
      showToast(`已匯入 ${imported.dailySummaries.length} 篇總結、${imported.moments.length} 則碎片與 ${imported.declutters.length} 筆斷捨離`);
    } catch (err) {
      showToast(`匯入失敗：${err.message}`, 'err');
    } finally {
      e.target.value = '';
    }
  });

  document.getElementById('btn-clear-cache').addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEYS.CACHE_DATA);
    showToast('已清除本地 SWR 快取');
    if (getGasUrl()) loadAllDataSWR(true);
  });
}

// ============================ 互動動作輔助 ============================

function resetQuickPhotoUI() {
  state.quickPhoto = null;
  document.getElementById('quick-photo-input').value = '';
  document.getElementById('quick-photo-thumb').src = '';
  document.getElementById('quick-photo-preview-bar').classList.add('hidden');
  const btn = document.getElementById('btn-quick-photo');
  btn.classList.remove('has-photo');
  btn.textContent = '📷 附圖';
}

function compressImageFile(file, maxEdge = 1200, quality = 0.78) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type || !file.type.startsWith('image/')) {
      reject(new Error('請選擇圖片檔案'));
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      try {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        const longest = Math.max(w, h);
        if (longest > maxEdge) {
          const ratio = maxEdge / longest;
          w = Math.round(w * ratio);
          h = Math.round(h * ratio);
        }

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);

        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        let approxKB = Math.round((dataUrl.length * 0.75) / 1024);
        if (approxKB > 380) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.68);
          approxKB = Math.round((dataUrl.length * 0.75) / 1024);
        }

        resolve({ dataUrl, approxKB, width: w, height: h });
      } catch (err) {
        reject(err);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('圖片解碼失敗，請換一張圖片重試'));
    };

    img.src = objectUrl;
  });
}

function openLightbox(url, caption = '') {
  if (!url) return;
  document.getElementById('lightbox-img').src = url;
  const captionEl = document.getElementById('lightbox-caption');
  captionEl.textContent = caption;
  captionEl.classList.toggle('hidden', !caption);
  document.getElementById('modal-lightbox').classList.remove('hidden');
}

function closeLightbox() {
  const modal = document.getElementById('modal-lightbox');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  document.getElementById('lightbox-img').src = '';
}

async function submitQuickMoment() {
  const textarea = document.getElementById('quick-content-input');
  const sendBtn = document.getElementById('btn-quick-submit');
  const content = textarea.value.trim();
  const hasPhoto = Boolean(state.quickPhoto && state.quickPhoto.dataUrl);
  if (!content && !hasPhoto) {
    showToast('請先輸入內容、使用語音快記或附上照片');
    textarea.focus();
    return;
  }

  const timeVal = document.getElementById('quick-time-input').value || formatTimeNow();
  const isDream = state.quickIsDream;

  const payload = {
    action: 'saveMoment',
    date: state.selectedDate,
    time: timeVal,
    content,
    tags: extractHashtags(content),
    isDream,
    syncDreamToSummary: isDream && Boolean(content),
  };
  if (hasPhoto) {
    payload.photoBase64 = state.quickPhoto.dataUrl;
  }

  sendBtn.disabled = true;
  sendBtn.textContent = hasPhoto ? '上傳中...' : '儲存中...';

  try {
    await apiPost(payload);

    textarea.value = '';
    autoResizeTextarea(textarea);
    state.quickTimeDirty = false;
    resetQuickPhotoUI();
    if (isDream) {
      state.quickIsDream = false;
      const dreamBtn = document.getElementById('btn-quick-dream');
      dreamBtn.classList.remove('active');
      dreamBtn.setAttribute('aria-pressed', 'false');
      document.getElementById('quick-dream-hint').classList.add('hidden');
    }

    await loadAllDataSWR(true);
    showToast(
      isDream && content
        ? '已記下夢境並同步至總結卡 🌙'
        : hasPhoto
        ? '已記下碎片動態與附圖 📷'
        : '已記下碎片動態'
    );
  } catch (err) {
    showToast(`寫入失敗：${err.message}`, 'err');
  } finally {
    sendBtn.disabled = false;
    sendBtn.textContent = '記下來';
  }
}

function openEditMomentModal(entryId) {
  const m = (state.data.moments || []).find((item) => item.entryId === entryId);
  if (!m) return;
  document.getElementById('edit-moment-id').value = m.entryId;
  document.getElementById('edit-moment-date').value = normalizeDateStr(m.date) || state.selectedDate;
  document.getElementById('edit-moment-time').value = normalizeTimeStr(m.time) || formatTimeNow();
  document.getElementById('edit-moment-content').value = m.content || '';
  document.getElementById('edit-moment-tags').value = m.tags || '';
  document.getElementById('edit-moment-is-dream').checked = isTruthyFlag(m.isDream);
  state.editMomentPhoto = {
    currentUrl: String(m.photoUrl || '').trim(),
    newBase64: '',
    removePhoto: false,
  };
  document.getElementById('edit-moment-photo-input').value = '';
  updateFormPhotoPreviewUI(
    state.editMomentPhoto,
    'edit-moment-photo-wrap',
    'edit-moment-photo-preview',
    'edit-moment-photo-meta'
  );
  openModal('modal-edit-moment');
}

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

// ============================ 文字處理、Markdown & 日期工具 ============================

function renderTextWithClickableTags(rawText) {
  const escaped = escapeHtml(rawText || '');
  return escaped.replace(/#([^\s#<>&"'.，。、!！?？:：;；()（）[\]【】「」]+)/g, (full, tag) => {
    return `<button type="button" class="inline-tag-link" data-jump-tag="${tag}">#${tag}</button>`;
  });
}

function renderSafeMarkdown(mdText) {
  const lines = String(mdText || '').split(/\r?\n/);
  const htmlParts = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      htmlParts.push('</ul>');
      inList = false;
    }
  };

  const formatInline = (txt) => escapeHtml(txt)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  lines.forEach((rawLine) => {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      return;
    }
    if (line.startsWith('### ')) {
      closeList();
      htmlParts.push(`<h3>${formatInline(line.slice(4))}</h3>`);
    } else if (line.startsWith('## ')) {
      closeList();
      htmlParts.push(`<h3>${formatInline(line.slice(3))}</h3>`);
    } else if (line.startsWith('#### ')) {
      closeList();
      htmlParts.push(`<h4>${formatInline(line.slice(5))}</h4>`);
    } else if (/^[-*•]\s+/.test(line)) {
      if (!inList) {
        htmlParts.push('<ul>');
        inList = true;
      }
      htmlParts.push(`<li>${formatInline(line.replace(/^[-*•]\s+/, ''))}</li>`);
    } else {
      closeList();
      htmlParts.push(`<p>${formatInline(line)}</p>`);
    }
  });
  closeList();
  return htmlParts.join('');
}

function extractHashtagArray(content) {
  if (!content) return [];
  const regex = /#([^\s#.,，。、!！?？:：;；()（）[\]【】「」]+)/g;
  const set = new Set();
  let match;
  while ((match = regex.exec(String(content))) !== null) {
    if (match[1]) set.add(match[1].trim());
  }
  return Array.from(set);
}

function extractHashtags(content) {
  return extractHashtagArray(content).join(', ');
}

function splitTagList(rawTags) {
  if (!rawTags) return [];
  if (Array.isArray(rawTags)) return rawTags.map((s) => String(s).trim().replace(/^#+/, '')).filter(Boolean);
  return String(rawTags)
    .split(/[,，、]+/)
    .map((s) => s.trim().replace(/^#+/, ''))
    .filter(Boolean);
}

function normalizeTags(rawTags) {
  return Array.from(new Set(splitTagList(rawTags))).join(', ');
}

function isTruthyFlag(val) {
  if (val === true || val === 1) return true;
  if (val === false || val === 0 || val === null || val === undefined) return false;
  const s = String(val).trim().toUpperCase();
  return s === 'TRUE' || s === '1' || s === 'Y' || s === 'YES' || s === '是';
}

function normalizeDateStr(val) {
  if (!val) return '';
  const str = String(val).trim().replace(/\//g, '-');
  const m = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`;
  return str.slice(0, 10);
}

function normalizeTimeStr(val) {
  if (!val) return '';
  const str = String(val).trim();
  const m = str.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return '';
  return `${pad2(Number(m[1]))}:${pad2(Number(m[2]))}`;
}

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

function formatDateToday() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatTimeNow() {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatDateTimeNow() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function shiftDateYMD(ymd, deltaDays) {
  const [y, m, d] = normalizeDateStr(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function getWeekdayLabel(ymd) {
  const [y, m, d] = normalizeDateStr(ymd).split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  const names = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
  const w = names[dt.getDay()] || '';
  const today = formatDateToday();
  if (ymd === today) return `${w} · 今天`;
  if (ymd === shiftDateYMD(today, -1)) return `${w} · 昨天`;
  return w;
}

function getIsoWeekLabel(ymd) {
  const [y, m, d] = normalizeDateStr(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${pad2(weekNo)}`;
}

function autoResizeTextarea(el) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(112, Math.max(40, el.scrollHeight))}px`;
}

function truncateText(str, maxLen) {
  const s = String(str || '');
  return s.length > maxLen ? `${s.slice(0, maxLen)}...` : s;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'ok') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type === 'err' ? 'toast-err' : ''}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

// ============================ 啟動流程 & SW 註冊 ============================

function registerServiceWorker() {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', () => {
  captureGasUrlFromQuery();
  applyTheme(getTheme());
  bindEvents();
  setupMobileKeyboardAvoidance();
  switchTab('today');
  loadAllDataSWR(true);
  registerServiceWorker();
});
