// The subscription mail switch (#1035), with no imports: index.js checks it before loading the mail modules, so a cron
// run with the mail off costs nothing. Staging is on by default;
// production needs SUBSCRIPTION_MAIL=1 in the console, and "0" turns it off anywhere. Never write it into wrangler.jsonc:
// keep_vars keeps the console's value, so a rollback survives the next deploy.
export function subscriptionMailOn(env) {
  if (env?.SUBSCRIPTION_MAIL === "0") return false;
  if (env?.SUBSCRIPTION_MAIL === "1") return true;
  return env?.ENVIRONMENT === "staging";
}
