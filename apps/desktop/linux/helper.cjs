// Talks to the native helper, a child process that only knows this pipe. The shape of the messages is
// at the beginning of src-tauri/linux-helper/src/main.rs.
const { spawn } = require('node:child_process');
const { isUint8Array } = require('node:util/types');

/** Far more than the page ever has on its way. */
const busy = 64;
const longest = 4 * 1024 * 1024;
const nobody = Buffer.alloc(0);
const asks = { application: 0, page: 1, focusedPage: 2 };

class Helper {
  #file;
  #child;
  #number = 0;
  #jobs = new Map();

  constructor(file) {
    this.#file = file;
  }

  /** What this process needs to know. The page cannot ask for it. */
  own(request) {
    return this.#ask(asks.application, request);
  }

  /** `focused`: the person is using the window. `bytes`: a piece of a file, that goes apart. */
  page(request, focused, bytes = nobody) {
    // Other arrays have fewer elements than bytes, and what is left over would be read as a message.
    if (!isUint8Array(bytes) || (bytes.length > 0 && request.command !== 'file_write')) {
      return Promise.reject(new Error('Unknown action'));
    }
    const { buffer, byteOffset, byteLength } = bytes;
    const content = Buffer.from(buffer, byteOffset, byteLength);
    return this.#ask(focused ? asks.focusedPage : asks.page, request, content);
  }

  #ask(who, request, bytes = nobody) {
    const json = Buffer.from(JSON.stringify(request));
    const start = Buffer.alloc(13);
    const length = start.length - 4 + json.length + bytes.length;
    if (length > longest || this.#jobs.size >= busy) {
      return Promise.reject(new Error('Too much at once'));
    }
    const child = (this.#child ??= this.#start());
    const number = (this.#number = (this.#number + 1) >>> 0);
    start.writeUInt32LE(length, 0);
    start.writeUInt32LE(number, 4);
    start.writeUInt8(who, 8);
    start.writeUInt32LE(json.length, 9);
    return new Promise((resolve, reject) => {
      this.#jobs.set(number, { resolve, reject });
      child.stdin.cork();
      child.stdin.write(start);
      child.stdin.write(json);
      child.stdin.write(bytes);
      child.stdin.uncork();
    });
  }

  /** Another one is started when it is needed. What was shared with this one has ended. */
  #start() {
    const child = spawn(this.#file, [String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'] });
    const gone = () => {
      if (this.#child !== child) return;
      this.#child = undefined;
      const jobs = [...this.#jobs.values()];
      this.#jobs.clear();
      jobs.forEach((job) => job.reject(new Error('Session ended: the helper closed')));
    };
    child.on('error', gone);
    child.on('close', gone);
    child.stdin.on('error', gone);
    let pieces = [];
    let length = 0;
    child.stdout.on('data', (piece) => {
      pieces.push(piece);
      length += piece.length;
      while (length >= 4) {
        if (pieces[0].length < 4) pieces = [Buffer.concat(pieces)];
        const size = 4 + pieces[0].readUInt32LE(0);
        if (length < size) return;
        const all = pieces.length > 1 ? Buffer.concat(pieces) : pieces[0];
        pieces = [all.subarray(size)];
        length -= size;
        this.#answer(all.subarray(4, size));
      }
    });
    return child;
  }

  #answer(message) {
    const number = message.readUInt32LE(0);
    const job = this.#jobs.get(number);
    this.#jobs.delete(number);
    const content = message.subarray(5);
    if (message[4] === 0) job?.reject(new Error(content.toString()));
    else if (message[4] === 1) job?.resolve(JSON.parse(content.toString()));
    // A copy, because the rest of the piece belongs to other answers.
    else job?.resolve(Uint8Array.from(content).buffer);
  }
}

module.exports = { Helper };
