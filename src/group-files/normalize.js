// Shared by the origin and the Worker (#701). PDF text often carries Kangxi radicals (U+2F00–U+2FDF)
// and CJK Radicals Supplement characters (U+2E80–U+2EFF) in place of the ordinary ideographs, so a
// search for the ordinary word misses. NFKC folds the Kangxi block; the supplement block has no
// compatibility mapping, so it is mapped here. Do not index or query un-normalized text.

// Radical-supplement character -> the everyday ideograph. Only unambiguous ones; the rest stay as is.
const PAIRS = "⺁厂⺂乙⺃乙⺄乙⺅人⺆冂⺇几⺈刀⺉刀⺊卜⺋卩⺌小⺍小⺎尢⺏尢⺐尢⺑尢⺒巳⺓幺⺔彐⺕彐⺖心⺗心⺘手⺙攴⺜日⺝月⺟母⺠民⺡水⺢水⺣火⺤爪⺥爪⺧牛⺨犬⺩玉⺫目⺬示⺭示⺮竹⺯糸⺰纟⺱网⺲网⺳网⺴网⺵网⺶羊⺷羊⺸羊⺹老⺼肉⺽臼⺾艹⺿艹⻀艹⻁虎⻂衣⻃西⻄西⻅见⻆角⻇角⻈讠⻉贝⻊足⻋车⻌辶⻍辶⻎辶⻏阝⻐钅⻑长⻒长⻓长⻔门⻕阝⻖阝⻗雨⻘青⻙韦⻚页⻛风⻜飞⻝食⻞食⻟食⻠饣⻡首⻢马⻣骨⻤鬼⻥鱼⻦鸟⻧盐⻨麦⻩黄⻪蛙⻫齐⻬齐⻭齿⻮齿⻯龙⻰龙⻱龟⻲龟⻳龟";
const chars = Array.from(PAIRS);
const RADICAL = new Map();
for (let i = 0; i + 1 < chars.length; i += 2) RADICAL.set(chars[i], chars[i + 1]);

/** NFKC, then the supplement-radical map. Empty and ordinary text come back unchanged. */
export function normalizeGroupFileText(text) {
  if (typeof text !== "string" || !text) return typeof text === "string" ? text : "";
  let out = text.normalize("NFKC");
  if (/[⺀-⻿]/.test(out)) out = out.replace(/[⺀-⻿]/g, (c) => RADICAL.get(c) ?? c);
  return out;
}
