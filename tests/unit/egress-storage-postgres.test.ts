import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import EmbeddedPostgres from "embedded-postgres";
import { stopEmbeddedPostgres } from "../../script/embedded-postgres-lifecycle";
import { supportedPhonesMatch } from "../../shared/phone-countries";

test("egress projections preserve avatar, contact, location and occupancy semantics in PostgreSQL", { timeout: 120_000 }, async () => {
  const reservation = createServer();
  await new Promise<void>((ready, reject) => reservation.listen(0, "127.0.0.1", ready).once("error", reject));
  const address = reservation.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done) => reservation.close(() => done()));
  const databaseDir = await mkdtemp(join(tmpdir(), "egress-fixture-pg-"));
  const password = "egress-disposable-fixture";
  const pg = new EmbeddedPostgres({ databaseDir, port: address.port, user: "postgres", password, persistent: true, onLog: () => undefined });
  await pg.initialise();
  await pg.start();
  try {
    Object.assign(process.env, {
      DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${address.port}/postgres`,
      DATABASE_SCHEMA: "public",
      USE_MEMORY_STORAGE: "false",
      NODE_ENV: "test",
      APP_ENV: "development",
      NOTIFICATION_OUTBOX_WORKER_ENABLED: "false",
      WHATSAPP_NOTIFICATIONS_ENABLED: "false",
      META_WHATSAPP_WEBHOOK_ENABLED: "false",
      MESSAGING_PROVIDER: "none",
      RESEND_API_KEY: "",
      RESEND_FROM_EMAIL: "",
    });
    const { pool } = await import("../../server/db");
    assert.ok(pool);
    try {
      await promisify(execFile)(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "push", "--force"]);
      const { storage } = await import("../../server/storage");
      const avatar = "data:image/png;base64," + Buffer.alloc(20_000, 97).toString("base64");
      await pool.query("INSERT INTO locations (id,name,slug) VALUES (100,'QA A','qa-a'),(101,'QA B','qa-b')");
      await pool.query("INSERT INTO barbers (id,name,specialty,avatar) VALUES (100,'QA A','fixture',$1),(101,'QA B','fixture','https://example.test/avatar.png')",[avatar]);
      const reference = "/api/barbers/100/avatar?v=" + createHash("md5").update(avatar).digest("hex");
      assert.equal((await storage.getBarber(100))?.avatar, avatar);
      const metadata = await storage.getBarberAvatarMetadata(100);
      assert.equal(metadata?.version, createHash("md5").update(avatar).digest("hex"));
      const { loadBarberAvatar } = await import("../../server/barber-avatars");
      let loads = 0;
      const loader = async () => { loads++; return storage.getBarberAvatarData(100, metadata!.version!); };
      await loadBarberAvatar(100, metadata!.version!, true, loader);
      assert.ok(await loadBarberAvatar(100, metadata!.version!, true, loader));
      assert.equal(loads, 1);
      const changed = "data:image/png;base64,YQ==";
      await pool.query("UPDATE barbers SET avatar=$1 WHERE id=100",[changed]);
      const changedMetadata = await storage.getBarberAvatarMetadata(100);
      assert.notEqual(changedMetadata?.version, metadata?.version);
      assert.equal(await storage.getBarberAvatarData(100, metadata!.version!), undefined);
      const changedImage = await loadBarberAvatar(100, changedMetadata!.version!, true,
        () => storage.getBarberAvatarData(100, changedMetadata!.version!));
      assert.equal(changedImage?.bytes.toString(), "a");
      await pool.query("UPDATE barbers SET avatar=$1 WHERE id=100",[avatar]);
      assert.equal((await storage.getBarber(100,{ avatarReferences:true }))?.avatar, reference);
      assert.equal((await storage.getBarbers({ avatarReferences:true })).find(row => row.id===100)?.avatar, reference);
      assert.equal((await storage.getBarber(101,{ avatarReferences:true }))?.avatar, "https://example.test/avatar.png");
      await pool.query(`
        INSERT INTO appointments (id,location_id,barber_id,start_time,status,customer_name,customer_phone,customer_email,cancel_token)
        VALUES (11,100,100,'2031-06-03 14:00','booked','QA','+447700900001','qa@example.test','qa-11'),
               (12,100,101,'2031-06-10 14:00','booked','QA','0044 7700 900001','qa@example.test','qa-12'),
               (13,101,100,'2031-06-03 15:00','booked','QA','+447700900001','qa@example.test','qa-13'),
               (14,100,100,'2031-06-03 16:00','cancelled','QA','+447700900002','qa@example.test','qa-14'),
               (15,100,100,'2031-06-03 17:00','booked','QA','+447700900003','other@example.test','qa-15')
      `);
      assert.deepEqual((await storage.getAppointmentsRange(undefined,"2031-06-02","2031-06-08",100)).map(row=>row.id),[11,14,15]);
      const contacts = await storage.getAppointmentsForContact("+447700900001","",undefined,100);
      assert.deepEqual(contacts.filter(row=>supportedPhonesMatch(row.customerPhone,"+447700900001")).map(row=>row.id),[11,12]);
      assert.deepEqual((await storage.getAppointmentsForContact("","qa@example.test",100,100)).map(row=>row.id),[11,14]);
      const busy = await storage.getBookedAppointmentOccupancy(100,"2031-06-02","2031-06-08");
      assert.deepEqual(busy.map(row=>row.id),[11,13,15]);
      assert.ok(busy.every(row=>!("customerPhone" in row) && !("customerEmail" in row) && !("cancelToken" in row)));
      assert.deepEqual((await storage.getAppointmentsByIds([12,13,14],100)).map(row=>row.id),[14,12]);
    } finally { await pool.end(); }
  } finally {
    await stopEmbeddedPostgres(pg,databaseDir);
    await rm(databaseDir,{recursive:true,force:true});
  }
});
