// #852：路由 DO 里的 BindingService。index.js 只在 CLOUD_BINDING 打开时动态加载这个文件，
// 所以 connector/test 下的 node 测试不用加载 TypeScript 源码。wrangler 打包时会把它一起打进去。
import { BindingService } from "../../src/accounts/binding.js";
import { accountDb } from "../../src/accounts/account-db.js";
import { memberOfAny } from "../../src/accounts/membership.js";
import { d1Sql } from "../../src/db/sql.js";
import { publicGroupList, routerMemberLookup } from "../lib/private-bind.js";

/** 和 gateway 的账号接口同一个 D1、同一个 ACCOUNT_SECRET（绑定码按它做带密钥的哈希）。成员身份只认 PUBLIC_GROUPS 里的群。 */
export function cloudBinder(env, act, now = Date.now) {
  const groups = publicGroupList(env.PUBLIC_GROUPS);
  const check = routerMemberLookup(act);
  return new BindingService(accountDb(d1Sql(env.DB)), env.ACCOUNT_SECRET, (qqId) => memberOfAny(groups, qqId, check), now,
    env.ENVIRONMENT === "staging" ? "staging" : "production");
}
