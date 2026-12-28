// 儲存空間的狀態、匯出提醒，以及把檔案交給使用者。
const WEEK = 7 * 24 * 60 * 60 * 1000;

const attempt = async (action) => {
  try {
    return (await action()) ?? null;
  } catch {
    return null;
  }
};

/** 是否從主畫面打開。 */
export const isStandalone = () => navigator.standalone === true || globalThis.matchMedia?.('(display-mode: standalone)').matches === true;

/** iPad 與 iPhone。iPad 的 Safari 自稱是 Mac，但只有它能觸控。 */
export const isAppleTouch = () => /iPad|iPhone|iPod/.test(navigator.platform) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** 查不到的項目為 null。standalone 代表從主畫面打開。 */
export async function storageStatus() {
  const [persisted, estimate] = await Promise.all([
    attempt(() => navigator.storage.persisted()),
    attempt(() => navigator.storage.estimate()),
  ]);
  return {
    persisted,
    usage: estimate?.usage ?? null,
    quota: estimate?.quota ?? null,
    standalone: isStandalone(),
  };
}

/** 請系統不要自動清除筆記。回傳是否同意，不支援時為 false。 */
export const requestPersistence = async () => (await attempt(() => navigator.storage.persist())) === true;

/** 有還沒匯出的內容，而且從未匯出或已超過 7 天。只能看的筆記有原檔，已刪除的不提醒。 */
export function needsExport(notebook, now) {
  if (notebook.readOnly || notebook.deletedAt != null || notebook.revision === 0) return false;
  if (notebook.exportedAt == null) return true;
  return notebook.revision !== notebook.exportedRevision && now - notebook.exportedAt > WEEK;
}

/**
 * 把一個或好幾個檔案 { blob, name } 交給使用者。回傳 'shared'、'downloaded'，使用者取消時為 null。
 * 下載無法得知是否真的存好，只知道已交給瀏覽器。可以分享卻被系統拒絕時丟出原因，讓使用者再按一次。
 */
export async function saveFiles(items) {
  const files = items.map(({ blob, name }) => new File([blob], name, { type: blob.type || 'application/octet-stream' })), data = { files };
  if (navigator.canShare?.(data)) {
    try {
      await navigator.share(data);
      return 'shared';
    } catch (error) {
      if (error.name === 'AbortError') return null;
      throw error;
    }
  }
  files.forEach(download);
  return 'downloaded';
}

function download(file) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
