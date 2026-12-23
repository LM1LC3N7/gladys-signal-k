// -----------------------------------------------------------------------------
// What must survive a restart, in /data (the only writable place of the
// container), in one small JSON file readable by the container user only:
//   - clientId: the random identifier of this integration in access requests;
//   - refused: the last token refused by the server, as the address and a
//     salted 16-bit mark only (it says "the same one was refused", it can
//     never tell the token);
//   - boats: the boats already met, their identifiers as salted marks only
//     (src/identity.js), so that their devices keep their external ids.
// No token, no identifier of a boat, no value.
//
// `load()` tells "no file" (null) and "a file that is not ours" (`corrupt`)
// from "a file that cannot be read now" (throws). A special file is refused
// without opening it. Writes go one at a time (temporary file, then rename).
// -----------------------------------------------------------------------------

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { lstat, readFile, rename, writeFile } from 'node:fs/promises';

export const STATE_FILE = '/data/signal-k-state.json';
const MAX_SIZE = 64 * 1024;

export function fileStore(path = STATE_FILE, fs = { lstat, readFile, rename, writeFile }) {
  let chain = Promise.resolve();
  const unreadable = (err) => {
    const known = /^E[A-Z0-9]+$/.test(err?.code ?? '') ? err.code : 'error';
    return new Error(`state file unreadable (${known})`, { cause: err });
  };
  return {
    async load() {
      let info;
      try {
        info = await fs.lstat(path);
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw unreadable(err);
      }
      if (!info.isFile()) throw new Error('state file unreadable (not a regular file)');
      if (info.size > MAX_SIZE) return { corrupt: true };
      let text;
      try {
        text = await fs.readFile(path, 'utf8');
      } catch (err) {
        throw unreadable(err);
      }
      try {
        return JSON.parse(text);
      } catch {
        return { corrupt: true };
      }
    },
    save(data) {
      const text = JSON.stringify(data);
      const write = chain.then(async () => {
        await fs.writeFile(`${path}.tmp`, text, { mode: 0o600 });
        await fs.rename(`${path}.tmp`, path);
      });
      chain = write.catch(() => {});
      return write;
    },
  };
}

/** A truncated salted mark of a token: says "the same one", never tells it. */
export const markOf = (salt, token) =>
  createHash('sha256').update(`${salt}\n${token}`, 'utf8').digest().readUInt16BE(0);

/** The mark of a token refused at an address. */
export function refusalOf(address, token) {
  const salt = randomBytes(8).toString('hex');
  return { address, salt, mark: markOf(salt, token) };
}

export const isRefused = (refused, address, token) =>
  refused !== null && refused.address === address && refused.mark === markOf(refused.salt, token);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The persisted state (but `boats`, see src/identity.js), repaired: anything unexpected is dropped. */
export function normalizeMemory(raw) {
  const r = raw?.refused;
  const valid =
    typeof r?.address === 'string' &&
    r.address.length <= 300 &&
    /^[0-9a-f]{16}$/.test(r.salt) &&
    Number.isInteger(r.mark) &&
    r.mark >= 0 &&
    r.mark < 65536;
  return {
    clientId: UUID.test(raw?.clientId) ? raw.clientId : randomUUID(),
    refused: valid ? { address: r.address, salt: r.salt, mark: r.mark } : null,
  };
}
