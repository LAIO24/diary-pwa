/**
 * ============================================================================
 * 雙軌隨興日記 PWA — Google Apps Script 後端 (Code.gs)
 * ----------------------------------------------------------------------------
 * 架構：純前端 PWA + Google Sheets 資料庫 + GAS Web App API
 * 執行環境：Google Apps Script (V8 Runtime)
 * 時區基準：Asia/Taipei (UTC+8)
 *
 * 【工作表架構】
 * 1. 01_每日總結   — 睡前總結卡（一天最多一列，以 date 為唯一鍵 Upsert）
 * 2. 02_碎片動態   — 白天隨手記（一天 0～N 筆，以 entryId 為唯一鍵，支援 Google Drive 附圖）
 * 3. 03_AI回顧報告 — AI 每週／每月回顧洞察（以 reviewId 為唯一鍵）
 * 4. 04_斷捨離紀錄 — 斷捨離相簿紀錄（以 itemId 為唯一鍵，支援 Google Drive 附圖）
 *
 * 【安全保證】
 * setupSheets() 採非破壞性建表與欄位檢查設計：若工作表已存在，僅比對第一列表頭
 * 並向右補齊缺少欄位與凍結首列，絕不清空或覆蓋使用者既有日記與紀錄。
 * ============================================================================
 */

// ============================ 全域常數設定 ============================

const TIMEZONE = 'Asia/Taipei';
const DRIVE_PHOTO_FOLDER_NAME = '日記與斷捨離照片';

const SHEET_NAMES = {
  DAILY_SUMMARIES: '01_每日總結',
  MOMENTS: '02_碎片動態',
  AI_REVIEWS: '03_AI回顧報告',
  DECLUTTERS: '04_斷捨離紀錄',
};

const HEADERS = {
  [SHEET_NAMES.DAILY_SUMMARIES]: [
    'date',
    'mood',
    'highlights',
    'events',
    'tomorrowTop1',
    'dream',
    'stressors',
    'ideasQuotes',
    'improvements',
    'updatedAt',
  ],
  [SHEET_NAMES.MOMENTS]: [
    'entryId',
    'date',
    'time',
    'content',
    'tags',
    'isDream',
    'createdAt',
    'updatedAt',
    'photoUrl',
    'photoFileId',
  ],
  [SHEET_NAMES.AI_REVIEWS]: [
    'reviewId',
    'periodType',
    'periodLabel',
    'dateRange',
    'summaryContent',
    'createdAt',
  ],
  [SHEET_NAMES.DECLUTTERS]: [
    'itemId',
    'date',
    'itemName',
    'category',
    'disposal',
    'recoveredAmount',
    'thought',
    'photoUrl',
    'photoFileId',
    'createdAt',
    'updatedAt',
  ],
};

// 每日總結卡允許部分更新（Partial Update）之內容欄位
const DAILY_SUMMARY_UPDATABLE_FIELDS = [
  'mood',
  'highlights',
  'events',
  'tomorrowTop1',
  'dream',
  'stressors',
  'ideasQuotes',
  'improvements',
];

// 各分頁應強制設定為純文字格式（@）的欄位，避免日期/時間/「- 」開頭項目被試算表自動轉型或當成公式
const TEXT_FORMAT_COLUMNS = {
  [SHEET_NAMES.DAILY_SUMMARIES]: [
    'date',
    'highlights',
    'events',
    'tomorrowTop1',
    'dream',
    'stressors',
    'ideasQuotes',
    'improvements',
    'updatedAt',
  ],
  [SHEET_NAMES.MOMENTS]: [
    'entryId',
    'date',
    'time',
    'content',
    'tags',
    'createdAt',
    'updatedAt',
    'photoUrl',
    'photoFileId',
  ],
  [SHEET_NAMES.AI_REVIEWS]: [
    'reviewId',
    'periodType',
    'periodLabel',
    'dateRange',
    'summaryContent',
    'createdAt',
  ],
  [SHEET_NAMES.DECLUTTERS]: [
    'itemId',
    'date',
    'itemName',
    'category',
    'disposal',
    'thought',
    'photoUrl',
    'photoFileId',
    'createdAt',
    'updatedAt',
  ],
};


// ============================================================================
// 1. 自動建表與表頭初始化 (setupSheets)
// ============================================================================

/**
 * 一鍵初始化 / 升級 Google Sheets 資料庫（安全非破壞性）：
 * - 工作表不存在時：自動建立並寫入標準表頭
 * - 工作表已存在時：檢查第一列表頭並向右補齊缺少欄位、凍結首列，完整保留既有資料
 */
function setupSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('找不到綁定的 Google 試算表，請從試算表「擴充功能 > Apps Script」開啟並執行。');
  }

  const orderedNames = [
    SHEET_NAMES.DAILY_SUMMARIES,
    SHEET_NAMES.MOMENTS,
    SHEET_NAMES.AI_REVIEWS,
    SHEET_NAMES.DECLUTTERS,
  ];

  const migrationLogs = [];

  orderedNames.forEach((sheetName) => {
    const sheet = ss.getSheetByName(sheetName) || ss.insertSheet(sheetName);
    const added = ensureSheetColumnsSafely_(sheet, HEADERS[sheetName]);
    if (added.length > 0) {
      migrationLogs.push(`${sheetName} 補齊欄位: ${added.join(', ')}`);
    }

    sheet.setFrozenRows(1);
    sheet.setRowHeight(1, 32);
    applySheetColumnFormats_(sheet, sheetName);
  });

  // 提前確認／建立 Google Drive 照片資料夾，執行 setupSheets() 時即可一併完成雲端硬碟授權
  const photoFolder = getOrCreatePhotoFolder_();

  // 自動清理完全空白的預設工作表（工作表1 / Sheet1）
  ['工作表1', 'Sheet1'].forEach((defaultName) => {
    const defaultSheet = ss.getSheetByName(defaultName);
    if (defaultSheet && ss.getSheets().length > 1 && defaultSheet.getLastRow() === 0) {
      ss.deleteSheet(defaultSheet);
    }
  });

  SpreadsheetApp.flush();
  Logger.log('✅ setupSheets 初始化完成：' + (migrationLogs.length ? migrationLogs.join(' | ') : '所有工作表與欄位皆已就緒') + ` | 照片資料夾: ${photoFolder.getName()}`);
  return {
    ok: true,
    message: '雙軌隨興日記資料庫建表與欄位檢查完成（4 個分頁已就緒，照片資料夾已備妥）',
    migrationLogs,
    photoFolderName: photoFolder.getName(),
  };
}

/**
 * 非破壞性表頭比對器：僅檢查第 1 列並在尾端補齊缺少欄位
 */
function ensureSheetColumnsSafely_(sheet, expectedHeaders) {
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();

  if (lastRow === 0 || lastCol === 0) {
    sheet.getRange(1, 1, 1, expectedHeaders.length)
      .setValues([expectedHeaders])
      .setFontWeight('bold')
      .setBackground('#1e293b')
      .setFontColor('#ffffff')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');
    return expectedHeaders.slice();
  }

  const currentHeaders = sheet.getRange(1, 1, 1, Math.max(lastCol, 1)).getValues()[0]
    .map((h) => String(h || '').trim());

  let effectiveColCount = 0;
  for (let i = 0; i < currentHeaders.length; i++) {
    if (currentHeaders[i]) {
      effectiveColCount = i + 1;
    } else {
      break;
    }
  }

  const existingSet = {};
  for (let i = 0; i < effectiveColCount; i++) {
    existingSet[currentHeaders[i]] = true;
  }

  const missingHeaders = expectedHeaders.filter((h) => !existingSet[h]);
  if (missingHeaders.length > 0) {
    const startCol = effectiveColCount + 1;
    sheet.getRange(1, startCol, 1, missingHeaders.length)
      .setValues([missingHeaders])
      .setFontWeight('bold')
      .setBackground('#1e293b')
      .setFontColor('#ffffff')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');
  }

  return missingHeaders;
}

/**
 * 套用文字格式至指定欄位，防止日期、時間及 Markdown 條列符號被 Sheets 自動轉型
 */
function applySheetColumnFormats_(sheet, sheetName) {
  const colMap = getHeaderMap_(sheet);
  const maxRows = Math.max(sheet.getMaxRows(), 500);
  const textCols = TEXT_FORMAT_COLUMNS[sheetName] || [];
  textCols.forEach((colName) => {
    if (colMap[colName] !== undefined && maxRows >= 2) {
      sheet.getRange(2, colMap[colName] + 1, maxRows - 1, 1).setNumberFormat('@');
    }
  });
}


// ============================================================================
// 2. Web App API 路由：doGet / doPost
// ============================================================================

/**
 * HTTP GET 入口（?action=getAllData 或 ?action=ping）
 */
function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    const action = String(params.action || 'getAllData').trim();
    const callback = params.callback ? String(params.callback).trim() : '';

    if (action === 'ping') {
      return createJsonOutput_({
        ok: true,
        action: 'ping',
        syncedAt: getNowDateTimeString_(),
        timezone: TIMEZONE,
      }, callback);
    }

    if (action === 'getAllData') {
      const payload = getAllDiaryData_();
      return createJsonOutput_(payload, callback);
    }

    return createJsonOutput_({
      ok: false,
      error: `不支援的 GET action: ${action}`,
      syncedAt: getNowDateTimeString_(),
    }, callback);
  } catch (err) {
    return createJsonOutput_({
      ok: false,
      error: err.message,
      syncedAt: getNowDateTimeString_(),
    });
  }
}

/**
 * 一次性批次讀取 01_每日總結、02_碎片動態、03_AI回顧報告、04_斷捨離紀錄
 */
function getAllDiaryData_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('找不到綁定的 Google 試算表');

  const summarySheet = ss.getSheetByName(SHEET_NAMES.DAILY_SUMMARIES);
  const momentSheet = ss.getSheetByName(SHEET_NAMES.MOMENTS);
  const reviewSheet = ss.getSheetByName(SHEET_NAMES.AI_REVIEWS);
  const declutterSheet = ss.getSheetByName(SHEET_NAMES.DECLUTTERS);

  const dailySummaries = sortDailySummariesDesc_(
    summarySheet ? readSheetObjects_(summarySheet) : []
  );
  const moments = sortMomentsDesc_(
    momentSheet ? readSheetObjects_(momentSheet) : []
  );
  const aiReviews = sortAiReviewsDesc_(
    reviewSheet ? readSheetObjects_(reviewSheet) : []
  );
  const declutters = sortDecluttersDesc_(
    declutterSheet ? readSheetObjects_(declutterSheet) : []
  );

  return {
    ok: true,
    action: 'getAllData',
    syncedAt: getNowDateTimeString_(),
    dailySummaries,
    moments,
    aiReviews,
    declutters,
  };
}

/**
 * HTTP POST 入口：
 * - 前端請使用 Content-Type: text/plain;charset=utf-8 搭配 JSON.stringify(body) 避免 CORS 預檢
 * - 透過 LockService.getScriptLock() 防止並發寫入衝突
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) {
    return createJsonOutput_({
      ok: false,
      error: '系統正忙於處理寫入請求，請稍後再試。',
      syncedAt: getNowDateTimeString_(),
    });
  }

  try {
    const body = parsePostBody_(e);
    const action = String(body.action || body.operation || '').trim();
    const actionLower = action.toLowerCase();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) throw new Error('找不到綁定的 Google 試算表');

    let result;
    if (actionLower === 'savedailysummary') {
      result = handleSaveDailySummary_(ss, body);
    } else if (actionLower === 'deletedailysummary') {
      result = handleDeleteDailySummary_(ss, body);
    } else if (actionLower === 'savemoment') {
      result = handleSaveMoment_(ss, body);
    } else if (actionLower === 'deletemoment') {
      result = handleDeleteMoment_(ss, body);
    } else if (actionLower === 'saveaireview') {
      result = handleSaveAiReview_(ss, body);
    } else if (actionLower === 'deleteaireview') {
      result = handleDeleteAiReview_(ss, body);
    } else if (actionLower === 'savedeclutter') {
      result = handleSaveDeclutter_(ss, body);
    } else if (actionLower === 'deletedeclutter') {
      result = handleDeleteDeclutter_(ss, body);
    } else {
      throw new Error(`不支援的 POST action: ${action || '(空值)'}`);
    }

    SpreadsheetApp.flush();
    return createJsonOutput_({
      ok: true,
      action,
      syncedAt: getNowDateTimeString_(),
      ...result,
    });
  } catch (err) {
    return createJsonOutput_({
      ok: false,
      error: err.message,
      syncedAt: getNowDateTimeString_(),
    });
  } finally {
    lock.releaseLock();
  }
}


// ============================================================================
// 3. 六大寫入／刪除核心處理函式
// ============================================================================

/**
 * saveDailySummary：
 * - 依 date (YYYY-MM-DD) Upsert 寫入 01_每日總結
 * - 僅更新前端有明確傳入（!== undefined）的欄位，避免覆蓋既有的夢境或其他筆記
 * - 若有設定 appendDream: true，會將本次傳入的 dream 文字追加至既有 dream 尾端
 */
function handleSaveDailySummary_(ss, body) {
  const sheet = ensureSheetReady_(ss, SHEET_NAMES.DAILY_SUMMARIES);
  const input = extractPayloadData_(body);

  const dateStr = formatDateYMD_(input.date || body.date) || getTodayString_();
  const appendDream = isTruthyFlag_(body.appendDream) || isTruthyFlag_(input.appendDream);
  const nowStr = getNowDateTimeString_();

  const headers = getSheetHeaders_(sheet);
  const rows = readSheetObjects_(sheet);
  const existing = rows.find((r) => formatDateYMD_(r.date) === dateStr);

  if (existing) {
    const merged = Object.assign({}, existing);
    merged.date = dateStr;

    DAILY_SUMMARY_UPDATABLE_FIELDS.forEach((field) => {
      if (input[field] === undefined) return;
      if (field === 'dream' && appendDream) {
        const incomingDream = String(input.dream || '').trim();
        if (incomingDream) {
          merged.dream = mergeDreamText_(existing.dream, incomingDream);
        }
      } else {
        merged[field] = input[field] === null ? '' : input[field];
      }
    });

    merged.updatedAt = nowStr;
    const rowValues = headers.map((h) => (merged[h] !== undefined ? merged[h] : ''));
    applyRowTextFormats_(sheet, SHEET_NAMES.DAILY_SUMMARIES, existing._rowIndex);
    sheet.getRange(existing._rowIndex, 1, 1, headers.length).setValues([rowValues]);

    return {
      mode: 'updated',
      record: rowArrayToObject_(headers, rowValues, existing._rowIndex),
    };
  }

  const newRecord = { date: dateStr, updatedAt: nowStr };
  DAILY_SUMMARY_UPDATABLE_FIELDS.forEach((field) => {
    newRecord[field] = input[field] !== undefined && input[field] !== null ? input[field] : '';
  });

  const nextRow = rows.length > 0 ? rows[rows.length - 1]._rowIndex + 1 : 2;
  const rowValues = headers.map((h) => (newRecord[h] !== undefined ? newRecord[h] : ''));
  applyRowTextFormats_(sheet, SHEET_NAMES.DAILY_SUMMARIES, nextRow);
  sheet.getRange(nextRow, 1, 1, headers.length).setValues([rowValues]);

  return {
    mode: 'created',
    record: rowArrayToObject_(headers, rowValues, nextRow),
  };
}

/**
 * deleteDailySummary：刪除指定 date 的每日總結
 */
function handleDeleteDailySummary_(ss, body) {
  const sheet = ensureSheetReady_(ss, SHEET_NAMES.DAILY_SUMMARIES);
  const input = extractPayloadData_(body);
  const targetDate = formatDateYMD_(body.date || input.date);
  if (!targetDate) throw new Error('deleteDailySummary 缺少有效的 date (YYYY-MM-DD)');

  const rows = readSheetObjects_(sheet);
  const hit = rows.find((r) => formatDateYMD_(r.date) === targetDate);
  if (!hit) throw new Error(`找不到日期為 ${targetDate} 的每日總結`);

  sheet.deleteRow(hit._rowIndex);
  return { deletedDate: targetDate, deletedRowIndex: hit._rowIndex };
}

/**
 * saveMoment：
 * - 新增或更新單筆碎片動態至 02_碎片動態
 * - 若未明確傳入 tags，會自動從 content 萃取 #標籤 / #人名（逗號分隔）
 * - 支援 photoBase64 上傳至 Google Drive、替換照片或 removePhoto 清除舊圖
 * - 若 isDream === true 且同步旗標（syncDreamToSummary / syncToSummary / syncDream）為 true，
 *   自動將該夢境文字追加寫入該日 01_每日總結 的 dream 欄位（若當日尚無總結列則自動建立）
 */
function handleSaveMoment_(ss, body) {
  const sheet = ensureSheetReady_(ss, SHEET_NAMES.MOMENTS);
  const input = extractPayloadData_(body);

  const entryIdInput = String(body.entryId || input.entryId || body.id || '').trim();
  const nowStr = getNowDateTimeString_();
  const headers = getSheetHeaders_(sheet);
  const rows = readSheetObjects_(sheet);
  const existing = entryIdInput ? rows.find((r) => String(r.entryId || '').trim() === entryIdInput) : null;

  const photoBase64 = String(input.photoBase64 || body.photoBase64 || '').trim();
  const removePhoto = isTruthyFlag_(body.removePhoto) || isTruthyFlag_(input.removePhoto);
  const prevPhotoUrl = existing ? String(existing.photoUrl || '').trim() : '';
  const prevPhotoFileId = existing ? String(existing.photoFileId || '').trim() : '';
  const effectiveExistingPhotoUrl = removePhoto ? '' : prevPhotoUrl;

  const content = input.content !== undefined
    ? String(input.content || '').trim()
    : (existing ? String(existing.content || '').trim() : '');
  if (!content && !photoBase64 && !effectiveExistingPhotoUrl) {
    throw new Error('碎片動態內容 (content) 不可為空');
  }

  const dateStr = formatDateYMD_(input.date || body.date)
    || (existing ? formatDateYMD_(existing.date) : '')
    || getTodayString_();
  const timeStr = formatTimeHM_(input.time || body.time)
    || (existing ? formatTimeHM_(existing.time) : '')
    || getNowTimeString_();

  const tagsStr = input.tags !== undefined
    ? normalizeTags_(input.tags)
    : (existing && input.content === undefined ? normalizeTags_(existing.tags) : extractHashtags_(content));

  const isDream = input.isDream !== undefined
    ? isTruthyFlag_(input.isDream)
    : (existing ? isTruthyFlag_(existing.isDream) : false);

  const finalId = existing ? existing.entryId : (entryIdInput || generateId_('M'));

  let photoUrl = prevPhotoUrl;
  let photoFileId = prevPhotoFileId;
  let oldFileIdToTrash = '';

  if (photoBase64) {
    const uploaded = saveBase64ImageToDrive(photoBase64, `moment_${dateStr}_${finalId}.jpg`);
    photoUrl = uploaded.photoUrl;
    photoFileId = uploaded.fileId;
    if (prevPhotoFileId && prevPhotoFileId !== photoFileId) {
      oldFileIdToTrash = prevPhotoFileId;
    }
  } else if (removePhoto) {
    photoUrl = '';
    photoFileId = '';
    if (prevPhotoFileId) {
      oldFileIdToTrash = prevPhotoFileId;
    }
  } else if (!existing) {
    photoUrl = input.photoUrl !== undefined ? String(input.photoUrl || '').trim() : '';
    photoFileId = input.photoFileId !== undefined ? String(input.photoFileId || '').trim() : '';
  }

  let mode;
  let targetRow;
  let finalRecord;

  if (existing) {
    mode = 'updated';
    targetRow = existing._rowIndex;
    finalRecord = {
      entryId: finalId,
      date: dateStr,
      time: timeStr,
      content,
      tags: tagsStr,
      isDream,
      createdAt: existing.createdAt || nowStr,
      updatedAt: nowStr,
      photoUrl,
      photoFileId,
    };
  } else {
    mode = 'created';
    targetRow = rows.length > 0 ? rows[rows.length - 1]._rowIndex + 1 : 2;
    finalRecord = {
      entryId: finalId,
      date: dateStr,
      time: timeStr,
      content,
      tags: tagsStr,
      isDream,
      createdAt: nowStr,
      updatedAt: nowStr,
      photoUrl,
      photoFileId,
    };
  }

  const rowValues = headers.map((h) => (finalRecord[h] !== undefined ? finalRecord[h] : ''));
  applyRowTextFormats_(sheet, SHEET_NAMES.MOMENTS, targetRow);
  sheet.getRange(targetRow, 1, 1, headers.length).setValues([rowValues]);

  // 試算表寫入成功後才安全清理舊雲端圖片，避免寫入失敗造成舊圖遺失
  if (oldFileIdToTrash) {
    trashDriveFileSafe(oldFileIdToTrash);
  }

  // 若為夢境動態且要求同步至當日睡前總結卡 dream 欄位，自動追加（不覆蓋既有夢境）
  const shouldSyncDream = isDream && (
    isTruthyFlag_(body.syncDreamToSummary) ||
    isTruthyFlag_(input.syncDreamToSummary) ||
    isTruthyFlag_(body.syncToSummary) ||
    isTruthyFlag_(input.syncToSummary) ||
    isTruthyFlag_(body.syncDream) ||
    isTruthyFlag_(input.syncDream)
  );

  let syncedSummary = null;
  if (shouldSyncDream && content) {
    const dreamLine = `[${timeStr}] ${content}`;
    syncedSummary = appendDreamToDailySummary_(ss, dateStr, dreamLine, nowStr);
  }

  return {
    mode,
    record: rowArrayToObject_(headers, rowValues, targetRow),
    syncedDreamToSummary: Boolean(shouldSyncDream && content),
    dailySummaryRecord: syncedSummary,
  };
}

/**
 * 將夢境碎片追加寫入 01_每日總結 指定日期之 dream 欄位
 */
function appendDreamToDailySummary_(ss, dateStr, dreamEntryText, nowStr) {
  const sheet = ensureSheetReady_(ss, SHEET_NAMES.DAILY_SUMMARIES);
  const headers = getSheetHeaders_(sheet);
  const rows = readSheetObjects_(sheet);
  const existing = rows.find((r) => formatDateYMD_(r.date) === dateStr);

  if (existing) {
    const mergedDream = mergeDreamText_(existing.dream, dreamEntryText);
    const updated = Object.assign({}, existing, {
      date: dateStr,
      dream: mergedDream,
      updatedAt: nowStr,
    });
    const rowValues = headers.map((h) => (updated[h] !== undefined ? updated[h] : ''));
    applyRowTextFormats_(sheet, SHEET_NAMES.DAILY_SUMMARIES, existing._rowIndex);
    sheet.getRange(existing._rowIndex, 1, 1, headers.length).setValues([rowValues]);
    return rowArrayToObject_(headers, rowValues, existing._rowIndex);
  }

  const newRecord = {
    date: dateStr,
    mood: '',
    highlights: '',
    events: '',
    tomorrowTop1: '',
    dream: dreamEntryText,
    stressors: '',
    ideasQuotes: '',
    improvements: '',
    updatedAt: nowStr,
  };
  const nextRow = rows.length > 0 ? rows[rows.length - 1]._rowIndex + 1 : 2;
  const rowValues = headers.map((h) => (newRecord[h] !== undefined ? newRecord[h] : ''));
  applyRowTextFormats_(sheet, SHEET_NAMES.DAILY_SUMMARIES, nextRow);
  sheet.getRange(nextRow, 1, 1, headers.length).setValues([rowValues]);
  return rowArrayToObject_(headers, rowValues, nextRow);
}

/**
 * deleteMoment：刪除指定 entryId 的碎片動態，並一併安全清理雲端照片
 */
function handleDeleteMoment_(ss, body) {
  const sheet = ensureSheetReady_(ss, SHEET_NAMES.MOMENTS);
  const input = extractPayloadData_(body);
  const targetId = String(body.entryId || input.entryId || body.id || '').trim();
  if (!targetId) throw new Error('deleteMoment 缺少 entryId');

  const rows = readSheetObjects_(sheet);
  const hit = rows.find((r) => String(r.entryId || '').trim() === targetId);
  if (!hit) throw new Error(`找不到 entryId 為 ${targetId} 的碎片動態`);

  const oldFileId = String(hit.photoFileId || '').trim();
  sheet.deleteRow(hit._rowIndex);
  if (oldFileId) {
    trashDriveFileSafe(oldFileId);
  }
  return {
    deletedEntryId: targetId,
    deletedRowIndex: hit._rowIndex,
    trashedPhotoFileId: oldFileId || '',
  };
}

/**
 * saveDeclutter：
 * - 新增或更新單筆斷捨離紀錄至 04_斷捨離紀錄
 * - 支援 photoBase64 上傳至 Google Drive、替換照片或 removePhoto 清除舊圖
 */
function handleSaveDeclutter_(ss, body) {
  const sheet = ensureSheetReady_(ss, SHEET_NAMES.DECLUTTERS);
  const input = extractPayloadData_(body);

  const itemIdInput = String(body.itemId || input.itemId || body.id || '').trim();
  const nowStr = getNowDateTimeString_();
  const headers = getSheetHeaders_(sheet);
  const rows = readSheetObjects_(sheet);
  const existing = itemIdInput ? rows.find((r) => String(r.itemId || '').trim() === itemIdInput) : null;

  const itemName = input.itemName !== undefined
    ? String(input.itemName || '').trim()
    : (existing ? String(existing.itemName || '').trim() : '');
  if (!itemName) throw new Error('斷捨離物品名稱 (itemName) 不可為空');

  const dateStr = formatDateYMD_(input.date || body.date)
    || (existing ? formatDateYMD_(existing.date) : '')
    || getTodayString_();

  const category = input.category !== undefined
    ? (String(input.category || '').trim() || '其他')
    : (existing ? (String(existing.category || '').trim() || '其他') : '其他');

  const disposal = input.disposal !== undefined
    ? (String(input.disposal || '').trim() || '丟棄')
    : (existing ? (String(existing.disposal || '').trim() || '丟棄') : '丟棄');

  const rawAmount = input.recoveredAmount !== undefined
    ? input.recoveredAmount
    : (existing ? existing.recoveredAmount : 0);
  const parsedAmount = Number(rawAmount);
  const recoveredAmount = disposal === '二手賣出' && Number.isFinite(parsedAmount)
    ? Math.max(0, parsedAmount)
    : 0;

  const thought = input.thought !== undefined
    ? String(input.thought || '').trim()
    : (existing ? String(existing.thought || '').trim() : '');

  const finalId = existing ? existing.itemId : (itemIdInput || generateId_('D'));
  const photoBase64 = String(input.photoBase64 || body.photoBase64 || '').trim();
  const removePhoto = isTruthyFlag_(body.removePhoto) || isTruthyFlag_(input.removePhoto);
  const prevPhotoUrl = existing ? String(existing.photoUrl || '').trim() : '';
  const prevPhotoFileId = existing ? String(existing.photoFileId || '').trim() : '';

  let photoUrl = prevPhotoUrl;
  let photoFileId = prevPhotoFileId;
  let oldFileIdToTrash = '';

  if (photoBase64) {
    const uploaded = saveBase64ImageToDrive(photoBase64, `declutter_${dateStr}_${finalId}.jpg`);
    photoUrl = uploaded.photoUrl;
    photoFileId = uploaded.fileId;
    if (prevPhotoFileId && prevPhotoFileId !== photoFileId) {
      oldFileIdToTrash = prevPhotoFileId;
    }
  } else if (removePhoto) {
    photoUrl = '';
    photoFileId = '';
    if (prevPhotoFileId) {
      oldFileIdToTrash = prevPhotoFileId;
    }
  } else if (!existing) {
    photoUrl = input.photoUrl !== undefined ? String(input.photoUrl || '').trim() : '';
    photoFileId = input.photoFileId !== undefined ? String(input.photoFileId || '').trim() : '';
  }

  let mode;
  let targetRow;
  let finalRecord;

  if (existing) {
    mode = 'updated';
    targetRow = existing._rowIndex;
    finalRecord = {
      itemId: finalId,
      date: dateStr,
      itemName,
      category,
      disposal,
      recoveredAmount,
      thought,
      photoUrl,
      photoFileId,
      createdAt: existing.createdAt || nowStr,
      updatedAt: nowStr,
    };
  } else {
    mode = 'created';
    targetRow = rows.length > 0 ? rows[rows.length - 1]._rowIndex + 1 : 2;
    finalRecord = {
      itemId: finalId,
      date: dateStr,
      itemName,
      category,
      disposal,
      recoveredAmount,
      thought,
      photoUrl,
      photoFileId,
      createdAt: nowStr,
      updatedAt: nowStr,
    };
  }

  const rowValues = headers.map((h) => (finalRecord[h] !== undefined ? finalRecord[h] : ''));
  applyRowTextFormats_(sheet, SHEET_NAMES.DECLUTTERS, targetRow);
  sheet.getRange(targetRow, 1, 1, headers.length).setValues([rowValues]);

  // 試算表寫入成功後才安全清理舊雲端圖片
  if (oldFileIdToTrash) {
    trashDriveFileSafe(oldFileIdToTrash);
  }

  return {
    mode,
    record: rowArrayToObject_(headers, rowValues, targetRow),
  };
}

/**
 * deleteDeclutter：刪除指定 itemId 的斷捨離紀錄，並一併安全清理雲端照片
 */
function handleDeleteDeclutter_(ss, body) {
  const sheet = ensureSheetReady_(ss, SHEET_NAMES.DECLUTTERS);
  const input = extractPayloadData_(body);
  const targetId = String(body.itemId || input.itemId || body.id || '').trim();
  if (!targetId) throw new Error('deleteDeclutter 缺少 itemId');

  const rows = readSheetObjects_(sheet);
  const hit = rows.find((r) => String(r.itemId || '').trim() === targetId);
  if (!hit) throw new Error(`找不到 itemId 為 ${targetId} 的斷捨離紀錄`);

  const oldFileId = String(hit.photoFileId || '').trim();
  sheet.deleteRow(hit._rowIndex);
  if (oldFileId) {
    trashDriveFileSafe(oldFileId);
  }
  return {
    deletedItemId: targetId,
    deletedRowIndex: hit._rowIndex,
    trashedPhotoFileId: oldFileId || '',
  };
}

/**
 * saveAiReview：新增或更新每週／每月 AI 回顧報告至 03_AI回顧報告
 */
function handleSaveAiReview_(ss, body) {
  const sheet = ensureSheetReady_(ss, SHEET_NAMES.AI_REVIEWS);
  const input = extractPayloadData_(body);

  const reviewIdInput = String(body.reviewId || input.reviewId || body.id || '').trim();
  const periodType = String(input.periodType || body.periodType || 'weekly').trim().toLowerCase();
  if (periodType !== 'weekly' && periodType !== 'monthly') {
    throw new Error(`periodType 必須為 'weekly' 或 'monthly'，收到: ${periodType}`);
  }

  const summaryContent = String(input.summaryContent || body.summaryContent || '').trim();
  if (!summaryContent) throw new Error('AI 回顧內容 (summaryContent) 不可為空');

  const periodLabel = String(input.periodLabel || body.periodLabel || '').trim();
  const dateRange = String(input.dateRange || body.dateRange || '').trim();
  const nowStr = getNowDateTimeString_();

  const headers = getSheetHeaders_(sheet);
  const rows = readSheetObjects_(sheet);
  const existing = reviewIdInput
    ? rows.find((r) => String(r.reviewId || '').trim() === reviewIdInput)
    : null;

  let mode;
  let targetRow;
  let finalRecord;

  if (existing) {
    mode = 'updated';
    targetRow = existing._rowIndex;
    finalRecord = {
      reviewId: existing.reviewId,
      periodType,
      periodLabel: periodLabel || existing.periodLabel || '',
      dateRange: dateRange || existing.dateRange || '',
      summaryContent,
      createdAt: existing.createdAt || nowStr,
    };
  } else {
    mode = 'created';
    targetRow = rows.length > 0 ? rows[rows.length - 1]._rowIndex + 1 : 2;
    finalRecord = {
      reviewId: reviewIdInput || generateId_('R'),
      periodType,
      periodLabel,
      dateRange,
      summaryContent,
      createdAt: nowStr,
    };
  }

  const rowValues = headers.map((h) => (finalRecord[h] !== undefined ? finalRecord[h] : ''));
  applyRowTextFormats_(sheet, SHEET_NAMES.AI_REVIEWS, targetRow);
  sheet.getRange(targetRow, 1, 1, headers.length).setValues([rowValues]);

  return {
    mode,
    record: rowArrayToObject_(headers, rowValues, targetRow),
  };
}

/**
 * deleteAiReview：刪除指定 reviewId 的 AI 回顧報告
 */
function handleDeleteAiReview_(ss, body) {
  const sheet = ensureSheetReady_(ss, SHEET_NAMES.AI_REVIEWS);
  const input = extractPayloadData_(body);
  const targetId = String(body.reviewId || input.reviewId || body.id || '').trim();
  if (!targetId) throw new Error('deleteAiReview 缺少 reviewId');

  const rows = readSheetObjects_(sheet);
  const hit = rows.find((r) => String(r.reviewId || '').trim() === targetId);
  if (!hit) throw new Error(`找不到 reviewId 為 ${targetId} 的 AI 回顧報告`);

  sheet.deleteRow(hit._rowIndex);
  return { deletedReviewId: targetId, deletedRowIndex: hit._rowIndex };
}


// ============================================================================
// 4. Google Drive 照片儲存與清理輔助函式
// ============================================================================

/**
 * 取得或建立根目錄下的「日記與斷捨離照片」資料夾
 */
function getOrCreatePhotoFolder_() {
  const root = DriveApp.getRootFolder();
  const folders = root.getFoldersByName(DRIVE_PHOTO_FOLDER_NAME);
  if (folders.hasNext()) {
    return folders.next();
  }
  return root.createFolder(DRIVE_PHOTO_FOLDER_NAME);
}

/**
 * 將前端傳入的壓縮後 JPEG Base64 存入 Google Drive，回傳 { fileId, photoUrl }
 * photoUrl 使用防破圖格式：https://lh3.googleusercontent.com/d/${fileId}=w1000
 */
function saveBase64ImageToDrive(base64Data, fileName) {
  const raw = String(base64Data || '').trim();
  if (!raw) {
    throw new Error('圖片 Base64 資料不可為空');
  }

  let mimeType = 'image/jpeg';
  let pureBase64 = raw;
  const dataUrlMatch = raw.match(/^data:([^;]+);base64,([\s\S]+)$/i);
  if (dataUrlMatch) {
    mimeType = String(dataUrlMatch[1] || 'image/jpeg').trim();
    pureBase64 = dataUrlMatch[2];
  }
  pureBase64 = pureBase64.replace(/\s+/g, '');
  if (!pureBase64) {
    throw new Error('圖片 Base64 內容解析後為空');
  }

  const bytes = Utilities.base64Decode(pureBase64);
  if (!bytes || bytes.length === 0) {
    throw new Error('圖片解碼失敗，請重新選擇圖片');
  }

  let safeFileName = String(fileName || '').trim() || `diary_photo_${Date.now()}.jpg`;
  if (!/\.[a-zA-Z0-9]{2,5}$/.test(safeFileName)) {
    safeFileName += '.jpg';
  }

  const folder = getOrCreatePhotoFolder_();
  const blob = Utilities.newBlob(bytes, mimeType, safeFileName);
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  const fileId = file.getId();
  return {
    fileId,
    photoUrl: `https://lh3.googleusercontent.com/d/${fileId}=w1000`,
  };
}

/**
 * 安全將舊圖片移至 Google Drive 垃圾桶；若檔案不存在或已刪除則略過不報錯
 */
function trashDriveFileSafe(fileId) {
  const id = String(fileId || '').trim();
  if (!id) return false;
  try {
    DriveApp.getFileById(id).setTrashed(true);
    return true;
  } catch (err) {
    Logger.log(`trashDriveFileSafe 略過 fileId=${id}: ${err.message}`);
    return false;
  }
}


// ============================================================================
// 5. 工作表讀寫與格式輔助函式
// ============================================================================

function ensureSheetReady_(ss, sheetName) {
  const sheet = ss.getSheetByName(sheetName) || ss.insertSheet(sheetName);
  ensureSheetColumnsSafely_(sheet, HEADERS[sheetName]);
  sheet.setFrozenRows(1);
  return sheet;
}

function getSheetHeaders_(sheet) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const raw = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const headers = [];
  for (let i = 0; i < raw.length; i++) {
    const h = String(raw[i] || '').trim();
    if (h) headers.push(h);
    else break;
  }
  return headers;
}

function getHeaderMap_(sheet) {
  const headers = getSheetHeaders_(sheet);
  const map = {};
  headers.forEach((h, idx) => { map[h] = idx; });
  return map;
}

function readSheetObjects_(sheet) {
  if (!sheet) return [];
  const headers = getSheetHeaders_(sheet);
  if (headers.length === 0) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const raw = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const result = [];
  for (let i = 0; i < raw.length; i++) {
    const row = raw[i];
    let hasContent = false;
    for (let c = 0; c < headers.length; c++) {
      if (row[c] !== '' && row[c] !== null && row[c] !== undefined) {
        hasContent = true;
        break;
      }
    }
    if (hasContent) {
      result.push(rowArrayToObject_(headers, row, i + 2));
    }
  }
  return result;
}

function rowArrayToObject_(headers, values, rowIndex) {
  const obj = { _rowIndex: rowIndex };
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    let val = values[i];
    if (val instanceof Date) {
      if (h === 'date') {
        val = Utilities.formatDate(val, TIMEZONE, 'yyyy-MM-dd');
      } else if (h === 'time') {
        val = Utilities.formatDate(val, TIMEZONE, 'HH:mm');
      } else {
        val = Utilities.formatDate(val, TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
      }
    }
    if (h === 'isDream') {
      val = isTruthyFlag_(val);
    }
    if (h === 'recoveredAmount') {
      const n = Number(val);
      val = Number.isFinite(n) ? n : 0;
    }
    obj[h] = val;
  }
  return obj;
}

function applyRowTextFormats_(sheet, sheetName, rowIndex) {
  const colMap = getHeaderMap_(sheet);
  const textCols = TEXT_FORMAT_COLUMNS[sheetName] || [];
  textCols.forEach((colName) => {
    if (colMap[colName] !== undefined) {
      sheet.getRange(rowIndex, colMap[colName] + 1).setNumberFormat('@');
    }
  });
}


// ============================================================================
// 5. 資料正規化、排序與工具函式
// ============================================================================

function parsePostBody_(e) {
  if (e && e.postData && e.postData.contents) {
    return JSON.parse(e.postData.contents);
  }
  if (e && e.parameter && e.parameter.payload) {
    return JSON.parse(e.parameter.payload);
  }
  throw new Error('POST 請求缺少 JSON body 內容');
}

function extractPayloadData_(body) {
  if (body && body.data && typeof body.data === 'object' && !Array.isArray(body.data)) {
    return body.data;
  }
  return body || {};
}

function createJsonOutput_(obj, callback) {
  const jsonText = JSON.stringify(obj);
  if (callback && /^[a-zA-Z0-9_.$]+$/.test(callback)) {
    return ContentService
      .createTextOutput(`${callback}(${jsonText})`)
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService
    .createTextOutput(jsonText)
    .setMimeType(ContentService.MimeType.JSON);
}

function generateId_(prefix) {
  const datePart = Utilities.formatDate(new Date(), TIMEZONE, 'yyyyMMdd');
  const randPart = Utilities.getUuid().slice(0, 6).toUpperCase();
  return `${prefix}-${datePart}-${randPart}`;
}

function getTodayString_() {
  return Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
}

function getNowTimeString_() {
  return Utilities.formatDate(new Date(), TIMEZONE, 'HH:mm');
}

function getNowDateTimeString_() {
  return Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
}

function pad2_(n) {
  return n < 10 ? '0' + n : String(n);
}

function formatDateYMD_(val) {
  if (!val) return '';
  if (val instanceof Date) return Utilities.formatDate(val, TIMEZONE, 'yyyy-MM-dd');
  const str = String(val).trim().replace(/\//g, '-');
  const match = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!match) return '';
  return `${match[1]}-${pad2_(Number(match[2]))}-${pad2_(Number(match[3]))}`;
}

function formatTimeHM_(val) {
  if (!val) return '';
  if (val instanceof Date) return Utilities.formatDate(val, TIMEZONE, 'HH:mm');
  const str = String(val).trim();
  const match = str.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return '';
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  return `${pad2_(hh)}:${pad2_(mm)}`;
}

function normalizeTags_(rawTags) {
  let list = [];
  if (Array.isArray(rawTags)) {
    list = rawTags;
  } else if (rawTags !== null && rawTags !== undefined) {
    list = String(rawTags).split(/[,，、\s]+/);
  }
  const seen = {};
  const result = [];
  for (let i = 0; i < list.length; i++) {
    const cleaned = String(list[i] || '').trim().replace(/^#+/, '');
    if (cleaned && !seen[cleaned]) {
      seen[cleaned] = true;
      result.push(cleaned);
    }
  }
  return result.join(', ');
}

function extractHashtags_(content) {
  if (!content) return '';
  const regex = /#([^\s#.,，。、!！?？:：;；()（）[\]【】「」]+)/g;
  const seen = {};
  const tags = [];
  let match;
  while ((match = regex.exec(String(content))) !== null) {
    const tag = String(match[1] || '').trim();
    if (tag && !seen[tag]) {
      seen[tag] = true;
      tags.push(tag);
    }
  }
  return tags.join(', ');
}

function mergeDreamText_(existingDream, incomingDream) {
  const prev = String(existingDream || '').trim();
  const next = String(incomingDream || '').trim();
  if (!prev) return next;
  if (!next) return prev;
  const existingLines = prev.split(/\r?\n/).map((line) => line.trim());
  if (existingLines.indexOf(next) !== -1) return prev;
  return `${prev}\n${next}`;
}

function isTruthyFlag_(val) {
  if (val === true || val === 1) return true;
  if (val === false || val === 0 || val === null || val === undefined) return false;
  const s = String(val).trim().toUpperCase();
  return s === 'TRUE' || s === '1' || s === 'Y' || s === 'YES' || s === '是';
}

function sortDailySummariesDesc_(list) {
  return (list || []).slice().sort((a, b) => {
    const da = formatDateYMD_(a.date) || String(a.date || '');
    const db = formatDateYMD_(b.date) || String(b.date || '');
    if (da !== db) return db > da ? 1 : -1;
    const ua = String(a.updatedAt || '');
    const ub = String(b.updatedAt || '');
    if (ua !== ub) return ub > ua ? 1 : -1;
    return (b._rowIndex || 0) - (a._rowIndex || 0);
  });
}

function sortMomentsDesc_(list) {
  return (list || []).slice().sort((a, b) => {
    const da = formatDateYMD_(a.date) || String(a.date || '');
    const db = formatDateYMD_(b.date) || String(b.date || '');
    if (da !== db) return db > da ? 1 : -1;
    const ta = formatTimeHM_(a.time) || String(a.time || '');
    const tb = formatTimeHM_(b.time) || String(b.time || '');
    if (ta !== tb) return tb > ta ? 1 : -1;
    const ca = String(a.createdAt || '');
    const cb = String(b.createdAt || '');
    if (ca !== cb) return cb > ca ? 1 : -1;
    return (b._rowIndex || 0) - (a._rowIndex || 0);
  });
}

function sortAiReviewsDesc_(list) {
  return (list || []).slice().sort((a, b) => {
    const ca = String(a.createdAt || '');
    const cb = String(b.createdAt || '');
    if (ca !== cb) return cb > ca ? 1 : -1;
    const la = String(a.periodLabel || '');
    const lb = String(b.periodLabel || '');
    if (la !== lb) return lb > la ? 1 : -1;
    return (b._rowIndex || 0) - (a._rowIndex || 0);
  });
}

function sortDecluttersDesc_(list) {
  return (list || []).slice().sort((a, b) => {
    const da = formatDateYMD_(a.date) || String(a.date || '');
    const db = formatDateYMD_(b.date) || String(b.date || '');
    if (da !== db) return db > da ? 1 : -1;
    const ca = String(a.createdAt || '');
    const cb = String(b.createdAt || '');
    if (ca !== cb) return cb > ca ? 1 : -1;
    return (b._rowIndex || 0) - (a._rowIndex || 0);
  });
}
