import { ArchiveError } from './archive.js';
import { walkZip } from './zip.js';

// 全部筆記的備份 .inkbackup，第 1 版。完整的格式說明在三星版的 LibraryBackup.kt，已經發布，不可修改，只能新增版本。
//
// 沒有壓縮的 ZIP，依序是 backup.json、notebooks/1.inknote…、templates/1.inknote…。備份時讀不出來的沒有項目，數字也空著。

export const BACKUP_EXTENSION = 'inkbackup';
export const INDEX_ENTRY = 'backup.json';
const APP_NAME = 'InkNote';
const BACKUP_VERSION = 1;
/** 只是避免損毀或惡意的檔案用光記憶體。 */
const MAX_INDEX_BYTES = 32 * 1024 * 1024;

export const notebookEntry = (index) => `notebooks/${index + 1}.inknote`;
export const templateEntry = (index) => `templates/${index + 1}.inknote`;

function check(condition, message) {
  if (!condition) throw new Error(message);
}
const isIndex = (value, length) => Number.isInteger(value) && value >= 0 && value < length;
const string = (value) => { check(typeof value === 'string', '不是文字'); return value; };
const time = (value) => { check(Number.isSafeInteger(value), '時間不正確'); return value; };
const list = (value) => { check(Array.isArray(value), '不是清單'); return value; };

/**
 * @typedef {object} BackupIndex
 * @property {number} createdAt
 * @property {{name: string, createdAt: number, color: string|null, parent: number|null}[]} folders parent 是第幾項，一定比自己前面。
 * @property {{name: string, folder: number|null, isFavorite: boolean, bookmarks: number[]}[]} notebooks bookmarks 是第幾頁。
 * @property {string[]} templates 名稱。
 */

/** @param {BackupIndex} index 沒有的欄位不寫出來。 */
export const indexBytes = ({ createdAt, folders, notebooks, templates }) => new TextEncoder().encode(JSON.stringify({
  app: APP_NAME,
  backupVersion: BACKUP_VERSION,
  createdAt,
  folders: folders.map(({ name, createdAt: at, color, parent }) => ({ name, createdAt: at, ...(color && { color }), ...(parent !== null && { parent }) })),
  notebooks: notebooks.map(({ name, folder, isFavorite, bookmarks }) => ({
    name, ...(folder !== null && { folder }), ...(isFavorite && { favorite: true }), ...(bookmarks.length > 0 && { bookmarks }),
  })),
  templates: templates.map((name) => ({ name })),
}));

/** @returns {BackupIndex} 內容不正確或由較新的版本產生時丟出 ArchiveError。 */
export function parseIndex(text) {
  try {
    const json = JSON.parse(text);
    check(json.app === APP_NAME, '不是 InkNote 的備份');
    check(Number.isInteger(json.backupVersion), '沒有版本');
    // 先看版本，較新的檔案其他部分可能完全不同。
    if (json.backupVersion > BACKUP_VERSION) throw new ArchiveError('newer');
    const folders = list(json.folders).map(({ name, createdAt, color, parent = null }, i) => {
      check(parent === null || isIndex(parent, i), '上一層資料夾不正確');
      return { name: string(name), createdAt: time(createdAt), color: color ? string(color) : null, parent };
    });
    return {
      createdAt: time(json.createdAt),
      folders,
      notebooks: list(json.notebooks).map(({ name, folder = null, favorite, bookmarks = [] }) => {
        check(folder === null || isIndex(folder, folders.length), '資料夾不正確');
        return { name: string(name), folder, isFavorite: favorite === true, bookmarks: list(bookmarks) };
      }),
      templates: list(json.templates).map(({ name }) => string(name)),
    };
  } catch (error) {
    throw error instanceof ArchiveError ? error : new ArchiveError('damaged', error);
  }
}

/** 裡面（包含子資料夾）有筆記的資料夾是第幾項。 */
export function foldersWithNotebooks({ folders, notebooks }) {
  const found = new Set();
  for (let { folder } of notebooks) for (; folder !== null; folder = folders[folder].parent) found.add(folder);
  return found;
}

/** 看內容判斷，使用者可能改過檔名。 */
export async function isBackup(blob) {
  const head = await blob.slice(0, 30 + INDEX_ENTRY.length).text();
  return head.startsWith('PK\x03\x04') && head.endsWith(INDEX_ENTRY);
}

/**
 * 打開備份檔。entries 接著依序交出其他項目，見 walkZip。
 *
 * @returns {Promise<{index: BackupIndex, entries: AsyncGenerator<{name: string, content: Blob|null}>}>}
 */
export async function openBackup(blob) {
  const entries = walkZip(blob);
  try {
    const { value: first } = await entries.next();
    check(first?.name === INDEX_ENTRY && first.content && first.content.size <= MAX_INDEX_BYTES, `缺少 ${INDEX_ENTRY}`);
    return { index: parseIndex(await first.content.text()), entries };
  } catch (error) {
    // 讀不到檔案本身（例如還在 iCloud）不是損毀。
    if (error instanceof ArchiveError || isUnreadable(error)) throw error;
    throw new ArchiveError('damaged', error);
  }
}

export const isUnreadable = (error) => ['NotReadableError', 'NotFoundError'].includes(error?.name);
