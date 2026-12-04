/**
 * joye_github's reads and text, shared by the bot (src/tools/github.ts) and the group Worker
 * (src/group-agent/host-tools.ts). Only the public GitHub REST API of one fixed user: private and work
 * repositories are not listed there, and a repo detail is refused unless the repo is in that public list.
 * No Node imports; the caller supplies fetch and the request headers.
 */

import { Type } from "typebox";

export const GITHUB_USER = "";

export const JOYE_GITHUB_PARAMETERS = Type.Object({
  repo: Type.Optional(Type.String({ description: "可选，仓库名（如 blog、skills）。不传则返回活跃仓库概览" })),
});
const API = "https://api.github.com";
const TTL_MS = 10 * 60_000;

export interface GithubReaderOptions {
  user?: string;
  fetch?: typeof fetch;
  headers?: () => Record<string, string>;
  now?: () => number;
}

export const githubHeaders = (): Record<string, string> => ({ "User-Agent": "qqbot-corpus", Accept: "application/vnd.github+json" });

export function createGithubReader(options: GithubReaderOptions = {}) {
  const procEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const user = (options.user ?? procEnv?.OWNER_GITHUB_USER ?? GITHUB_USER).trim();
  const fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  const headers = options.headers ?? githubHeaders;
  const now = options.now ?? Date.now;
  let cache: { at: number; repos: any[] } | null = null;

  async function fetchJson(url: string): Promise<any> {
    const res = await fetchImpl(url, { headers: headers() });
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    return res.json();
  }

  async function publicRepos(): Promise<any[]> {
    if (!user) return [];
    if (cache && now() - cache.at < TTL_MS) return cache.repos;
    const repos = await fetchJson(`${API}/users/${user}/repos?type=owner&sort=pushed&per_page=100`);
    cache = { at: now(), repos };
    return repos;
  }

  async function githubSummary(): Promise<string> {
    if (!user) return "（未配置 OWNER_GITHUB_USER，无法查询公开 GitHub 仓库。）";
    const repos = await publicRepos();
    const lines = repos.slice(0, 8).map((r: any) => {
      const desc = r.description ? ` —— ${r.description}` : "";
      return `• ${r.name}（⭐${r.stargazers_count}，${r.language ?? "多语言"}，最近更新 ${String(r.pushed_at).slice(0, 10)}）${desc}`;
    });
    return `维护者（github.com/${user}）共有 ${repos.length} 个公开仓库，最近活跃的：\n${lines.join("\n")}`;
  }

  async function repoDetail(name: string): Promise<string> {
    if (!user) return "（未配置 OWNER_GITHUB_USER，无法查询公开 GitHub 仓库。）";
    const repos = await publicRepos();
    const repo = repos.find((r: any) => r.name.toLowerCase() === name.toLowerCase());
    if (!repo) {
      return `（仓库「${name}」不在公开仓库列表里——私有或工作相关仓库不对外，我这边也无法谈论。）`;
    }
    const commits = await fetchJson(`${API}/repos/${user}/${repo.name}/commits?per_page=5`);
    const lines = commits.map((c: any) => {
      const msg = String(c.commit?.message ?? "").split("\n")[0].slice(0, 80);
      const date = String(c.commit?.author?.date ?? "").slice(0, 10);
      return `• ${date} ${msg}`;
    });
    const desc = repo.description ? `\n简介：${repo.description}` : "";
    return `【${repo.name}】⭐${repo.stargazers_count} · ${repo.language ?? "多语言"} · 主语言栈见仓库${desc}\n最近提交：\n${lines.join("\n")}`;
  }

  return { publicRepos, githubSummary, repoDetail };
}

/** The tool's text for one call: the overview without a repo, else that repo's recent commits. */
export async function githubToolText(reader: ReturnType<typeof createGithubReader>, repo: unknown): Promise<string> {
  try {
    return typeof repo === "string" && repo ? await reader.repoDetail(repo) : await reader.githubSummary();
  } catch (e: any) {
    return `（GitHub 查询失败：${e?.message ?? e}）`;
  }
}
