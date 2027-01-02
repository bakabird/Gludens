import { createInterface, emitKeypressEvents } from "node:readline";

export class Cancelled extends Error {}

export function createUI(stdin = process.stdin, stdout = process.stdout, locale = "zh") {
  const tty = !!(stdin.isTTY && stdout.isTTY);
  const write = text => stdout.write(text);
  const log = text => write(text + "\n");
  let lines;
  if (tty) emitKeypressEvents(stdin);

  // A single iterator preserves buffered lines in redirected input. Never
  // treat an exhausted pipe as Enter, especially at permission prompts.
  async function line(label, hidden = false) {
    write(label);
    if (!tty) {
      if (hidden) {
        log(ui.locale === "en" ? "Enter the key in an interactive terminal." : "请在交互式终端输入密钥。");
        throw new Cancelled();
      }
      lines ??= createInterface({ input: stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
      const result = await lines.next();
      if (result.done) throw new Cancelled();
      return result.value.trim();
    }
    let value = "";
    return keys((text, key, done) => {
      if (key.name === "return" || key.name === "enter") {
        log("");
        done(value.trim());
      } else if (key.name === "backspace" && value) {
        value = value.slice(0, -1);
        if (!hidden) write("\b \b");
      } else if (text && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(text)) {
        value += text;
        if (!hidden) write(text);
      }
    });
  }

  function keys(handle) {
    return new Promise((resolve, reject) => {
      function stop() {
        stdin.off("keypress", onKey);
        stdin.off("end", cancel);
        stdin.setRawMode(false);
        stdin.pause();
      }
      function cancel() {
        stop();
        reject(new Cancelled());
      }
      function onKey(text, key) {
        if (key.ctrl && ["c", "d"].includes(key.name)) return cancel();
        handle(text, key, result => { stop(); resolve(result); });
      }
      stdin.setRawMode(true);
      stdin.on("keypress", onKey);
      stdin.once("end", cancel);
      stdin.resume();
    });
  }

  async function select(label, items, initial = 0, { language = false } = {}) {
    const en = ui.locale === "en";
    if (!items.length) throw new Error(en ? "No options available" : "没有可选项");
    log("\n" + label);
    if (language) log(en ? "  [L] Switch to Chinese (切换到中文)" : "  [L] 切换到英文（Switch to English）");
    if (!tty) {
      items.forEach((item, i) => log(`  ${i + 1}) ${item}`));
      for (;;) {
        const answer = await line(`${en ? "Select" : "请选择"} [${initial + 1}] > `);
        if (language && answer.toLowerCase() === "l") return "language";
        if (!answer) return initial;
        if (/^\d+$/.test(answer) && items[Number(answer) - 1]) return Number(answer) - 1;
      }
    }

    const count = Math.min(items.length, 8, Math.max(1, (stdout.rows || 24) - 4));
    let index = initial;
    let digits = "";
    const draw = () => {
      const start = Math.min(items.length - count, Math.max(0, index - Math.floor(count / 2)));
      for (let i = start; i < start + count; i++) {
        const item = String(items[i]).replace(/[\x00-\x1f\x7f]/g, " ");
        let row = `${i === index ? "❯" : " "} ${i + 1}) `;
        let remaining = (stdout.columns || 80) - row.length - 2;
        for (const char of item) {
          remaining -= char.charCodeAt(0) > 127 ? 2 : 1;
          if (remaining < 0) { row += "…"; break; }
          row += char;
        }
        log("\r\x1b[2K" + (i === index ? "\x1b[36m" + row + "\x1b[0m" : row));
      }
      const hint = stdout.columns < 54 ? "↑↓  Enter" : en ? "↑↓ Move · Number to select · Enter to confirm" : "↑↓ 移动 · 数字选择 · Enter 确认";
      const position = count < items.length ? `  ${index + 1}/${items.length}` : "";
      write(`\r\x1b[2K  ${hint}${position}  ${digits}`);
    };
    draw();
    return keys((text, key, done) => {
      const toggle = language && /^[lL]$/.test(text);
      if (toggle || key.name === "return" || key.name === "enter") {
        write("\r\x1b[2K");
        done(toggle ? "language" : index);
        return;
      }
      if (key.name === "up" || key.name === "down" || key.name === "space") {
        index = (index + (key.name === "up" ? -1 : 1) + items.length) % items.length;
        digits = "";
      } else if (/^[0-9]$/.test(text)) {
        digits = Number(digits + text) <= items.length ? digits + text : text;
        if (Number(digits) > 0 && Number(digits) <= items.length) index = Number(digits) - 1;
      } else return;
      write(`\x1b[${count}A`);
      draw();
    });
  }

  async function confirm(label, defaultYes = false) {
    for (;;) {
      const answer = (await line(label + (defaultYes ? " [Y/n] " : " [y/N] "))).toLowerCase();
      if (!answer) return defaultYes;
      if (["y", "yes"].includes(answer)) return true;
      if (["n", "no"].includes(answer)) return false;
      log(ui.locale === "en" ? "Enter y or n." : "请输入 y 或 n。");
    }
  }

  const ui = {
    locale, log, select, confirm,
    input: label => line(label + " "),
    secret: label => line(label + (ui.locale === "en" ? " (hidden) " : "（输入不显示） "), true),
  };
  return ui;
}
