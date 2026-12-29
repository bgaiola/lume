const { randomUUID } = require('node:crypto');
const {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { afterEach, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { Helper } = require('./helper.cjs');

/** Keeps what it receives, and answers each message with its number and nothing else. */
function pretend(folder) {
  const { appendFileSync, writeFileSync } = require('node:fs');
  writeFileSync(`${folder}/pid`, String(process.pid));
  let all = Buffer.alloc(0);
  process.stdin.on('data', (piece) => {
    appendFileSync(`${folder}/received`, piece);
    all = Buffer.concat([all, piece]);
    while (all.length >= 4 && all.length >= 4 + all.readUInt32LE(0)) {
      const answer = Buffer.from([5, 0, 0, 0, 0, 0, 0, 0, 2]);
      all.copy(answer, 4, 4, 8);
      process.stdout.write(answer);
      all = all.subarray(4 + all.readUInt32LE(0));
    }
  });
}

let folder;
let helper;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'lume-helper-'));
  const file = join(folder, 'helper');
  writeFileSync(file, `#!${process.execPath}\n(${pretend})(${JSON.stringify(folder)});`);
  chmodSync(file, 0o700);
  helper = new Helper(file);
});
afterEach(() => {
  process.kill(Number(readFileSync(join(folder, 'pid'), 'utf8')));
  rmSync(folder, { recursive: true });
});

/** The messages that arrived, read like src-tauri/linux-helper/src/main.rs does. */
function received() {
  const all = readFileSync(join(folder, 'received'));
  const messages = [];
  for (let at = 0; at < all.length; at += 4 + all.readUInt32LE(at)) {
    const message = all.subarray(at + 4, at + 4 + all.readUInt32LE(at));
    const json = message.subarray(9, 9 + message.readUInt32LE(5));
    messages.push({
      who: message[4],
      command: JSON.parse(json.toString()).command,
      content: [...message.subarray(9 + json.length)],
    });
  }
  return messages;
}

const write = { command: 'file_write', token: 1 };
const list = { command: 'share_displays' };

test('a piece of a file goes apart, whatever part of its memory it is', async () => {
  const memory = Uint8Array.from([9, 9, 1, 2, 3, 9]);
  await helper.page(write, true, memory.subarray(2, 5));
  await helper.page(list, false);
  assert.deepEqual(received(), [
    { who: 2, command: 'file_write', content: [1, 2, 3] },
    { who: 1, command: 'share_displays', content: [] },
  ]);
});

test('the page cannot hide a message of the application inside a piece of a file', async () => {
  const json = Buffer.from('{"command":"stop"}');
  const hidden = Buffer.concat([Buffer.alloc(13), json]);
  hidden.writeUInt32LE(9 + json.length, 0);
  hidden.writeUInt32LE(json.length, 9);
  // It has half as many elements as bytes, so the second half would be read as another message.
  const twice = Uint8Array.from([...Buffer.alloc(hidden.length), ...hidden]);
  await helper.page(write, true, new Uint16Array(twice.buffer)).catch(() => undefined);
  await helper.page(list, true);
  assert.deepEqual(received(), [{ who: 2, command: 'share_displays', content: [] }]);
});

test('only a file has content, and it is made of bytes', async () => {
  for (const bytes of [
    new Uint16Array(2),
    new DataView(new ArrayBuffer(2)),
    { length: 0 },
    [1],
    'a',
    null,
  ]) {
    await assert.rejects(async () => helper.page(write, true, bytes), /Unknown action/);
  }
  await assert.rejects(async () => helper.page(list, true, Uint8Array.of(1)), /Unknown action/);
  await helper.page(list, true);
  assert.equal(received().length, 1);
});

/** The one that src-tauri/linux-helper makes, when there is one and a display for it. */
const real = process.env.LUME_HELPER;
const withTheRealOne = (name, body) => {
  const skip = !real && 'LUME_HELPER does not say where the helper is';
  test(name, { skip }, async () => {
    // Its parent has something open, which Node does not close for it.
    const start = `#!/bin/sh\necho $$ > '${folder}/pid'\nexec 7< "$0"\nexec '${real}' "$@"\n`;
    writeFileSync(join(folder, 'helper'), start);
    await body();
  });
};

withTheRealOne('it lets go of what the window has open', async () => {
  await helper.page(list, true);
  const open = `/proc/${readFileSync(join(folder, 'pid'), 'utf8').trim()}/fd`;
  const files = readdirSync(open).map((number) => readlinkSync(join(open, number)));
  assert.ok(!files.includes(join(folder, 'helper')), files.join(' '));
});

withTheRealOne('the longest text goes to the clipboard and comes back whole', async () => {
  const [session, id] = [randomUUID(), randomUUID()];
  const ask = (command, more) => helper.page({ command, session, ...more }, true);
  const [{ id: displayId }] = await helper.page({ command: 'share_displays' }, true);
  await ask('begin_display_share', { displayId });
  await ask('grant_clipboard', { id });

  const line = 'Línea de un registro: 5 €, «ñandú»\n';
  const texts = [
    line.repeat(2_000).slice(0, 64_000),
    // Nothing takes more on its way: six bytes for each of these.
    '\u0001'.repeat(64_000),
  ];
  for (const text of texts) {
    assert.equal(text.length, 64_000);
    await ask('clipboard_write', { id, text });
    assert.ok((await ask('clipboard_read', { id })) === text);
    await assert.rejects(
      ask('clipboard_write', { id, text: `${text}a` }),
      /^Error: Text too long$/,
    );
  }
});
