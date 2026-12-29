// PDF 一頁的文字整理成可以顯示與搜尋的樣子（PdfPlainText.kt）。純計算。

/** 整理的規則改變時加一，以前讀好的文字才會重新讀取，見 text-cache.js。 */
export const RULES_VERSION = 1;

/** 從 U+2E80 起的部首補充字，標準的 NFKC 不會把它們換成一般的字。空格代表沒有對應或已經由 NFKC 處理。 */
const RADICALS =
  '　厂　　乙亻冂几刀刂卜㔾小小兀尣尢　巳幺彑彐忄㣺扌攵　旡日月歺　民氵氺灬爫爫丬牛犭王疋目示礻竹糹纟罓罒　　　羊　　耂肀聿月臼艹艹艹虎衤覀西见角角讠贝足车辶辶辶阝钅長镸长门阜阝雨青韦页风飞食飠飠饣首马骨鬼鱼鸟卤麦黄黾斉齐歯齿竜龙龜亀　';
const FIRST_RADICAL = 0x2E80;
/** 標準的 NFKC 會換成一般的字。 */
const isKangxi = (code) => code >= 0x2F00 && code <= 0x2FDF;

/** 與 Java 的空白相同：不含 U+FEFF，另外包含 U+001C 到 U+001F。 */
const BLANK = /[^\S\uFEFF]|[\x1C-\x1F]/;
/** 中文、日文與韓文，字與字之間沒有空格。沒有字時（開頭或結尾）也不需要間隔。 */
const needsNoSpace = (char) => !char || char.charCodeAt(0) >= FIRST_RADICAL;

/** 部首換成一般的字，中文跨行的詞接起來，其他空白合成一個空格。 */
export function plainText(raw) {
  let text = '', index = 0;
  while (index < raw.length) {
    if (BLANK.test(raw[index])) {
      let hasBreak = false;
      for (; index < raw.length && BLANK.test(raw[index]); index++) hasBreak ||= raw[index] === '\r' || raw[index] === '\n';
      if (!hasBreak || !(needsNoSpace(text.at(-1)) || needsNoSpace(raw[index]))) text += ' ';
      continue;
    }
    const code = raw.codePointAt(index), char = String.fromCodePoint(code), radical = RADICALS[code - FIRST_RADICAL];
    text += radical && radical !== '　' ? radical : isKangxi(code) ? char.normalize('NFKC') : char;
    index += char.length;
  }
  return text;
}
