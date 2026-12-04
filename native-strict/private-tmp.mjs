// Do not create /private/tmp here. The runner provides a real directory.
import { lstatSync } from 'node:fs';

export const PRIVATE_TMP = '/private/tmp';

export function privateTmpStatus(path = PRIVATE_TMP) {
  let st;
  try {
    st = lstatSync(path);
  } catch (error) {
    const code = error?.code ?? 'error';
    if (code === 'ENOENT') {
      return {
        action: 'skip',
        reason: `${path} is not a directory; strict tests skip. The runner must provide a real directory, not a symlink. This suite does not create it.`,
      };
    }
    return {
      action: 'fail',
      reason: `${path} is not usable (${code}). The runner must provide a real directory. This suite does not create it.`,
    };
  }
  if (st.isSymbolicLink()) {
    return {
      action: 'fail',
      reason: `${path} is a symlink; strict tests need a real directory. This suite does not create it.`,
    };
  }
  if (!st.isDirectory()) {
    return {
      action: 'fail',
      reason: `${path} is not a directory. This suite does not create it.`,
    };
  }
  return { action: 'run' };
}
