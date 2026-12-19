// Run in an independent process with its own storage instance and connection pool.
import assert from "node:assert/strict";
import { storage } from "../server/storage";
import { consume } from "../server/rate-limit";
const [sid, user, chat, upload, counterKey, now] = process.argv.slice(2);
const session = await new Promise<any>((resolve, reject) =>
  storage.sessionStore.get(sid, (err, data) => err ? reject(err) : resolve(data)));
assert.equal(session.passport.user, Number(user));
assert.equal((await storage.getConversationMessages(Number(user), Number(chat)))[0].content, "hello");
assert.equal((await storage.getUpload(Number(user), upload))?.data.toString(), "hello");
assert.equal((await consume("worker", counterKey, 60000, 1, Number(now))).allowed, false);
process.exit(0);
