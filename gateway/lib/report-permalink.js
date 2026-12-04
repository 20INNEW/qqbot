// 公开报告的规范地址（#1672）。publicId 就是 src/dashboard/digest-core.ts 的 reportKey：
// 日报 daily-<结束日>，周报 weekly-<开始日>-<结束日>。这里不读请求，只认这个形状。
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const REPORT_PUBLIC_ID = /^(?:daily-\d{4}-\d{2}-\d{2}|weekly-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2})$/;

/** `/reports/<publicId>` 里的 publicId；形状不对是空串。 */
export function parseReportPath(pathname) {
  const match = /^\/reports\/(daily-\d{4}-\d{2}-\d{2}|weekly-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2})$/.exec(pathname);
  return match ? match[1] : "";
}

/** 规范路径。publicId 形状不对是空串，调用方不要拿它去跳转。 */
export function reportPath(publicId) {
  return REPORT_PUBLIC_ID.test(publicId) ? `/reports/${publicId}` : "";
}

/**
 * 一条公开报告的 publicId。接口已经给了合法的 `publicId` 就用它；
 * 没有时按 reportKey 从窗口算出（日报用 `to`，没有则用 `date`）。算不出是空串。
 */
export function reportPublicId(item) {
  if (typeof item?.publicId === "string" && REPORT_PUBLIC_ID.test(item.publicId)) return item.publicId;
  const to = DAY.test(item?.to) ? item.to : (DAY.test(item?.date) ? item.date : "");
  const from = DAY.test(item?.from) ? item.from : "";
  if (item?.kind === "daily" && to) return `daily-${to}`;
  if (item?.kind === "weekly" && from && to) return `weekly-${from}-${to}`;
  return "";
}
