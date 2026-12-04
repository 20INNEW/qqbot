import { Type } from "typebox";
import type { HostTool, ToolFailure } from "./loop.js";
import type { MediaBucket } from "./turn-images.js";

/** Pure structural interface (no Node imports) implemented by `src/server/sandbox-client.ts`. */
export interface CardRendererLike {
  renderHtml(
    req: { html: string; width?: number; maxHeight?: number; deviceScaleFactor?: number },
    signal?: AbortSignal,
  ): Promise<{ png: Uint8Array; width: number; height: number }>;
}

export interface StagedCardImage {
  r2Key: string;
  sha256: string;
  title: string;
  width: number;
  height: number;
  size: number;
  /** Raw PNG bytes retained only until turn finish for async Langfuse media upload & archive. */
  png?: Uint8Array;
}

export const MAX_CARD_HTML_BYTES = 64 * 1024;
export const MAX_CARD_RENDERS_PER_TURN = 2;
const SCOPE_ID = /^[1-9][0-9]{0,18}$/;

export const RENDER_CARD_IMAGE_DESCRIPTION =
  "将自包含 HTML 富文本卡片在无网隔离沙箱中渲染为高清 PNG 图片，并随本轮回复一起发到当前 QQ 群。" +
  "适合对比表、架构/流程图（<div class=\"mermaid\">）、公式（$$/\\(...\\) KaTeX）、多维度要点卡。" +
  "【视觉与排版规范】优先直接传 HTML 片段（不写 <!doctype>/<html>/<body>，自动套用内置现代浅色编辑卡片壳与字体 Inter + Noto Sans CJK SC），不要擅自写全黑暗色背景（除非用户明确要暗色风）。" +
  "善用内置组件类保持高级感和紧凑纵横比：" +
  "头部 <div class=\"card-header\"><div class=\"eyebrow\">分类</div><h1>标题</h1><p class=\"subtitle\">一句话导语</p></div>；" +
  "双栏/三栏对比 <div class=\"grid-2\"> / <div class=\"grid-3\"> + <div class=\"panel accent-blue|green|amber|purple|red\"><div class=\"panel-head\"><div class=\"panel-title\">名称</div><span class=\"tag tag-blue|green|amber|purple|red\">标签</span></div><p>要点</p><div class=\"panel-meta\">代价/适用</div></div>；" +
  "指标条 <div class=\"kpi-row\"><div class=\"kpi\"><div class=\"kpi-value\">...</div><div class=\"kpi-label\">...</div></div></div>；" +
  "步骤 <div class=\"steps\"><div class=\"step\"><div class=\"step-num\">1</div><div class=\"step-body\">...</div></div></div>；" +
  "底部结论 <div class=\"callout\">...</div>（也支持 callout-green / callout-amber）与 <div class=\"card-footer\">。" +
  "【比例与克制】优先用 2 列网格、紧凑表格和横向 flowchart LR（节点文案精炼 4-10 字），避免拉成超长细条图；禁止外链图片或外部 CDN；宽度默认 720px。" +
  "渲染成功后，文字回复只需写 1-2 句简短导语，不要把卡片内容再用纯文本重复一遍。";

const PARAMETERS = Type.Object({
  title: Type.String({
    description: "卡片简短标题（1-80 字，纯文本，不含 Markdown）",
    minLength: 1,
    maxLength: 80,
  }),
  html: Type.String({
    description: "自包含 HTML 片段（推荐，自动套用内置卡片设计系统）或完整文档（<= 64 KB，禁止外链 URL/CDN，支持内联 <style>、SVG、<div class=\"mermaid\"> 与 KaTeX 公式）",
    minLength: 1,
    maxLength: MAX_CARD_HTML_BYTES,
  }),
  width: Type.Optional(Type.Integer({
    description: "视口像素宽度（480-900，默认 720，适配手机 QQ 清晰阅读）",
    minimum: 480,
    maximum: 900,
  })),
}, { additionalProperties: false });

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function fail(text: string, failure: ToolFailure) {
  return { content: [{ type: "text" as const, text }], isError: true, failures: [failure] };
}

export interface RenderCardImageDeps {
  renderer: CardRendererLike;
  media: Required<Pick<MediaBucket, "put">>;
  staged: StagedCardImage[];
  now?: () => number;
}

/**
 * Per-turn `render_card_image` tool.
 * Renders HTML inside the isolated offline sandbox, stores the PNG in MEDIA_BUCKET under this group's scope,
 * and stages the latest card in `deps.staged` so `deliver.ts` sends it once alongside the turn's text reply.
 */
export function renderCardImageTool(turn: { groupId: string }, deps: RenderCardImageDeps): HostTool {
  let attempts = 0;
  return {
    name: "render_card_image",
    description: RENDER_CARD_IMAGE_DESCRIPTION,
    parameters: PARAMETERS,
    effect: "read",
    async execute(_id, params, signal) {
      if (!SCOPE_ID.test(turn.groupId)) {
        return fail("当前会话不支持发送图片卡片，请直接用纯文本回答。", { reason: "invalid_group" });
      }
      if (attempts >= MAX_CARD_RENDERS_PER_TURN) {
        return fail("本轮图片卡片渲染次数已达上限，请直接基于已生成的卡片或用纯文本完成回复。", { reason: "render_limit" });
      }
      const title = typeof params.title === "string" ? params.title.trim() : "";
      const html = typeof params.html === "string" ? params.html.trim() : "";
      const width = typeof params.width === "number" && Number.isFinite(params.width) ? Math.max(480, Math.min(900, Math.round(params.width))) : 720;
      if (!title || !html || new TextEncoder().encode(html).byteLength > MAX_CARD_HTML_BYTES) {
        return fail("HTML 内容为空或超过 64 KB 上限，请精简卡片内容或改用纯文本回答。", { reason: "invalid_html" });
      }

      attempts++;
      let rendered: { png: Uint8Array; width: number; height: number };
      try {
        rendered = await deps.renderer.renderHtml({ html, width }, signal);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "render_failed";
        const reason = msg.includes("timeout") ? "render_timeout"
          : msg.includes("busy") ? "sandbox_busy"
          : msg.includes("aborted") ? "render_aborted"
          : "render_failed";
        return fail("沙箱渲染图片卡片失败，请直接用纯文本回答用户（不要提及内部错误细节）。", { reason });
      }

      const sha256 = await sha256Hex(rendered.png);
      const r2Key = `group-images/${turn.groupId}/${sha256}`;
      try {
        await deps.media.put(r2Key, rendered.png, {
          httpMetadata: { contentType: "image/png" },
          customMetadata: { sha256, kind: "groupImage", source: "card" },
        });
      } catch {
        return fail("图片卡片保存失败，请直接用纯文本回答用户。", { reason: "media_store_failed" });
      }

      const card: StagedCardImage = {
        r2Key,
        sha256,
        title,
        width: rendered.width,
        height: rendered.height,
        size: rendered.png.byteLength,
        png: rendered.png,
      };
      // Keep only the latest successful card for this turn so refinements never spam duplicate images.
      deps.staged.splice(0, deps.staged.length, card);

      return {
        content: [{
          type: "text",
          text: `卡片「${title}」已渲染就绪（${rendered.width}x${rendered.height}px，${Math.round(rendered.png.byteLength / 1024)} KB），将在本轮回复时随你的文字一起发出。文字正文只需写 1-2 句简短导语或核心结论，不要把卡片里的明细再用纯文本复述一遍。`,
        }],
      };
    },
  };
}
