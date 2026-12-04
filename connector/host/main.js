// 转发程序的启动入口（#328）：pm2 和 `node connector/host/main.js` 都用它。
// 不靠 process.argv 判断“是不是被直接运行”：pm2 通过自己的包装进程加载脚本，那种判断在 pm2 下永远为假，
// 程序会什么都不做就退出。index.js 只导出 startRelay 和 loadConfig，供这里和测试使用。
import { loadConfig, startRelay } from "./index.js";

let relay;
try { relay = await startRelay(loadConfig()); }
catch (e) { console.error(`[connector] not started: ${e?.message ?? e}`); process.exit(1); }
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => { await relay.stop(); process.exit(0); });
